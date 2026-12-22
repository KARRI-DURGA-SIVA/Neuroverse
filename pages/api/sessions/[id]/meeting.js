import { query, getPool } from "../../../../lib/db";
const { getUserFromReq } = require("../../../../lib/auth");
const { CANONICAL_BOOKING_STATUS, CANONICAL_MEETING_STATUS, describeSessionState } = require("../../../../lib/sessionStatus");
const { canJoinSession, sessionEndAt } = require("../../../../lib/sessionTime");

export default async function handler(req, res) {
  const authUser = getUserFromReq(req);
  if (!authUser) return res.status(401).json({ error: "Not authenticated" });
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });

  const { id } = req.query;
  const sessRes = await query(
    `SELECT sess.*, c.title as course_title, s.name as skill_name,
            lu.name as learner_name, lu.email as learner_email, lu.profile_pic as learner_profile_pic,
            mu.name as mentor_name, mu.email as mentor_email, mu.profile_pic as mentor_profile_pic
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

  const now = Date.now();
  const end = sessionEndAt(session);
  const joinAllowed = canJoinSession(session, now);

  return res.status(200).json({
    session: {
      ...session,
      // Do not expose a reusable Zoom URL before the agreed access window.
      // Reconnecting does not change the wall-clock window or countdown.
      meeting_link: joinAllowed ? session.meeting_link : null,
      meeting_ready: Boolean(session.meeting_link),
      booking_status: CANONICAL_BOOKING_STATUS[session.status] || session.status,
      meeting_status: CANONICAL_MEETING_STATUS[session.meeting_status] || session.meeting_status,
      join_allowed: joinAllowed,
      session_end_at: end ? end.toISOString() : session.session_end_at,
      join_opens_in_minutes: (() => {
        const start = new Date(session.scheduled_start).getTime();
        const opensAt = start - 15 * 60_000;
        if (now >= opensAt) return 0;
        return Math.ceil((opensAt - now) / 60000);
      })(),
    },
    state: describeSessionState(session, now),
  });
}
