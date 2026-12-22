// lib/sessionWorker.js
// Durable background worker for automatic Zoom meeting termination.
//
// This worker is designed to run as a *standalone process* (node lib/sessionWorker.js)
// so it survives server restarts/redeployments — it polls the database queue
// rather than keeping an in-memory setTimeout. It can also be invoked by a
// cron endpoint (e.g. Vercel Cron, Render Cron, or any HTTP scheduler).
//
// Concurrency/locking: jobs are claimed with "UPDATE ... SET status='running',
// locked_at=now() WHERE id IN (SELECT id FROM ... FOR UPDATE SKIP LOCKED
// ... LIMIT 1) RETURNING *" so multiple worker instances never double-end a meeting.

const { getPool } = require("./db");
const { endZoomMeeting } = require("./zoom");
const { MEETING_STATUS, BOOKING_STATUS } = require("./sessionStatus");
const { sessionEndAt } = require("./sessionTime");
const { settleCompletedSession, releaseSessionReservation } = require("./sessionSettlement");

async function claimJob(client) {
  const result = await client.query(
    `UPDATE session_meeting_jobs
       SET status = 'running', locked_at = now(), attempts = attempts + 1, updated_at = now()
     WHERE id IN (
       SELECT id FROM session_meeting_jobs
       WHERE status = 'pending' AND run_at <= now() AND attempts < max_attempts
       ORDER BY run_at ASC
       FOR UPDATE SKIP LOCKED
       LIMIT 1
     )
     RETURNING *`
  );
  return result.rows[0] || null;
}

