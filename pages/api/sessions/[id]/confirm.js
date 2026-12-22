import { getPool } from "../../../../lib/db";
const { getUserFromReq } = require("../../../../lib/auth");
const { createZoomMeeting, findZoomMeetingForSession } = require("../../../../lib/zoom");
const { BOOKING_STATUS, MEETING_STATUS, assertBookingTransition, ACTIVE_BOOKING_STATUSES } = require("../../../../lib/sessionStatus");
const { sessionEndAt, resolveSessionWindow } = require("../../../../lib/sessionTime");
const { availableCreditsForLearner, releaseSessionReservation } = require("../../../../lib/sessionSettlement");

export default async function handler(req, res) {
  const authUser = getUserFromReq(req);
  if (!authUser) return res.status(401).json({ error: "Not authenticated" });
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const { id } = req.query;
  let requestedStart = new Date(req.body?.scheduledStart);
  if (req.body?.date && req.body?.time) {
    try {
      const window = resolveSessionWindow({
        date: req.body.date,
        time: req.body.time,
        timeZone: req.body.timeZone,
        durationMinutes: req.body.durationMinutes,
      });
      requestedStart = window.startUtc;
    } catch (err) {
      return res.status(err.statusCode || 400).json({ error: err.message });
    }
  }
  if (!Number.isFinite(requestedStart.getTime()) || requestedStart <= new Date()) {
    return res.status(400).json({ error: "Choose a future session time" });
  }

  const client = await getPool().connect();
  let booking;
  try {
    await client.query("BEGIN");
    const locked = await client.query("SELECT * FROM sessions WHERE id = $1 FOR UPDATE", [id]);
    const session = locked.rows[0];
    if (!session) throw new Error("Session not found");
    if (String(session.learner_id) !== String(authUser.id)) throw new Error("Only the learner can confirm this schedule");
    if (session.status === BOOKING_STATUS.CONFIRMED) {
      await client.query("COMMIT");
      return res.status(200).json({ session, duplicate: true });
    }
    if (session.status === BOOKING_STATUS.MEETING_PENDING) {
      if (!session.zoom_meeting_id || !session.meeting_link) {
        const retryAfter = Date.now() - 2 * 60 * 1000;
        if (session.zoom_creation_started_at && new Date(session.zoom_creation_started_at).getTime() > retryAfter) {
          await client.query("COMMIT");
          return res.status(202).json({ session, processing: true, message: "Zoom setup is still in progress. Retry after a short wait." });
        }
        await client.query("UPDATE sessions SET zoom_creation_started_at = now(), updated_at = now() WHERE id = $1", [id]);
      }
      const course = await client.query("SELECT title FROM courses WHERE id = $1", [session.course_id]);
      booking = { ...session, course_title: course.rows[0]?.title || "Tutoring session" };
      await client.query("COMMIT");
    } else {
      if (session.status !== BOOKING_STATUS.ACCEPTED) throw new Error("The mentor must accept this request before you confirm it");
      assertBookingTransition(session.status, BOOKING_STATUS.MEETING_PENDING);

      const endInstant = sessionEndAt({ ...session, scheduled_start: requestedStart });
      const end = endInstant || new Date(requestedStart.getTime() + Number(session.hours) * 60 * 60 * 1000);
      const overlap = await client.query(
        `SELECT id FROM sessions
         WHERE id != $1 AND status = ANY($6)
           AND (learner_id = $2 OR mentor_id = $2 OR learner_id = $3 OR mentor_id = $3)
           AND scheduled_start < $5::timestamptz
           AND COALESCE(session_end_at, scheduled_start + (hours * interval '1 hour')) > $4::timestamptz
         LIMIT 1`,
        [id, session.learner_id, session.mentor_id, requestedStart.toISOString(), end.toISOString(), ACTIVE_BOOKING_STATUSES]
      );
      if (overlap.rows.length) throw new Error("This schedule overlaps another pending or booked session");

      const participantIds = [session.learner_id, session.mentor_id].sort((left, right) => String(left).localeCompare(String(right)));
      await client.query("SELECT id FROM users WHERE id = ANY($1) ORDER BY id FOR UPDATE", [participantIds]);
      const charge = Number(session.total_charged_to_learner);
      const wallet = await availableCreditsForLearner(client, session.learner_id);
      if (wallet.available < charge) {
        const error = new Error("Not enough wallet credits. Add credits and confirm again.");
        error.statusCode = 402;
        throw error;
      }

      const attempt = Number(session.payment_attempt || 0) + 1;
      const pending = await client.query(
        `UPDATE sessions
         SET status = $2, payment_status = 'reserved',
             payment_reference = $3, payment_attempt = $4,
             scheduled_start = $5, session_end_at = $6,
             zoom_creation_started_at = now(), meeting_status = 'creating', updated_at = now()
         WHERE id = $1 RETURNING *`,
        [id, BOOKING_STATUS.MEETING_PENDING, `wallet:session:${id}:attempt:${attempt}`, attempt, requestedStart.toISOString(), end.toISOString()]
      );
      const course = await client.query("SELECT title FROM courses WHERE id = $1", [session.course_id]);
      booking = { ...pending.rows[0], course_title: course.rows[0]?.title || "Tutoring session" };
      await client.query("COMMIT");
    }
  } catch (error) {
    await client.query("ROLLBACK");
    return res.status(error.statusCode || 400).json({ error: error.message });
  } finally {
    client.release();
  }

  let meeting = booking.zoom_meeting_id && booking.meeting_link
    ? { id: booking.zoom_meeting_id, uuid: booking.zoom_meeting_uuid, joinUrl: booking.meeting_link, startTime: booking.zoom_start_time, duration: booking.zoom_duration_minutes }
    : null;
  if (!meeting) {
    try {
      await getPool().query(
        `UPDATE sessions SET meeting_status = 'creating', meeting_attempts = COALESCE(meeting_attempts, 0) + 1, updated_at = now() WHERE id = $1 AND status = $2`,
        [id, BOOKING_STATUS.MEETING_PENDING]
      );
      meeting = await findZoomMeetingForSession(id);
      if (!meeting) {
        meeting = await createZoomMeeting({
          sessionId: id,
          title: booking.course_title,
          scheduledStart: booking.scheduled_start,
          durationMinutes: booking.zoom_duration_minutes || Math.round(Number(booking.hours) * 60) || booking.duration_minutes || 60,
        });
      }
      await getPool().query(
        `UPDATE sessions
         SET meeting_link = $2, zoom_meeting_id = $3, zoom_meeting_uuid = $4,
             zoom_start_time = $5, zoom_duration_minutes = $6,
             meeting_status = 'scheduled', meeting_error = NULL,
             meeting_created_at = COALESCE(meeting_created_at, now()), updated_at = now()
         WHERE id = $1 AND status = $7`,
        [id, meeting.joinUrl, meeting.id, meeting.uuid || null, meeting.startTime || booking.scheduled_start, meeting.duration || Math.round(Number(booking.hours) * 60), BOOKING_STATUS.MEETING_PENDING]
      );
      // Schedule automatic termination at the session end time (durable job queue).
      await scheduleEndMeetingJob(id, booking);
    } catch (error) {
      await getPool().query(
        `UPDATE sessions SET meeting_status = 'failed', meeting_error = $2, updated_at = now() WHERE id = $1`,
        [id, error.message?.slice(0, 1000)]
      );
      if (error.definitive) {
        await releaseReservedSession(id, booking);
        return res.status(502).json({ error: `Zoom meeting could not be created. ${error.message}. The credit reservation was released; no credits were deducted.` });
      }
      return res.status(202).json({
        error: "Zoom did not confirm whether the meeting was created. The credit reservation is held for reconciliation; do not retry this booking.",
        processing: true,
      });
    }
  }

  const finalize = await getPool().connect();
  try {
    await finalize.query("BEGIN");
    const current = await finalize.query("SELECT * FROM sessions WHERE id = $1 FOR UPDATE", [id]);
    if (!current.rows[0] || current.rows[0].status !== BOOKING_STATUS.MEETING_PENDING) {
      throw new Error("Session changed while the Zoom meeting was being created");
    }
    await finalize.query(
      `UPDATE sessions
       SET status = $2, payment_status = 'reserved',
           meeting_link = $3, zoom_meeting_id = $4, zoom_meeting_uuid = $5,
           meeting_status = COALESCE(meeting_status, 'scheduled'),
           confirmed_at = now(), updated_at = now()
       WHERE id = $1`,
      [id, BOOKING_STATUS.CONFIRMED, meeting.joinUrl, meeting.id, meeting.uuid || current.rows[0].zoom_meeting_uuid]
    );
    await finalize.query(
      `INSERT INTO notifications (user_id, message, type) VALUES
       ($1,$3,'session_booked'), ($2,$4,'session_booked')`,
      [current.rows[0].learner_id, current.rows[0].mentor_id,
        `Your session is booked. Credits are reserved and will only be deducted after the Zoom session completes.`,
        `The learner confirmed session ${id}. Your credits will be added only after the Zoom session completes.`]
    );
    // Ensure the termination job exists even if it was not created above.
    await scheduleEndMeetingJob(id, { ...current.rows[0], scheduled_start: current.rows[0].scheduled_start, hours: current.rows[0].hours, session_end_at: current.rows[0].session_end_at }, finalize);
    const updated = await finalize.query("SELECT * FROM sessions WHERE id = $1", [id]);
    await finalize.query("COMMIT");
    return res.status(200).json({ session: updated.rows[0] });
  } catch (error) {
    await finalize.query("ROLLBACK");
    return res.status(202).json({ error: "Zoom meeting was created, but booking finalization needs reconciliation.", processing: true });
  } finally {
    finalize.release();
  }
}

