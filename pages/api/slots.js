import { getPool } from "../../lib/db";
import { metric } from "@vercel/functions";
const { getUserFromReq } = require("../../lib/auth");
const { resolveSessionWindow } = require("../../lib/sessionTime");

const IST = "Asia/Kolkata";

export default async function handler(req, res) {
  const user = getUserFromReq(req);
  if (!user) return res.status(401).json({ error: "Not authenticated" });

  if (req.method === "GET") {
    if (req.query.mine === "true") {
      const result = await getPool().query(
        `SELECT id, mentor_id, to_char(slot_date, 'YYYY-MM-DD') AS slot_date,
                start_time, end_time, time_zone, status, created_at, updated_at
         FROM mentor_slots
         WHERE mentor_id = $1 AND slot_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date
           AND status IN ('open', 'booked')
         ORDER BY slot_date, start_time LIMIT 100`,
        [user.id]
      );
      return res.status(200).json({ slots: result.rows });
    }

    if (req.query.enrollmentId) {
      const enrollmentId = String(req.query.enrollmentId);
      if (!/^\d{1,18}$/.test(enrollmentId)) return res.status(400).json({ error: "Invalid enrollmentId" });
      const result = await getPool().query(
        `SELECT slot.id, slot.mentor_id, to_char(slot.slot_date, 'YYYY-MM-DD') AS slot_date,
                slot.start_time, slot.end_time, slot.time_zone, slot.status, slot.created_at, slot.updated_at
         FROM course_enrollments enrollment
         JOIN mentor_slots slot ON slot.mentor_id = enrollment.mentor_id
         WHERE enrollment.id = $1 AND enrollment.learner_id = $2 AND enrollment.status = 'active'
           AND slot.status = 'open'
           AND (slot.slot_date + slot.start_time) AT TIME ZONE slot.time_zone > now()
         ORDER BY slot.slot_date, slot.start_time LIMIT 100`,
        [enrollmentId, user.id]
      );
      if (!result.rows.length) {
        const access = await getPool().query(
          "SELECT id FROM course_enrollments WHERE id = $1 AND learner_id = $2 AND status = 'active'",
          [enrollmentId, user.id]
        );
        if (!access.rows.length) return res.status(403).json({ error: "An active enrollment is required to view these slots" });
      }
      return res.status(200).json({ slots: result.rows });
    }

    if (req.query.skillId) {
      const skillId = String(req.query.skillId);
      const excludeMentorId = String(req.query.excludeMentorId || "0");
      if (!/^\d{1,18}$/.test(excludeMentorId)) return res.status(400).json({ error: "Invalid excludeMentorId" });
      if (!/^\d{1,18}$/.test(skillId)) return res.status(400).json({ error: "Invalid skillId" });
      const result = await getPool().query(
        `SELECT c.id AS course_id, c.title, c.total_hours, c.mentor_id, c.mentor_level,
                s.name AS skill_name, u.name AS mentor_name, slot.id AS slot_id,
                to_char(slot.slot_date, 'YYYY-MM-DD') AS slot_date, slot.start_time, slot.end_time
         FROM courses c
         JOIN skills s ON s.id = c.skill_id
         JOIN users u ON u.id = c.mentor_id
         JOIN mentor_slots slot ON slot.mentor_id = c.mentor_id
         WHERE c.skill_id = $1 AND c.is_active IS NOT FALSE AND c.mentor_id NOT IN ($2, $3)
           AND u.email NOT LIKE '%@demo.neuroverse.invalid' AND slot.status = 'open'
           AND (slot.slot_date + slot.start_time) AT TIME ZONE slot.time_zone > now()
         ORDER BY slot.slot_date, slot.start_time LIMIT 100`,
        [skillId, user.id, excludeMentorId]
      );
      return res.status(200).json({ alternatives: result.rows });
    }
    return res.status(400).json({ error: "Provide mine=true, enrollmentId, or skillId" });
  }

  if (req.method === "POST") {
    const date = String(req.body?.date || "");
    const startTime = String(req.body?.startTime || "");
    let window;
    try {
      window = resolveSessionWindow({ date, time: startTime, timeZone: IST, durationMinutes: 60 });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    const hour = Number(startTime.slice(0, 2));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^(09|1[0-7]):00$/.test(startTime) || hour < 9 || hour > 17) {
      return res.status(400).json({ error: "Choose an hourly start time from 09:00 through 17:00 IST" });
    }
    if (window.startUtc <= new Date()) return res.status(400).json({ error: "Choose a future slot" });

    const client = await getPool().connect();
    const startedAt = performance.now();
    let outcome = "error";
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [user.id]);
      const activeCourse = await client.query(
        `SELECT id FROM courses WHERE mentor_id = $1 AND is_active IS NOT FALSE LIMIT 1`,
        [user.id]
      );
      if (!activeCourse.rows.length) {
        outcome = "rejected";
        await client.query("ROLLBACK");
        return res.status(403).json({ error: "Publish an eligible course before adding availability" });
      }
      const overlap = await client.query(
        `SELECT id FROM sessions
         WHERE status = ANY($1) AND (learner_id = $2 OR mentor_id = $2)
           AND scheduled_start < $4 AND COALESCE(session_end_at, scheduled_start + hours * INTERVAL '1 hour') > $3
         LIMIT 1`,
        [["pending", "accepted", "meeting_pending", "confirmed", "in_progress"], user.id,
          window.startUtc.toISOString(), window.endUtc.toISOString()]
      );
      if (overlap.rows.length) {
        outcome = "rejected";
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "This slot overlaps an existing session" });
      }
      const inserted = await client.query(
        `INSERT INTO mentor_slots (mentor_id, slot_date, start_time, end_time, time_zone)
         VALUES ($1,$2,$3,$4,$5)
         RETURNING id, mentor_id, to_char(slot_date, 'YYYY-MM-DD') AS slot_date,
                   start_time, end_time, time_zone, status, created_at, updated_at`,
        [user.id, date, startTime, window.endTime, IST]
      );
      await client.query("COMMIT");
      outcome = "success";
      return res.status(201).json({ slot: inserted.rows[0] });
    } catch (error) {
      await client.query("ROLLBACK");
      if (error.code === "23505") {
        outcome = "rejected";
        return res.status(409).json({ error: "That slot already exists" });
      }
      if (error.code === "23514") {
        outcome = "rejected";
        return res.status(400).json({ error: "Slot must be one hour between 09:00 and 18:00 IST" });
      }
      console.error("Mentor slot publish failed:", error);
      return res.status(500).json({ error: "Slot could not be published." });
    } finally {
      metric("mentor_slots.published", 1, { outcome });
      metric("mentor_slots.publish_duration_ms", performance.now() - startedAt);
      client.release();
    }
  }

  if (req.method === "DELETE") {
    const slotId = String(req.query.id || "");
    if (!/^\d{1,18}$/.test(slotId)) return res.status(400).json({ error: "A valid slot id is required" });
    const result = await getPool().query(
      `UPDATE mentor_slots SET status = 'removed', updated_at = now()
       WHERE id = $1 AND mentor_id = $2 AND status = 'open' RETURNING id`,
      [slotId, user.id]
    );
    if (!result.rows.length) return res.status(409).json({ error: "Only your unbooked open slots can be removed" });
    return res.status(200).json({ ok: true });
  }

  res.setHeader("Allow", "GET, POST, DELETE");
  return res.status(405).json({ error: "Method not allowed" });
}
