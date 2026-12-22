import { getPool } from "../../../lib/db";
const { getUserFromReq } = require("../../../lib/auth");

export default async function handler(req, res) {
  const user = getUserFromReq(req);
  if (!user) return res.status(401).json({ error: "Not authenticated" });
  if (req.method !== "PATCH") return res.status(405).json({ error: "Method not allowed" });
  const { id } = req.query;
  const status = req.body?.status;
  if (!["active", "declined"].includes(status)) return res.status(400).json({ error: "Status must be active or declined" });

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await client.query("SELECT * FROM course_enrollments WHERE id = $1 FOR UPDATE", [id]);
    const enrollment = result.rows[0];
    if (!enrollment) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Enrollment request not found" });
    }
    if (String(enrollment.mentor_id) !== String(user.id)) {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: "Only this course's mentor can respond" });
    }
    if (enrollment.status !== "pending") {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "This enrollment request has already been handled" });
    }
    const updated = await client.query(
      `UPDATE course_enrollments SET status = $2, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [id, status]
    );
    await client.query(
      "INSERT INTO notifications (user_id, message, type) VALUES ($1,$2,'enrollment_response')",
      [enrollment.learner_id, status === "active"
        ? "Your course request was accepted. You can now book an open one-hour slot."
        : "Your course request was declined. No credits were reserved."]
    );
    await client.query("COMMIT");
    return res.status(200).json({ enrollment: updated.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Course enrollment response failed:", error);
    return res.status(500).json({ error: "Enrollment response could not be saved." });
  } finally {
    client.release();
  }
}