async function releaseReservedSession(id, booking) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const current = await client.query("SELECT * FROM sessions WHERE id = $1 FOR UPDATE", [id]);
    if (!current.rows[0] || current.rows[0].status !== BOOKING_STATUS.MEETING_PENDING) {
      await client.query("ROLLBACK");
      return;
    }
    if (current.rows[0].slot_id) {
      await client.query(
        `UPDATE sessions
         SET status = $2, meeting_status = 'failed', meeting_error = 'Zoom meeting creation failed; credit reservation released',
             payment_reference = NULL, zoom_creation_started_at = NULL, meeting_link = NULL, updated_at = now()
         WHERE id = $1`,
        [id, BOOKING_STATUS.CANCELLED]
      );
      await client.query(
        "UPDATE mentor_slots SET status = 'open', updated_at = now() WHERE id = $1 AND status = 'booked'",
        [current.rows[0].slot_id]
      );
    } else {
      await client.query(
        `UPDATE sessions
         SET status = $2, meeting_status = 'failed', meeting_error = 'Zoom meeting creation failed; credit reservation released',
             payment_reference = NULL, zoom_creation_started_at = NULL, updated_at = now()
         WHERE id = $1`,
        [id, BOOKING_STATUS.ACCEPTED]
      );
    }
    await releaseSessionReservation(client, id, `The Zoom meeting for session ${id} could not be created. The reservation was released and no credits were deducted.`);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// Durable job scheduling: insert into session_meeting_jobs with a UNIQUE(session_id, job_type).
// Uses ON CONFLICT DO NOTHING so scheduling is idempotent and safe under retries/restarts.
async function scheduleEndMeetingJob(sessionId, session, client = null) {
  const conn = client || getPool();
  const end = sessionEndAt(session);
  if (!end) return;
  const runAt = new Date(end.getTime() + 60_000); // 60s grace after scheduled end
  const sql = `INSERT INTO session_meeting_jobs (session_id, job_type, run_at)
               VALUES ($1, 'end_meeting', $2)
               ON CONFLICT (session_id, job_type) DO NOTHING`;
  if (client) {
    await client.query(sql, [sessionId, runAt.toISOString()]);
  } else {
    await conn.query(sql, [sessionId, runAt.toISOString()]);
  }
}