async function endMeetingForSession(sessionId, jobId) {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const sessRes = await client.query("SELECT * FROM sessions WHERE id = $1 FOR UPDATE", [sessionId]);
    const session = sessRes.rows[0];
    if (!session) {
      await client.query("UPDATE session_meeting_jobs SET status = 'skipped', result = $2, updated_at = now() WHERE id = $1", [jobId, JSON.stringify({ reason: "session_not_found" })]);
      await client.query("COMMIT");
      return { status: "skipped", reason: "session_not_found" };
    }

    // Never end a rejected/cancelled/pending meeting.
    if ([BOOKING_STATUS.REJECTED, BOOKING_STATUS.CANCELLED, BOOKING_STATUS.PENDING].includes(session.status)) {
      await client.query("UPDATE session_meeting_jobs SET status = 'skipped', result = $2, updated_at = now() WHERE id = $1", [jobId, JSON.stringify({ reason: "booking_not_eligible" })]);
      await client.query("COMMIT");
      return { status: "skipped", reason: "booking_not_eligible" };
    }

    // If the meeting was already ended, mark the job completed (idempotent).
    if (session.meeting_status === MEETING_STATUS.ENDED) {
      if (session.payment_status === "reserved") {
        if (session.meeting_started_at) {
          await settleCompletedSession(client, sessionId);
        } else {
          await releaseSessionReservation(
            client,
            sessionId,
            `Session ${sessionId} ended without a confirmed Zoom start. No credits were deducted.`
          );
        }
      }
      await client.query("UPDATE session_meeting_jobs SET status = 'completed', result = $2, updated_at = now() WHERE id = $1", [jobId, JSON.stringify({ alreadyEnded: true })]);
      await client.query("COMMIT");
      return { status: "completed", alreadyEnded: true };
    }

    // Only attempt to end once the scheduled end time has actually been reached.
    const end = sessionEndAt(session);
    if (end && Date.now() < end.getTime()) {
      // Reschedule for the end time rather than busy-looping.
      await client.query("UPDATE session_meeting_jobs SET status = 'pending', run_at = $2, locked_at = NULL, updated_at = now() WHERE id = $1", [jobId, new Date(end.getTime() + 60_000).toISOString()]);
      await client.query("COMMIT");
      return { status: "rescheduled" };
    }

    if (!session.zoom_meeting_id) {
      await client.query("UPDATE session_meeting_jobs SET status = 'failed', last_error = $2, locked_at = NULL, updated_at = now() WHERE id = $1", [jobId, "no_zoom_meeting_id"]);
      await client.query("COMMIT");
      return { status: "failed", reason: "no_zoom_meeting_id" };
    }

    await client.query("UPDATE sessions SET meeting_status = $2, updated_at = now() WHERE id = $1", [sessionId, MEETING_STATUS.ENDING]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  // Call Zoom outside the transaction so a slow/failed HTTP call doesn't hold locks.
  try {
    const result = await endZoomMeeting(session.zoom_meeting_id);
    const pool2 = getPool();
    const settleClient = await pool2.connect();
    try {
      await settleClient.query("BEGIN");
      const ended = await settleClient.query(
        `UPDATE sessions
           SET meeting_status = 'ended', meeting_ended_at = COALESCE(meeting_ended_at, now()), updated_at = now()
         WHERE id = $1 RETURNING *`,
        [sessionId]
      );
      const endedSession = ended.rows[0];
      if (endedSession?.payment_status === "reserved") {
        if (endedSession.meeting_started_at) {
          await settleCompletedSession(settleClient, sessionId);
        } else {
          await releaseSessionReservation(
            settleClient,
            sessionId,
            `Session ${sessionId} ended without a confirmed Zoom start. No credits were deducted.`
          );
        }
      }
      await settleClient.query(
        "UPDATE session_meeting_jobs SET status = 'completed', result = $2, locked_at = NULL, updated_at = now() WHERE id = $1",
        [jobId, JSON.stringify(result)]
      );
      await settleClient.query("COMMIT");
    } catch (settlementError) {
      await settleClient.query("ROLLBACK");
      throw settlementError;
    } finally {
      settleClient.release();
    }
    return { status: "completed", ...result };
  } catch (error) {
    const pool2 = getPool();
    const attemptsRes = await pool2.query("SELECT attempts, max_attempts FROM session_meeting_jobs WHERE id = $1", [jobId]);
    const attempts = attemptsRes.rows[0]?.attempts || 1;
    const maxAttempts = attemptsRes.rows[0]?.max_attempts || 5;
    if (attempts >= maxAttempts) {
      await pool2.query(
        `UPDATE session_meeting_jobs SET status = 'failed', last_error = $2, locked_at = NULL, updated_at = now() WHERE id = $1`,
        [jobId, error.message?.slice(0, 1000)]
      );
      await pool2.query(
        `UPDATE sessions SET meeting_status = 'failed', meeting_error = $2, updated_at = now() WHERE id = $1`,
        [sessionId, `Automatic end failed after ${attempts} attempts: ${error.message?.slice(0, 800)}`]
      );
    } else {
      // Exponential-ish backoff: 60s, 120s, 300s, 600s, 900s
      const backoffSeconds = [60, 120, 300, 600, 900][attempts - 1] || 900;
      await pool2.query(
        `UPDATE session_meeting_jobs SET status = 'pending', run_at = now() + ($2 * interval '1 second'), locked_at = NULL, last_error = $3, updated_at = now() WHERE id = $1`,
        [jobId, backoffSeconds, error.message?.slice(0, 1000)]
      );
    }
    return { status: "failed", error: error.message };
  }
}

async function runOnce(limit = 10) {
  const pool = getPool();
  const results = [];
  for (let i = 0; i < limit; i += 1) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const job = await claimJob(client);
      if (!job) {
        await client.query("COMMIT");
        break;
      }
      await client.query("COMMIT");
      const result = await endMeetingForSession(job.session_id, job.id);
      results.push({ jobId: job.id, sessionId: job.session_id, ...result });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      results.push({ error: error.message });
    } finally {
      client.release();
    }
  }
  return results;
}

async function runForever(intervalMs = 5000) {
  // eslint-disable-next-line no-console
  console.log(`[session-worker] starting, polling every ${intervalMs}ms`);
  for (;;) {
    try {
      const results = await runOnce(5);
      if (results.length) {
        // eslint-disable-next-line no-console
        console.log("[session-worker] processed", results.length, "jobs");
      }
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error("[session-worker] tick failed", error.message);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

if (require.main === module) {
  runForever().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { runOnce, runForever, endMeetingForSession };
