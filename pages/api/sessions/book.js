import { query, getPool } from "../../../lib/db";
import { metric } from "@vercel/functions";
const { getUserFromReq } = require("../../../lib/auth");
const { computeSessionPrice } = require("../../../lib/pricing");
const { resolveSessionWindow } = require("../../../lib/sessionTime");
const { BOOKING_STATUS, ACTIVE_BOOKING_STATUSES } = require("../../../lib/sessionStatus");
const { availableCreditsForLearner } = require("../../../lib/sessionSettlement");

export default async function handler(req, res) {
  const authUser = getUserFromReq(req);
  if (!authUser) return res.status(401).json({ error: "Not authenticated" });
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  if (req.body?.slotId) return bookMentorSlot(req, res, authUser);

  // body: { courseId, hours/durationMinutes, scheduledStart OR (date,time,timeZone), skillLevel, requestKey }
  const body = req.body || {};
  const { courseId, skillLevel, requestKey } = body;
  if (!courseId || !skillLevel || !requestKey) {
    return res.status(400).json({ error: "courseId, skillLevel and requestKey are required" });
  }

  async function bookMentorSlot(req, res, authUser) {
    const { enrollmentId, requestKey } = req.body || {};
    const slotId = String(req.body?.slotId || "");
    if (!/^\d{1,18}$/.test(slotId) || !/^\d{1,18}$/.test(String(enrollmentId || ""))) {
      return res.status(400).json({ error: "A valid slotId and enrollmentId are required" });
    }
    if (!/^[\w-]{8,100}$/.test(String(requestKey || ""))) {
      return res.status(400).json({ error: "A valid request key is required" });
    }

    const client = await getPool().connect();
    const startedAt = performance.now();
    let outcome = "error";
    try {
      await client.query("BEGIN");
      const duplicate = await client.query(
        "SELECT * FROM sessions WHERE learner_id = $1 AND request_key = $2 FOR UPDATE",
        [authUser.id, requestKey]
      );
      if (duplicate.rows.length) {
        await client.query("COMMIT");
        outcome = "duplicate";
        return res.status(200).json({ session: duplicate.rows[0], duplicate: true });
      }

      const slotResult = await client.query(
        `SELECT id, mentor_id, to_char(slot_date, 'YYYY-MM-DD') AS slot_date,
                start_time, end_time, time_zone, status
         FROM mentor_slots WHERE id = $1 FOR UPDATE`,
        [slotId]
      );
      const slot = slotResult.rows[0];
      if (!slot || slot.status !== "open") throw bookingError("This slot is no longer available", 409);

      const enrollmentResult = await client.query(
        `SELECT e.*, c.title, c.skill_id, c.total_hours, c.base_rate_credits, c.mentor_level,
                c.is_active, s.difficulty_factor, mr.avg_rating, mr.total_reviews,
                mentor.email AS mentor_email
         FROM course_enrollments e
         JOIN courses c ON c.id = e.course_id
         JOIN skills s ON s.id = c.skill_id
         JOIN users mentor ON mentor.id = e.mentor_id
         LEFT JOIN mentor_reputation mr ON mr.mentor_id = e.mentor_id
         WHERE e.id = $1 AND e.learner_id = $2
           AND e.status = 'active' AND e.mentor_id = $3
         FOR UPDATE OF e, c`,
        [enrollmentId, authUser.id, slot.mentor_id]
      );
      if (!enrollmentResult.rows.length) throw bookingError("An active enrollment with this mentor is required", 403);
      const enrollment = enrollmentResult.rows[0];
      if (enrollment.mentor_email.endsWith("@demo.neuroverse.invalid")) throw bookingError("Sample courses cannot be booked", 400);

      const courseProgress = await client.query(
        `SELECT COUNT(*)::int AS booked_hours
         FROM sessions
         WHERE enrollment_id = $1 AND status NOT IN ('cancelled', 'declined')`,
        [enrollment.id]
      );
      if (courseProgress.rows[0].booked_hours >= Number(enrollment.total_hours)) {
        throw bookingError("All sessions for this course have already been booked", 409);
      }

      const sessionWindow = resolveSessionWindow({
        date: slot.slot_date,
        time: String(slot.start_time).slice(0, 5),
        timeZone: "Asia/Kolkata",
        durationMinutes: 60,
      });
      if (sessionWindow.startUtc <= new Date()) throw bookingError("This slot has already passed", 409);

      const participantIds = [authUser.id, slot.mentor_id].map(String).sort((left, right) => left.localeCompare(right));
      await client.query("SELECT id FROM users WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE", [participantIds]);

      const overlap = await client.query(
        `SELECT id FROM sessions
         WHERE status = ANY($1)
           AND (learner_id = $2 OR mentor_id = $2 OR learner_id = $3 OR mentor_id = $3)
           AND scheduled_start < $5::timestamptz
           AND COALESCE(session_end_at, scheduled_start + hours * INTERVAL '1 hour') > $4::timestamptz
         LIMIT 1`,
        [ACTIVE_BOOKING_STATUSES, authUser.id, slot.mentor_id,
          sessionWindow.startUtc.toISOString(), sessionWindow.endUtc.toISOString()]
      );
      if (overlap.rows.length) throw bookingError("This slot overlaps another session for you or the mentor", 409);

      const dailyBooking = await client.query(
        `SELECT id FROM sessions
         WHERE learner_id = $1 AND session_date = $2
           AND status NOT IN ('cancelled', 'declined')
         LIMIT 1`,
        [authUser.id, slot.slot_date]
      );
      if (dailyBooking.rows.length) throw bookingError("You can book at most one session per day", 409);

      const price = computeSessionPrice({
        baseRate: Number(enrollment.base_rate_credits),
        mentorLevel: enrollment.mentor_level,
        skillDifficultyFactor: Number(enrollment.difficulty_factor),
        mentorAvgRating: Number(enrollment.avg_rating),
        mentorTotalReviews: Number(enrollment.total_reviews),
        hours: 1,
      });
      const wallet = await availableCreditsForLearner(client, authUser.id);
      if (wallet.available < price.totalChargedToLearner) {
        throw bookingError("Not enough available credits for this one-hour session. Add credits and try again.", 402);
      }

      const lockedSlot = await client.query(
        `UPDATE mentor_slots SET status = 'booked', updated_at = now()
         WHERE id = $1 AND status = 'open' RETURNING id`,
        [slot.id]
      );
      if (!lockedSlot.rows.length) throw bookingError("This slot is no longer available", 409);

      const sessionResult = await client.query(
        `INSERT INTO sessions
           (learner_id, mentor_id, course_id, enrollment_id, slot_id, hours, scheduled_start,
            session_date, start_time, end_time, duration_minutes, session_end_at, time_zone,
            price_per_hour, base_credits, platform_fee_credits, total_charged_to_learner,
            credited_to_mentor, status, meeting_link, meeting_status, skill_level,
            payment_status, payment_attempt, request_key)
         VALUES ($1,$2,$3,$4,$5,1,$6,$7,$8,$9,60,$10,'Asia/Kolkata',
            $11,$12,$13,$14,$15,$16,NULL,'not_created',$17,'reserved',1,$18)
         RETURNING *`,
        [authUser.id, slot.mentor_id, enrollment.course_id, enrollment.id, slot.id,
          sessionWindow.startUtc.toISOString(), slot.slot_date, slot.start_time, slot.end_time,
          sessionWindow.endUtc.toISOString(), price.pricePerHour, price.baseCredits,
          price.platformFee, price.totalChargedToLearner, price.creditedToMentor,
          BOOKING_STATUS.MEETING_PENDING, enrollment.mentor_level, requestKey]
      );
      const session = sessionResult.rows[0];
      await client.query(
        `INSERT INTO notifications (user_id, message, type) VALUES
         ($1,$3,'session_booked'), ($2,$4,'session_booked')`,
        [authUser.id, slot.mentor_id,
          `Your one-hour session for "${enrollment.title}" is booked. ${price.totalChargedToLearner} credits are reserved until completion.`,
          `A learner booked a one-hour session for "${enrollment.title}". ${price.creditedToMentor} credits will transfer after completion.`]
      );
      await client.query("COMMIT");
      outcome = "success";
      return res.status(201).json({ session, price });
    } catch (error) {
      await client.query("ROLLBACK");
      if (error.code === "23505") {
        outcome = "rejected";
        return res.status(409).json({ error: "This slot or day has already been booked" });
      }
      if (error.statusCode) {
        outcome = "rejected";
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error("Mentor slot booking failed:", error);
      return res.status(500).json({ error: "This session could not be booked. Please try again." });
    } finally {
      metric("sessions.slot_booked", 1, { outcome });
      metric("sessions.slot_booking_duration_ms", performance.now() - startedAt);
      client.release();
    }
  }

  function bookingError(message, statusCode) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
  }
  if (!["beginner", "intermediate", "expert"].includes(skillLevel)) {
    return res.status(400).json({ error: "Invalid session skill level" });
  }
  if (!/^[\w-]{8,100}$/.test(String(requestKey))) {
    return res.status(400).json({ error: "A valid request key is required" });
  }

  let window;
  try {
    const durationMinutes = body.durationMinutes !== undefined
      ? body.durationMinutes
      : Number(body.hours) * 60;
    window = resolveSessionWindow({
      date: body.date,
      time: body.time,
      timeZone: body.timeZone,
      scheduledStart: body.scheduledStart,
      durationMinutes,
    });
  } catch (err) {
    return res.status(err.statusCode || 400).json({ error: err.message });
  }

  const hours = window.durationMinutes / 60;
  const pool = getPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // Prevent accidental duplicate booking requests for the same idempotency key.
    const existingRequest = await client.query(
      "SELECT * FROM sessions WHERE learner_id = $1 AND request_key = $2 FOR UPDATE",
      [authUser.id, requestKey]
    );
    if (existingRequest.rows.length) {
      await client.query("COMMIT");
      return res.status(200).json({ session: existingRequest.rows[0], duplicate: true });
    }

    const courseRes = await client.query(
      `SELECT c.*, s.difficulty_factor, mr.avg_rating, mr.total_reviews,
              mentor.email as mentor_email, mentor.name as mentor_name
       FROM courses c
       JOIN skills s ON c.skill_id = s.id
       JOIN users mentor ON mentor.id = c.mentor_id
       LEFT JOIN mentor_reputation mr ON mr.mentor_id = c.mentor_id
       WHERE c.id = $1
       FOR UPDATE OF c`,
      [courseId]
    );
    if (courseRes.rows.length === 0) throw new Error("Course not found");
    const course = courseRes.rows[0];

    if (course.mentor_id === authUser.id) throw new Error("You cannot book your own course");
    if (course.mentor_email && course.mentor_email.endsWith("@demo.neuroverse.invalid")) throw new Error("Sample courses cannot be booked");
    if (!Number.isFinite(hours) || hours < 0.5 || hours > 3) {
      throw new Error("Session duration must be between 0.5 and 3 hours");
    }
    if (window.startUtc <= new Date()) {
      throw new Error("Choose a future session time");
    }

    const participantIds = [authUser.id, course.mentor_id].map(String).sort();
    await client.query(
      "SELECT id, name FROM users WHERE id = ANY($1) ORDER BY id FOR UPDATE",
      [participantIds]
    );
    const learner = await client.query("SELECT name, time_zone FROM users WHERE id = $1 FOR UPDATE", [authUser.id]);
    const learnerName = learner.rows[0]?.name || "A learner";

    // Prevent overlapping sessions for either participant (including pending/accepted).
    const overlap = await client.query(
      `SELECT id FROM sessions
       WHERE status = ANY($1)
         AND (learner_id = $2 OR mentor_id = $2 OR learner_id = $3 OR mentor_id = $3)
         AND scheduled_start < $5::timestamptz
         AND COALESCE(session_end_at, scheduled_start + (hours * interval '1 hour')) > $4::timestamptz
       LIMIT 1`,
      [ACTIVE_BOOKING_STATUSES, authUser.id, course.mentor_id, window.startUtc.toISOString(), window.endUtc.toISOString()]
    );
    if (overlap.rows.length) {
      const conflict = new Error("You already have a pending or booked session at this time. Choose a different time.");
      conflict.statusCode = 409;
      throw conflict;
    }

    const price = computeSessionPrice({
      baseRate: Number(course.base_rate_credits),
      mentorLevel: course.mentor_level,
      sessionLevel: skillLevel,
      skillDifficultyFactor: Number(course.difficulty_factor),
      mentorAvgRating: Number(course.avg_rating),
      mentorTotalReviews: Number(course.total_reviews),
      hours,
    });

    const sessionRes = await client.query(
      `INSERT INTO sessions
        (learner_id, mentor_id, course_id, hours, scheduled_start,
         session_date, start_time, end_time, duration_minutes, session_end_at, time_zone,
         price_per_hour, base_credits, platform_fee_credits, total_charged_to_learner,
         credited_to_mentor, status, meeting_link, meeting_status, skill_level, request_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'not_created',$19,$20)
       ON CONFLICT (learner_id, request_key) DO NOTHING RETURNING *`,
      [
        authUser.id,
        course.mentor_id,
        courseId,
        hours,
        window.startUtc.toISOString(),
        window.sessionDate,
        window.startTime,
        window.endTime,
        window.durationMinutes,
        window.endUtc.toISOString(),
        window.timeZone,
        price.pricePerHour,
        price.baseCredits,
        price.platformFee,
        price.totalChargedToLearner,
        price.creditedToMentor,
        BOOKING_STATUS.PENDING,
        null,
        skillLevel,
        requestKey,
      ]
    );
    if (!sessionRes.rows.length) {
      const duplicate = await client.query(
        "SELECT * FROM sessions WHERE learner_id = $1 AND request_key = $2 FOR UPDATE",
        [authUser.id, requestKey]
      );
      await client.query("COMMIT");
      return res.status(200).json({ session: duplicate.rows[0], duplicate: true });
    }
    const session = sessionRes.rows[0];

    const requestedTime = window.startUtc.toLocaleString();
    await client.query(
      `INSERT INTO notifications (user_id, message, type) VALUES
       ($1,$2,'session_request'), ($3,$4,'session_booked')`,
      [
        course.mentor_id,
        `${learnerName} requested "${course.title}" for ${requestedTime} (${window.durationMinutes} min). Review it in Mentoring.`,
        authUser.id,
        `Your request for "${course.title}" on ${requestedTime} (${window.durationMinutes} min) was sent to ${course.mentor_name || "your mentor"}.`,
      ]
    );

    await client.query("COMMIT");

    return res.status(201).json({
      session,
      price,
      window,
      message: "Session request sent to the mentor for approval. You’ll be notified when they accept or reject it.",
    });
  } catch (err) {
    await client.query("ROLLBACK");
    return res.status(err.statusCode || 400).json({ error: err.message });
  } finally {
    client.release();
  }
}
