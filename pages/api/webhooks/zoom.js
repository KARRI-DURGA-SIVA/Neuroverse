import { getPool } from "../../../lib/db";
const { verifyZoomWebhookSignature, createZoomWebhookValidation } = require("../../../lib/zoom");
const { settleCompletedSession } = require("../../../lib/sessionSettlement");

export const config = { api: { bodyParser: false } };

async function readRawBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const signature = req.headers["x-zm-signature"] || req.headers["x-zm-signature-v0"];
  const timestamp = req.headers["x-zm-request-timestamp"] || req.headers["x-zm-request-timestamp-v0"];

  let rawBody;
  let event;
  try {
    rawBody = await readRawBody(req);
    event = JSON.parse(rawBody);
  } catch {
    return res.status(400).json({ error: "Invalid Zoom webhook body" });
  }

  const verification = verifyZoomWebhookSignature({ requestTimestamp: timestamp, signature, body: rawBody });
  if (!verification.ok) {
    return res.status(401).json({ error: "Invalid webhook signature" });
  }

  const eventType = event.event || "";
  const meetingId = event.payload?.object?.id;

  if (eventType === "endpoint.url_validation") {
    const plainToken = event.payload?.plainToken;
    if (!plainToken) return res.status(400).json({ error: "Missing Zoom validation token" });
    return res.status(200).json(createZoomWebhookValidation(plainToken));
  }

  try {
    if (eventType === "meeting.ended" && meetingId) {
      const client = await getPool().connect();
      try {
        await client.query("BEGIN");
        await client.query(
        `UPDATE sessions
           SET meeting_status = 'ended', meeting_ended_at = COALESCE(meeting_ended_at, now()), updated_at = now()
         WHERE zoom_meeting_id = $1 AND meeting_status != 'ended'`,
        [String(meetingId)]
        );
        const session = await client.query("SELECT * FROM sessions WHERE zoom_meeting_id = $1 FOR UPDATE", [String(meetingId)]);
        if (session.rows[0]?.meeting_started_at && session.rows[0]?.payment_status === "reserved") {
          await settleCompletedSession(client, session.rows[0].id);
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    } else if (eventType === "meeting.started" && meetingId) {
      await getPool().query(
        `UPDATE sessions
           SET status = CASE WHEN status = 'confirmed' THEN 'in_progress' ELSE status END,
               meeting_status = 'started', meeting_started_at = COALESCE(meeting_started_at, now()), updated_at = now()
         WHERE zoom_meeting_id = $1`,
        [String(meetingId)]
      );
    }
  } catch (error) {
    console.error("zoom-webhook error", error.message);
    // A non-2xx response asks Zoom to retry instead of silently losing the
    // payment-settlement event during a temporary database outage.
    return res.status(500).json({ error: "Zoom event could not be processed" });
  }

  return res.status(200).json({ ok: true });
}
