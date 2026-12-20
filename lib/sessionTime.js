// lib/sessionTime.js
// Time-zone aware helpers for mentor bookings.
//
// Storage rules
// -------------
// * `sessions.scheduled_start` and `sessions.session_end_at` are TIMESTAMPTZ and
//   always hold the absolute instant (UTC internally).
// * `sessions.session_date`, `sessions.start_time` and `sessions.end_time` keep
//   the *intended local wall-clock time* of the session, together with
//   `sessions.time_zone` (an IANA zone such as "Asia/Kolkata").
//
// That combination is what lets the learner and the mentor see the same session
// in their own local time, and it lets the server re-derive the exact instant
// (including daylight-saving transitions) without trusting the browser.

const DEFAULT_TIME_ZONE = "UTC";
const MIN_SESSION_MINUTES = 30;
// Product requirement: a learner and mentor may agree on any duration from
// 30 minutes up to three hours.
const MAX_SESSION_MINUTES = 180;

function isValidTimeZone(timeZone) {
  if (!timeZone || typeof timeZone !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format();
    return true;
  } catch {
    return false;
  }
}

function getAppTimeZone() {
  const configured = String(process.env.APP_TIMEZONE || "").trim();
  return isValidTimeZone(configured) ? configured : DEFAULT_TIME_ZONE;
}

// Offset (in ms) of `timeZone` relative to UTC at the given instant.
// Positive east of Greenwich.
function getTimeZoneOffsetMs(date, timeZone) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) % 24,
    Number(parts.minute),
    Number(parts.second)
  );
  return asUtc - date.getTime();
}

// Converts a wall-clock date + time expressed in `timeZone` into the absolute
// instant. Handles daylight-saving transitions by re-checking the offset at the
// resolved instant.
function zonedWallClockToUtc({ date, time, timeZone }) {
  const dateParts = parseDateParts(date);
  const timeParts = parseTimeParts(time);
  const naiveUtc = Date.UTC(
    dateParts.year,
    dateParts.month - 1,
    dateParts.day,
    timeParts.hour,
    timeParts.minute,
    timeParts.second
  );
  const firstOffset = getTimeZoneOffsetMs(new Date(naiveUtc), timeZone);
  let timestamp = naiveUtc - firstOffset;
  const secondOffset = getTimeZoneOffsetMs(new Date(timestamp), timeZone);
  if (secondOffset !== firstOffset) timestamp = naiveUtc - secondOffset;
  return new Date(timestamp);
}

// "YYYY-MM-DD" -> { year, month, day }
function parseDateParts(date) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || "").trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  return { year, month, day };
}

// "HH:MM" or "HH:MM:SS" -> { hour, minute, second }
function parseTimeParts(time) {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(time || "").trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] || 0);
  if (hour > 23 || minute > 59 || second > 59) return null;
  return { hour, minute, second };
}

// "YYYY-MM-DD HH:MM[:SS]" -> { date, time }
function parseDateTimeString(value) {
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)/.exec(String(value || "").trim());
  if (!match) return null;
  return { date: match[1], time: match[2].length === 5 ? `${match[2]}:00` : match[2] };
}

function pad(value) {
  return String(value).padStart(2, "0");
}

