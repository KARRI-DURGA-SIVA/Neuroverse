let cachedToken = null;
let tokenExpiresAt = 0;

function configurationError(message) {
  const error = new Error(message);
  error.definitive = true;
  return error;
}

async function getAccessToken() {
  const { ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET } = process.env;
  if (!ZOOM_ACCOUNT_ID || !ZOOM_CLIENT_ID || !ZOOM_CLIENT_SECRET) {
    throw configurationError("Zoom server-to-server OAuth is not configured");
  }
  if (cachedToken && tokenExpiresAt > Date.now() + 60_000) return cachedToken;

  const basic = Buffer.from(`${ZOOM_CLIENT_ID}:${ZOOM_CLIENT_SECRET}`).toString("base64");
  let response;
  try {
    response = await fetch(`https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${encodeURIComponent(ZOOM_ACCOUNT_ID)}`, {
      method: "POST",
      headers: { Authorization: `Basic ${basic}` },
    });
  } catch {
    throw configurationError("Could not connect to Zoom OAuth; no meeting was created");
  }
  const result = await response.json();
  if (!response.ok || !result.access_token) {
    throw configurationError(result.reason || result.message || "Zoom authentication failed");
  }
  cachedToken = result.access_token;
  tokenExpiresAt = Date.now() + Number(result.expires_in || 3600) * 1000;
  return cachedToken;
}

async function zoomRequest(path, { method = "GET", body } = {}) {
  const token = await getAccessToken();
  const response = await fetch(`https://api.zoom.us/v2${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.message || result.reason || "Zoom meeting request failed");
    error.definitive = response.status < 500;
    error.status = response.status;
    error.code = result.code;
    throw error;
  }
  return result;
}

async function createZoomMeeting({ sessionId, title, scheduledStart, durationMinutes }) {
  const host = process.env.ZOOM_USER_ID || "me";
  const start = new Date(scheduledStart);
  const meeting = await zoomRequest(`/users/${encodeURIComponent(host)}/meetings`, {
    method: "POST",
    body: {
      topic: `NuNovers Mentor Session — ${title || "Tutoring session"}`,
      type: 2,
      start_time: start.toISOString(),
      duration: Math.max(1, Math.round(Number(durationMinutes) || 60)),
      timezone: "UTC",
      agenda: `NuNovers session ${sessionId}`,
      settings: {
        waiting_room: true,
        join_before_host: false,
        approval_type: 2,
      },
    },
  });
  if (!meeting.id || !meeting.join_url) {
    const error = new Error("Zoom did not return a meeting ID and participant join URL");
    error.definitive = true;
    throw error;
  }
  return {
    id: String(meeting.id),
    uuid: meeting.uuid || null,
    joinUrl: meeting.join_url,
    startTime: meeting.start_time || start.toISOString(),
    duration: meeting.duration || Math.round(Number(durationMinutes) || 60),
  };
}

async function findZoomMeetingForSession(sessionId) {
  const host = process.env.ZOOM_USER_ID || "me";
  const result = await zoomRequest(
    `/users/${encodeURIComponent(host)}/meetings?type=scheduled&page_size=300`
  );
  const agendas = [`NeuroVerse session ${sessionId}`, `NuNovers session ${sessionId}`];
  const meeting = (result.meetings || []).find((item) => agendas.includes(item.agenda) && item.id && item.join_url);
  if (!meeting) return null;
  return {
    id: String(meeting.id),
    uuid: meeting.uuid || null,
    joinUrl: meeting.join_url,
    startTime: meeting.start_time || null,
    duration: meeting.duration || null,
  };
}

async function updateZoomMeetingDuration(meetingId, durationMinutes) {
  return zoomRequest(`/meetings/${encodeURIComponent(meetingId)}`, {
    method: "PATCH",
    body: { duration: durationMinutes },
  });
}

// Ends an active meeting. Zoom uses DELETE /meetings/{meetingId} to end it.
// Setting `action=end` is also supported; DELETE is idempotent enough for our
// use case — we treat "already ended / not found" as non-definitive so the
// job can be marked ended without retry storms.
async function endZoomMeeting(meetingId) {
  try {
    await zoomRequest(`/meetings/${encodeURIComponent(meetingId)}`, {
      method: "DELETE",
    });
    return { ended: true };
  } catch (error) {
    // If Zoom says it doesn't exist / is already over, the meeting is effectively ended.
    if (error?.status === 404 || error?.code === 3001 || error?.code === 3301) {
      return { ended: true, alreadyEnded: true };
    }
    throw error;
  }
}

async function getZoomMeeting(meetingId) {
  return zoomRequest(`/meetings/${encodeURIComponent(meetingId)}`);
}

function verifyZoomWebhookSignature({ requestTimestamp, signature, body }) {
  const secret = process.env.ZOOM_WEBHOOK_SECRET;
  if (!secret) {
    const error = new Error("ZOOM_WEBHOOK_SECRET is not configured");
    error.definitive = true;
    return { ok: false, error };
  }
  if (!requestTimestamp || !signature) {
    return { ok: false, error: new Error("Missing Zoom webhook timestamp or signature") };
  }
  const { createHmac } = require("crypto");
  const plainText = `v0:${requestTimestamp}:${typeof body === "string" ? body : JSON.stringify(body)}`;
  const expected = `v0=${createHmac("sha256", secret).update(plainText).digest("hex")}`;
  // Constant-time compare
  if (expected.length !== signature.length) return { ok: false, error: new Error("Invalid webhook signature") };
  const { timingSafeEqual } = require("crypto");
  try {
    if (timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) return { ok: true };
  } catch {
    // fall through
  }
  return { ok: false, error: new Error("Invalid webhook signature") };
}

function createZoomWebhookValidation(plainToken) {
  const secret = process.env.ZOOM_WEBHOOK_SECRET;
  if (!secret) throw configurationError("ZOOM_WEBHOOK_SECRET is not configured");
  const { createHmac } = require("crypto");
  return {
    plainToken,
    encryptedToken: createHmac("sha256", secret).update(String(plainToken || "")).digest("hex"),
  };
}

module.exports = { createZoomMeeting, findZoomMeetingForSession, updateZoomMeetingDuration, endZoomMeeting, getZoomMeeting, verifyZoomWebhookSignature, createZoomWebhookValidation };
