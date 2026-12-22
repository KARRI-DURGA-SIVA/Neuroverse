const { BOOKING_STATUS } = require("./sessionStatus");

async function reservedCreditsForLearner(client, learnerId) {
  const result = await client.query(
    `SELECT COALESCE(SUM(total_charged_to_learner), 0) AS reserved
       FROM sessions
      WHERE learner_id = $1
        AND payment_status = 'reserved'
        AND status IN ('meeting_pending', 'confirmed', 'in_progress')`,
    [learnerId]
  );
  return Number(result.rows[0]?.reserved || 0);
}

async function availableCreditsForLearner(client, learnerId) {
  const user = await client.query("SELECT credits FROM users WHERE id = $1 FOR UPDATE", [learnerId]);
  const balance = Number(user.rows[0]?.credits || 0);
  const reserved = await reservedCreditsForLearner(client, learnerId);
  return { balance, reserved, available: Math.max(0, balance - reserved) };
}

async function settleCompletedSession(client, sessionId) {
  const result = await client.query("SELECT * FROM sessions WHERE id = $1 FOR UPDATE", [sessionId]);
  const session = result.rows[0];
  if (!session) throw settlementError("Session not found", 404);
  if (session.payment_status === "paid") return { session, duplicate: true };
  if (session.payment_status !== "reserved") {
    throw settlementError("This session has no active credit reservation", 409);
  }
  if (!session.meeting_started_at) {
    throw settlementError("Credits cannot be transferred because the Zoom session was not started", 409);
  }

  const participantIds = [session.learner_id, session.mentor_id]
    .map(String)
    .sort((left, right) => left.localeCompare(right));
  await client.query("SELECT id FROM users WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE", [participantIds]);

  const learner = await client.query("SELECT credits FROM users WHERE id = $1", [session.learner_id]);
  const charge = Number(session.total_charged_to_learner);
  if (Number(learner.rows[0]?.credits) < charge) {
    throw settlementError("The learner wallet no longer has enough credits to settle this session", 402);
  }

  const attempt = Number(session.payment_attempt || 1);
  await client.query("UPDATE users SET credits = credits - $1 WHERE id = $2", [charge, session.learner_id]);
  await client.query("UPDATE users SET credits = credits + $1 WHERE id = $2", [session.credited_to_mentor, session.mentor_id]);
  await client.query(
    `INSERT INTO transactions (user_id, type, credits, description) VALUES
       ($1, 'spend', $2, $3),
       ($4, 'earn', $5, $6)`,
    [
      session.learner_id, -charge, `session:${sessionId}:attempt:${attempt}:spend`,
      session.mentor_id, session.credited_to_mentor, `session:${sessionId}:attempt:${attempt}:earn`,
    ]
  );
  const updated = await client.query(
    `UPDATE sessions
        SET status = $2, payment_status = 'paid', updated_at = now()
      WHERE id = $1 RETURNING *`,
    [sessionId, BOOKING_STATUS.COMPLETED]
  );
  if (session.enrollment_id) {
    const progress = await client.query(
      `SELECT c.total_hours, COUNT(completed.id)::int AS completed_hours
       FROM course_enrollments e
       JOIN courses c ON c.id = e.course_id
       LEFT JOIN sessions completed
         ON completed.enrollment_id = e.id AND completed.status = 'completed'
       WHERE e.id = $1
       GROUP BY e.id, c.total_hours`,
      [session.enrollment_id]
    );
    if (progress.rows[0] && progress.rows[0].completed_hours >= progress.rows[0].total_hours) {
      await client.query(
        `UPDATE course_enrollments SET status = 'completed', updated_at = now()
         WHERE id = $1 AND status = 'active'`,
        [session.enrollment_id]
      );
    }
  }
  await client.query(
    `INSERT INTO notifications (user_id, message, type) VALUES
       ($1, $3, 'session_payment_completed'),
       ($2, $4, 'session_payment_completed')`,
    [
      session.learner_id,
      session.mentor_id,
      `Session ${sessionId} completed. ${charge} credits were deducted from your wallet.`,
      `Session ${sessionId} completed. ${session.credited_to_mentor} credits were added to your wallet.`,
    ]
  );
  return { session: updated.rows[0], duplicate: false };
}

async function releaseSessionReservation(client, sessionId, reason) {
  const updated = await client.query(
    `UPDATE sessions
        SET payment_status = 'released', payment_reference = NULL, updated_at = now()
      WHERE id = $1 AND payment_status = 'reserved'
      RETURNING *`,
    [sessionId]
  );
  const session = updated.rows[0];
  if (!session) return null;
  await client.query(
    "INSERT INTO notifications (user_id, message, type) VALUES ($1,$2,'session_payment_released')",
    [session.learner_id, reason || `The credit reservation for session ${sessionId} was released. No credits were deducted.`]
  );
  return session;
}

function settlementError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

module.exports = {
  reservedCreditsForLearner,
  availableCreditsForLearner,
  settleCompletedSession,
  releaseSessionReservation,
};