// Renders an instant as "YYYY-MM-DD HH:MM" in the given zone.
function formatInTimeZone(date, timeZone) {
  const instant = date instanceof Date ? date : new Date(date);
  if (!Number.isFinite(instant.getTime())) return null;
  const parts = {};
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  for (const part of formatter.formatToParts(instant)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${pad(Number(parts.hour) % 24)}:${parts.minute}:${parts.second}`,
    timeLabel: `${pad(Number(parts.hour) % 24)}:${parts.minute}`,
  };
}

// Adds whole minutes to a "HH:MM:SS" wall-clock string, wrapping past midnight.
function addMinutesToWallClock(time, minutes) {
  const parts = parseTimeParts(time);
  if (!parts) return null;
  const total = parts.hour * 3600 + parts.minute * 60 + parts.second + minutes * 60;
  const dayOffset = Math.floor(total / 86400);
  const rest = ((total % 86400) + 86400) % 86400;
  const hour = Math.floor(rest / 3600);
  const minute = Math.floor((rest % 3600) / 60);
  const second = rest % 60;
  return {
    time: `${pad(hour)}:${pad(minute)}:${pad(second)}`,
    dayOffset,
  };
}

/**
 * Resolves and validates the session window for a booking request.
 *
 * Accepts either an explicit local wall-clock (`date` + `time` + `timeZone`) or
 * an absolute ISO instant (`scheduledStart`). The returned object carries both
 * representations so the caller can persist the UTC instant *and* the intended
 * local time.
 */
function resolveSessionWindow(input = {}) {
  const durationMinutes = Math.round(Number(input.durationMinutes));
  if (!Number.isFinite(durationMinutes) || durationMinutes < MIN_SESSION_MINUTES || durationMinutes > MAX_SESSION_MINUTES) {
    throw timeError(`Session duration must be between ${MIN_SESSION_MINUTES} and ${MAX_SESSION_MINUTES} minutes.`);
  }

  const requestedZone = String(input.timeZone || "").trim();
  const timeZone = isValidTimeZone(requestedZone) ? requestedZone : getAppTimeZone();

  let startUtc = null;
  let localDate = null;
  let localTime = null;

  if (input.date && input.time) {
    const parsedDate = parseDateParts(input.date);
    const parsedTime = parseTimeParts(input.time);
    if (!parsedDate) throw timeError("Invalid session date.");
    if (!parsedTime) throw timeError("Invalid session start time.");
    localDate = input.date;
    localTime = `${pad(parsedTime.hour)}:${pad(parsedTime.minute)}:${pad(parsedTime.second)}`;
    startUtc = zonedWallClockToUtc({ date: localDate, time: localTime, timeZone });
  } else if (input.scheduledStart) {
    const parsed = new Date(input.scheduledStart);
    if (!Number.isFinite(parsed.getTime())) throw timeError("Invalid session start time.");
    startUtc = parsed;
    const formatted = formatInTimeZone(parsed, timeZone);
    localDate = formatted.date;
    localTime = formatted.time;
  } else {
    throw timeError("A session date and start time are required.");
  }

  const endUtc = new Date(startUtc.getTime() + durationMinutes * 60_000);
  const localEnd = addMinutesToWallClock(localTime, durationMinutes);
  if (!localEnd) throw timeError("Invalid session start time.");
  const endDate = localEnd.dayOffset
    ? shiftDate(localDate, localEnd.dayOffset)
    : localDate;

  return {
    startUtc,
    endUtc,
    sessionDate: localDate,
    startTime: localTime,
    endTime: localEnd.time,
    endDate,
    durationMinutes,
    timeZone,
  };
}

// Shifts a "YYYY-MM-DD" string by whole days (used when a session crosses midnight).
function shiftDate(date, days) {
  const parts = parseDateParts(date);
  if (!parts) return date;
  const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
}

// The instant a session is scheduled to end.
function sessionEndAt(session) {
  if (session?.session_end_at) {
    const parsed = new Date(session.session_end_at);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  const start = new Date(session?.scheduled_start).getTime();
  if (!Number.isFinite(start)) return null;
  return new Date(start + Number(session?.hours || 0) * 3600_000);
}

// How long before the scheduled start a participant may open the join link.
function getJoinEarlyMinutes() {
  const value = Number(process.env.SESSION_JOIN_EARLY_MINUTES);
  return Number.isFinite(value) && value >= 0 ? value : 15;
}

// Once Zoom setup is complete, both participants may open the link at any time.
// Zoom itself controls whether the host has started the room.
function canJoinSession(session, now = Date.now()) {
  const start = new Date(session?.scheduled_start).getTime();
  const end = sessionEndAt(session)?.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  if (!session?.meeting_link) return false;
  if (["completed", "cancelled", "declined"].includes(session?.status)) return false;
  return ["confirmed", "in_progress"].includes(session?.status);
}

function timeError(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

module.exports = {
  DEFAULT_TIME_ZONE,
  MIN_SESSION_MINUTES,
  MAX_SESSION_MINUTES,
  isValidTimeZone,
  getAppTimeZone,
  getTimeZoneOffsetMs,
  zonedWallClockToUtc,
  parseDateParts,
  parseTimeParts,
  parseDateTimeString,
  formatInTimeZone,
  addMinutesToWallClock,
  resolveSessionWindow,
  sessionEndAt,
  getJoinEarlyMinutes,
  canJoinSession,
};
