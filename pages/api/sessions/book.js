import { query, getPool } from "../../../lib/db";
const { getUserFromReq } = require("../../../lib/auth");
const { computeSessionPrice } = require("../../../lib/pricing");
const { resolveSessionWindow } = require("../../../lib/sessionTime");
const { BOOKING_STATUS, ACTIVE_BOOKING_STATUSES } = require("../../../lib/sessionStatus");

export default async function handler(req, res) {
  const authUser = getUserFromReq(req);
  if (!authUser) return res.status(401).json({ error: "Not authenticated" });
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  // body: { courseId, hours/durationMinutes, scheduledStart OR (date,time,timeZone), skillLevel, requestKey }
  const body = req.body || {};
  const { courseId, skillLevel, requestKey } = body;
  if (!courseId || !skillLevel || !requestKey) {
    return res.status(400).json({ error: "courseId, skillLevel and requestKey are required" });
  }
  if (!["beginner", "intermediate", "advanced", "expert"].includes(skillLevel)) {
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
