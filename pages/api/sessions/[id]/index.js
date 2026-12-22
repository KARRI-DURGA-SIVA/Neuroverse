import { query, getPool } from "../../../../lib/db";
const { getUserFromReq } = require("../../../../lib/auth");
const { BOOKING_STATUS, MEETING_STATUS, assertBookingTransition, ACTIVE_BOOKING_STATUSES } = require("../../../../lib/sessionStatus");
const { sessionEndAt, canJoinSession } = require("../../../../lib/sessionTime");
const { settleCompletedSession } = require("../../../../lib/sessionSettlement");

export default async function handler(req, res) {
  const authUser = getUserFromReq(req);
  if (!authUser) return res.status(401).json({ error: "Not authenticated" });
  const { id } = req.query;

  const sessRes = await query(
    `SELECT sess.*, c.title as course_title, s.name as skill_name,
            lu.name as learner_name, lu.profile_pic as learner_profile_pic,
            lu.bio as learner_bio, lu.languages as learner_languages,
            mu.name as mentor_name, mu.profile_pic as mentor_profile_pic
     FROM sessions sess
     JOIN courses c ON sess.course_id = c.id
     JOIN skills s ON c.skill_id = s.id
     JOIN users lu ON sess.learner_id = lu.id
     JOIN users mu ON sess.mentor_id = mu.id
     WHERE sess.id = $1`,
    [id]
  );
  if (sessRes.rows.length === 0) return res.status(404).json({ error: "Session not found" });
  const session = sessRes.rows[0];

  if (String(session.learner_id) !== String(authUser.id) && String(session.mentor_id) !== String(authUser.id)) {
    return res.status(403).json({ error: "Not part of this session" });
  }

  if (req.method === "GET") {
    const files = await query("SELECT * FROM session_files WHERE session_id = $1 ORDER BY created_at", [id]);
    const messages = await query("SELECT * FROM messages WHERE session_id = $1 ORDER BY created_at", [id]);
    const joinAllowed = canJoinSession(session);
    return res.status(200).json({
      session: {
        ...session,
        meeting_link: joinAllowed ? session.meeting_link : null,
        meeting_ready: Boolean(session.meeting_link),
        join_allowed: joinAllowed,
      },
      files: files.rows,
      messages: messages.rows,
    });
  }

  if (req.method === "PATCH") {
    const { status } = req.body || {};
    const allowed = ["accepted", "declined", "cancelled", "completed"];
    if (!allowed.includes(status)) return res.status(400).json({ error: "Invalid status" });

    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      const locked = await client.query("SELECT * FROM sessions WHERE id = $1 FOR UPDATE", [id]);
      const current = locked.rows[0];
      if (!current) throw sessionError("Session not found", 404);

      if (status === "accepted" || status === "declined") {
        if (String(authUser.id) !== String(current.mentor_id)) throw sessionError("Only the mentor can respond to this request", 403);
        if (current.status !== BOOKING_STATUS.PENDING) throw sessionError("This request has already been handled", 409);

        if (status === "accepted") {
          assertBookingTransition(current.status, BOOKING_STATUS.ACCEPTED);
          const participantIds = [current.learner_id, current.mentor_id].map(String).sort();
          await client.query(
            "SELECT id FROM users WHERE id = ANY($1) ORDER BY id FOR UPDATE",
            [participantIds]
          );
          const endInstant = sessionEndAt(current);
          const requestedEnd = endInstant ? endInstant.toISOString() : new Date(new Date(current.scheduled_start).getTime() + Number(current.hours) * 60 * 60 * 1000).toISOString();
          const overlap = await client.query(
            `SELECT id FROM sessions
             WHERE id != $1 AND status = ANY($6)
               AND (learner_id = $2 OR mentor_id = $2 OR learner_id = $3 OR mentor_id = $3)
               AND scheduled_start < $5::timestamptz
               AND COALESCE(session_end_at, scheduled_start + (hours * interval '1 hour')) > $4::timestamptz
             LIMIT 1`,
            [id, current.learner_id, current.mentor_id, current.scheduled_start, requestedEnd, ACTIVE_BOOKING_STATUSES]
          );
          if (overlap.rows.length) throw sessionError("This time now overlaps another pending or booked session. Please decline this request.", 409);
          const course = await client.query("SELECT title FROM courses WHERE id = $1", [current.course_id]);
          await client.query(
            `UPDATE sessions SET status = $2, mentor_accepted_at = now(), updated_at = now(),
                                 meeting_status = COALESCE(meeting_status, 'not_created')
             WHERE id = $1`,
            [id, BOOKING_STATUS.ACCEPTED]
          );
          await client.query(
            "INSERT INTO notifications (user_id, message, type) VALUES ($1,$2,'session_accepted')",
            [current.learner_id, `Your request for "${course.rows[0].title}" was accepted. Confirm the schedule from My Learning to spend wallet credits and book the session.`]
          );
        } else {
          assertBookingTransition(current.status, BOOKING_STATUS.REJECTED);
          const rejectionReason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) : "";
          await client.query(
            `UPDATE sessions
             SET status = $2, rejected_at = now(), rejection_reason = $3,
                 meeting_link = NULL, zoom_meeting_id = NULL, zoom_meeting_uuid = NULL,
                 meeting_status = 'not_created', meeting_error = NULL,
                 updated_at = now()
             WHERE id = $1`,
            [id, BOOKING_STATUS.REJECTED, rejectionReason || null]
          );
          const reasonText = rejectionReason ? ` Reason: ${rejectionReason}` : "";
          await client.query(
            "INSERT INTO notifications (user_id, message, type) VALUES ($1,$2,'session_declined')",
            [current.learner_id, `The mentor declined your session request. No credits were charged.${reasonText}`]
          );
        }
      } else if (status === "cancelled") {
        if (String(authUser.id) !== String(current.learner_id) && String(authUser.id) !== String(current.mentor_id)) throw sessionError("Not part of this session", 403);
        const slotBooking = Boolean(current.slot_id);
        const slotCanCancel = slotBooking
          && [BOOKING_STATUS.MEETING_PENDING, BOOKING_STATUS.CONFIRMED].includes(current.status)
          && !current.meeting_started_at
          && new Date(current.scheduled_start).getTime() > Date.now();
        if (![BOOKING_STATUS.PENDING, BOOKING_STATUS.ACCEPTED].includes(current.status) && !slotCanCancel) {
          throw sessionError("This session can no longer be cancelled.", 409);
        }
        assertBookingTransition(current.status, BOOKING_STATUS.CANCELLED);
        const participantIds = [current.learner_id, current.mentor_id].map(String).sort((left, right) => left.localeCompare(right));
        await client.query("SELECT id FROM users WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE", [participantIds]);
        await client.query(
          "UPDATE sessions SET status = $2, meeting_link = NULL, updated_at = now() WHERE id = $1",
          [id, BOOKING_STATUS.CANCELLED]
        );
        if (current.payment_status === "reserved") {
          await releaseSessionReservation(client, id, `Session ${id} was cancelled. The reserved credits are available again.`);
        }
        if (current.slot_id) {
          await client.query(
            "UPDATE mentor_slots SET status = 'open', updated_at = now() WHERE id = $1 AND status = 'booked'",
            [current.slot_id]
          );
        }
        const notifiedUserId = authUser.id === current.learner_id ? current.mentor_id : current.learner_id;
        await client.query("INSERT INTO notifications (user_id, message, type) VALUES ($1,$2,'session_cancelled')", [notifiedUserId, slotBooking ? "A booked session was cancelled. The slot is open again and reserved credits were released." : "A pending session request was withdrawn."]);
      } else {
        if (String(authUser.id) !== String(current.mentor_id)) throw sessionError("Only the mentor can complete this session", 403);
        if (![BOOKING_STATUS.CONFIRMED, BOOKING_STATUS.IN_PROGRESS].includes(current.status)) throw sessionError("Only a booked session can be completed", 409);
        assertBookingTransition(current.status, BOOKING_STATUS.COMPLETED);
        const end = sessionEndAt(current);
        if (!current.meeting_started_at) throw sessionError("Credits cannot be transferred because the Zoom session was not started", 409);
        if (current.meeting_status !== MEETING_STATUS.ENDED && end && Date.now() < end.getTime()) {
          throw sessionError("Complete the session after the scheduled time ends or Zoom reports that the meeting ended", 409);
        }
        if (current.payment_status === "reserved") {
          await settleCompletedSession(client, id);
        } else if (current.payment_status === "paid") {
          // Compatibility for sessions paid before completion-only settlement was introduced.
          await client.query("UPDATE sessions SET status = $2, updated_at = now() WHERE id = $1", [id, BOOKING_STATUS.COMPLETED]);
        } else {
          throw sessionError("This session has no active credit reservation", 409);
        }
      }

      const updated = await client.query("SELECT * FROM sessions WHERE id = $1", [id]);
      await client.query("COMMIT");
      return res.status(200).json({ session: updated.rows[0] });
    } catch (err) {
      await client.query("ROLLBACK");
      return res.status(err.statusCode || 400).json({ error: err.message });
    } finally {
      client.release();
    }
  }

  return res.status(405).json({ error: "Method not allowed" });
}

function sessionError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}
