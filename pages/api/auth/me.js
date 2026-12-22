
import { query } from "../../../lib/db";
import { getAuthenticatedUser } from "../../../lib/auth";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ message: "Method not allowed" });
  }

  try {
    const auth = getAuthenticatedUser(req);

    if (!auth) {
      return res.status(401).json({
        message: "Please log in again",
      });
    }

    const result = await query(
      `SELECT id, name, email, age, bio, profile_pic, credits, created_at
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [auth.userId]
    );

    const user = result.rows[0];

    if (!user) {
      return res.status(401).json({
        message: "User account not found",
      });
    }

    const reservedResult = await query(
      `SELECT COALESCE(SUM(total_charged_to_learner), 0) AS reserved
         FROM sessions
        WHERE learner_id = $1 AND payment_status = 'reserved'
          AND status IN ('meeting_pending', 'confirmed', 'in_progress')`,
      [auth.userId]
    );
    const reservedCredits = Number(reservedResult.rows[0]?.reserved || 0);
    return res.status(200).json({
      user: {
        ...user,
        reserved_credits: reservedCredits,
        available_credits: Math.max(0, Number(user.credits) - reservedCredits),
      },
    });
  } catch (error) {
    console.error("Authentication check error:", error);

    return res.status(500).json({
      message: "Unable to verify your session",
    });
  }
}
