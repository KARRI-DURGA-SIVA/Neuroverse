import { getPool } from "../../../lib/db";
const { getUserFromReq } = require("../../../lib/auth");

export default async function handler(req, res) {
  const user = getUserFromReq(req);
  if (!user) return res.status(401).json({ error: "Not authenticated" });

  if (req.method === "GET") {
    const result = await getPool().query(
      `SELECT e.*, c.title AS course_title, c.skill_id, c.total_hours, s.name AS skill_name,
              learner.name AS learner_name, mentor.name AS mentor_name,
              COALESCE(progress.completed_hours, 0)::int AS completed_hours
       FROM course_enrollments e
       JOIN courses c ON c.id = e.course_id
       JOIN skills s ON s.id = c.skill_id
       JOIN users learner ON learner.id = e.learner_id
       JOIN users mentor ON mentor.id = e.mentor_id
       LEFT JOIN LATERAL (
         SELECT COUNT(*) AS completed_hours
         FROM sessions sess
         WHERE sess.enrollment_id = e.id AND sess.status = 'completed'
       ) progress ON true
       WHERE e.learner_id = $1 OR e.mentor_id = $1
       ORDER BY e.updated_at DESC, e.id DESC`,
      [user.id]
    );
    return res.status(200).json({ enrollments: result.rows });
  }

  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const courseId = String(req.body?.courseId || "");
  if (!/^\d{1,18}$/.test(courseId)) return res.status(400).json({ error: "A valid courseId is required" });

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const course = await client.query(
      `SELECT c.id, c.mentor_id, c.title, c.is_active, u.email AS mentor_email
       FROM courses c JOIN users u ON u.id = c.mentor_id
       WHERE c.id = $1 FOR UPDATE OF c`,
      [courseId]
    );
    if (!course.rows.length || course.rows[0].is_active === false) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Course not found" });
    }
    const selectedCourse = course.rows[0];
    if (String(selectedCourse.mentor_id) === String(user.id)) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "You cannot enroll in your own course" });
    }
    if (selectedCourse.mentor_email.endsWith("@demo.neuroverse.invalid")) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Sample courses cannot be requested" });
    }

    let enrollment = await client.query(
      "SELECT * FROM course_enrollments WHERE course_id = $1 AND learner_id = $2 FOR UPDATE",
      [courseId, user.id]
    );
    let notifyMentor = false;
    if (enrollment.rows.length && enrollment.rows[0].status === "completed") {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "You have already completed this course" });
    }
    if (enrollment.rows.length && enrollment.rows[0].status === "declined") {
      notifyMentor = true;
      enrollment = await client.query(
        `UPDATE course_enrollments SET status = 'pending', mentor_id = $3, updated_at = now()
         WHERE id = $1 AND learner_id = $2 RETURNING *`,
        [enrollment.rows[0].id, user.id, selectedCourse.mentor_id]
      );
    } else if (!enrollment.rows.length) {
      enrollment = await client.query(
        `INSERT INTO course_enrollments (course_id, learner_id, mentor_id)
         VALUES ($1,$2,$3) ON CONFLICT (course_id, learner_id) DO NOTHING RETURNING *`,
        [courseId, user.id, selectedCourse.mentor_id]
      );
      notifyMentor = enrollment.rows.length > 0;
      if (!enrollment.rows.length) {
        enrollment = await client.query(
          "SELECT * FROM course_enrollments WHERE course_id = $1 AND learner_id = $2 FOR UPDATE",
          [courseId, user.id]
        );
      }
    }
    const record = enrollment.rows[0];
    if (notifyMentor && record.status === "pending") {
      await client.query(
        `INSERT INTO notifications (user_id, message, type)
         VALUES ($1,$2,'enrollment_request')`,
        [selectedCourse.mentor_id, `${user.name || "A learner"} requested to enroll in "${selectedCourse.title}". Review it in Mentoring.`]
      );
    }
    await client.query("COMMIT");
    return res.status(notifyMentor ? 201 : 200).json({ enrollment: record, duplicate: !notifyMentor });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Course enrollment request failed:", error);
    return res.status(500).json({ error: "Course request could not be saved. Please try again." });
  } finally {
    client.release();
  }
}
