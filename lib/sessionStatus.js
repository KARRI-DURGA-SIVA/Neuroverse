// lib/sessionStatus.js
// Canonical state model for mentor bookings and their Zoom meetings.
//
// Booking status lives in `sessions.status`. The stored values are the ones the
// shipped app already uses, so no existing row or query has to change and the
// existing wallet/payment lifecycle keeps working untouched.
//
// Meeting status lives in `sessions.meeting_status` and is deliberately a
// *separate* state machine: a booking can be CONFIRMED while its Zoom meeting
// is still CREATING, FAILED or ENDED. Keeping them apart is what lets the UI
// tell a learner "your booking is confirmed, the link is still being generated"
// without lying about the booking itself.

const BOOKING_STATUS = {
  PENDING: "pending",
  ACCEPTED: "accepted",
  MEETING_PENDING: "meeting_pending",
  CONFIRMED: "confirmed",
  IN_PROGRESS: "in_progress",
  COMPLETED: "completed",
  REJECTED: "declined",
  CANCELLED: "cancelled",
};

const MEETING_STATUS = {
  NOT_CREATED: "not_created",
  CREATING: "creating",
  SCHEDULED: "scheduled",
  STARTED: "started",
  ENDING: "ending",
  ENDED: "ended",
  FAILED: "failed",
};

// Public, product-facing names. These are what the API returns as
// `booking_status` and what the dashboards render.
const CANONICAL_BOOKING_STATUS = {
  [BOOKING_STATUS.PENDING]: "PENDING",
  [BOOKING_STATUS.ACCEPTED]: "ACCEPTED",
  [BOOKING_STATUS.MEETING_PENDING]: "CONFIRMING",
  [BOOKING_STATUS.CONFIRMED]: "CONFIRMED",
  [BOOKING_STATUS.IN_PROGRESS]: "IN_PROGRESS",
  [BOOKING_STATUS.COMPLETED]: "COMPLETED",
  [BOOKING_STATUS.REJECTED]: "REJECTED",
  [BOOKING_STATUS.CANCELLED]: "CANCELLED",
};

const CANONICAL_MEETING_STATUS = {
  [MEETING_STATUS.NOT_CREATED]: "NOT_CREATED",
  [MEETING_STATUS.CREATING]: "CREATING",
  [MEETING_STATUS.SCHEDULED]: "SCHEDULED",
  [MEETING_STATUS.STARTED]: "STARTED",
  [MEETING_STATUS.ENDING]: "ENDING",
  [MEETING_STATUS.ENDED]: "ENDED",
  [MEETING_STATUS.FAILED]: "FAILED",
};

// Allowed booking transitions. Anything absent here is rejected by
// assertBookingTransition — this is what stops a stale frontend request from
// "accepting" a booking that the mentor already rejected.
const BOOKING_TRANSITIONS = {
  [BOOKING_STATUS.PENDING]: [BOOKING_STATUS.ACCEPTED, BOOKING_STATUS.REJECTED, BOOKING_STATUS.CANCELLED],
  [BOOKING_STATUS.ACCEPTED]: [BOOKING_STATUS.MEETING_PENDING, BOOKING_STATUS.CONFIRMED, BOOKING_STATUS.CANCELLED],
  [BOOKING_STATUS.MEETING_PENDING]: [BOOKING_STATUS.CONFIRMED, BOOKING_STATUS.ACCEPTED, BOOKING_STATUS.CANCELLED],
  [BOOKING_STATUS.CONFIRMED]: [BOOKING_STATUS.IN_PROGRESS, BOOKING_STATUS.COMPLETED, BOOKING_STATUS.CANCELLED],
  [BOOKING_STATUS.IN_PROGRESS]: [BOOKING_STATUS.COMPLETED],
  [BOOKING_STATUS.COMPLETED]: [],
  [BOOKING_STATUS.REJECTED]: [],
  [BOOKING_STATUS.CANCELLED]: [],
};

// Allowed meeting transitions.
const MEETING_TRANSITIONS = {
  [MEETING_STATUS.NOT_CREATED]: [MEETING_STATUS.CREATING, MEETING_STATUS.FAILED],
  [MEETING_STATUS.CREATING]: [MEETING_STATUS.SCHEDULED, MEETING_STATUS.FAILED, MEETING_STATUS.NOT_CREATED],
  [MEETING_STATUS.SCHEDULED]: [MEETING_STATUS.STARTED, MEETING_STATUS.ENDING, MEETING_STATUS.ENDED, MEETING_STATUS.FAILED],
  [MEETING_STATUS.STARTED]: [MEETING_STATUS.ENDING, MEETING_STATUS.ENDED],
  [MEETING_STATUS.ENDING]: [MEETING_STATUS.ENDED, MEETING_STATUS.FAILED],
  [MEETING_STATUS.ENDED]: [],
  [MEETING_STATUS.FAILED]: [MEETING_STATUS.CREATING, MEETING_STATUS.NOT_CREATED, MEETING_STATUS.ENDED],
};

const BOOKING_STATUS_LABELS = {
  [BOOKING_STATUS.PENDING]: "Request pending",
  [BOOKING_STATUS.ACCEPTED]: "Accepted · awaiting learner confirmation",
  [BOOKING_STATUS.MEETING_PENDING]: "Zoom setup processing",
  [BOOKING_STATUS.CONFIRMED]: "Confirmed",
  [BOOKING_STATUS.IN_PROGRESS]: "In progress",
  [BOOKING_STATUS.COMPLETED]: "Completed",
  [BOOKING_STATUS.REJECTED]: "Rejected",
  [BOOKING_STATUS.CANCELLED]: "Cancelled",
};

const MEETING_STATUS_LABELS = {
  [MEETING_STATUS.NOT_CREATED]: "Meeting not created yet",
  [MEETING_STATUS.CREATING]: "Meeting link is being generated",
  [MEETING_STATUS.SCHEDULED]: "Meeting link is ready",
  [MEETING_STATUS.STARTED]: "Session has started",
  [MEETING_STATUS.ENDING]: "Session is ending",
  [MEETING_STATUS.ENDED]: "Session has ended",
  [MEETING_STATUS.FAILED]: "Meeting creation failed",
};

const BOOKING_STATUS_BADGE = {
  [BOOKING_STATUS.PENDING]: "bg-amber-50 text-amber-700",
  [BOOKING_STATUS.ACCEPTED]: "bg-accent-50 text-accent-700",
  [BOOKING_STATUS.MEETING_PENDING]: "bg-accent-50 text-accent-700",
  [BOOKING_STATUS.CONFIRMED]: "bg-green-50 text-green-700",
  [BOOKING_STATUS.IN_PROGRESS]: "bg-green-50 text-green-700",
  [BOOKING_STATUS.COMPLETED]: "bg-ink-100 text-ink-700",
  [BOOKING_STATUS.REJECTED]: "bg-red-50 text-red-700",
  [BOOKING_STATUS.CANCELLED]: "bg-ink-100 text-ink-700",
};

const MEETING_STATUS_BADGE = {
  [MEETING_STATUS.NOT_CREATED]: "bg-ink-100 text-ink-700",
  [MEETING_STATUS.CREATING]: "bg-amber-50 text-amber-700",
  [MEETING_STATUS.SCHEDULED]: "bg-green-50 text-green-700",
  [MEETING_STATUS.STARTED]: "bg-green-50 text-green-700",
  [MEETING_STATUS.ENDING]: "bg-amber-50 text-amber-700",
  [MEETING_STATUS.ENDED]: "bg-ink-100 text-ink-700",
  [MEETING_STATUS.FAILED]: "bg-red-50 text-red-700",
};

const ACTIVE_BOOKING_STATUSES = [
  BOOKING_STATUS.PENDING,
  BOOKING_STATUS.ACCEPTED,
  BOOKING_STATUS.MEETING_PENDING,
  BOOKING_STATUS.CONFIRMED,
  BOOKING_STATUS.IN_PROGRESS,
];

function canonicalBookingStatus(status) {
  return CANONICAL_BOOKING_STATUS[status] || "PENDING";
}

function canonicalMeetingStatus(status) {
  return CANONICAL_MEETING_STATUS[status] || "NOT_CREATED";
}

function bookingStatusLabel(status) {
  return BOOKING_STATUS_LABELS[status] || String(status || "unknown");
}

function meetingStatusLabel(status) {
  return MEETING_STATUS_LABELS[status] || String(status || "unknown");
}

function bookingStatusBadge(status) {
  return BOOKING_STATUS_BADGE[status] || "bg-ink-100 text-ink-700";
}

function meetingStatusBadge(status) {
  return MEETING_STATUS_BADGE[status] || "bg-ink-100 text-ink-700";
}

function isActiveBookingStatus(status) {
  return ACTIVE_BOOKING_STATUSES.includes(status);
}

function canTransitionBooking(from, to) {
  if (from === to) return true;
  const allowed = BOOKING_TRANSITIONS[from];
  return Array.isArray(allowed) && allowed.includes(to);
}

function canTransitionMeeting(from, to) {
  if (from === to) return true;
  const allowed = MEETING_TRANSITIONS[from];
  return Array.isArray(allowed) && allowed.includes(to);
}

function statusError(message, statusCode = 409) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

// Throws unless `to` is a legal successor of `from`.
function assertBookingTransition(from, to, options = {}) {
  if (canTransitionBooking(from, to)) return;
  const message = options.message
    || `This session cannot move from ${canonicalBookingStatus(from)} to ${canonicalBookingStatus(to)}.`;
  throw statusError(message, options.statusCode || 409);
}

// Throws unless `to` is a legal successor of `from`.
function assertMeetingTransition(from, to, options = {}) {
  if (canTransitionMeeting(from, to)) return;
  const message = options.message
    || `The meeting cannot move from ${canonicalMeetingStatus(from)} to ${canonicalMeetingStatus(to)}.`;
  throw statusError(message, options.statusCode || 409);
}

// A short, human sentence describing the current booking + meeting state.
// Used by the dashboards so both participants always see the same wording.
function describeSessionState(session, now = Date.now()) {
  const booking = canonicalBookingStatus(session?.status);
  const meeting = canonicalMeetingStatus(session?.meeting_status);
  const start = new Date(session?.scheduled_start).getTime();
  const end = session?.session_end_at
    ? new Date(session.session_end_at).getTime()
    : start + Number(session?.hours || 0) * 3600_000;
  const hasJoinUrl = Boolean(session?.meeting_link);

  if (booking === "PENDING") {
    return { tone: "pending", title: "Request pending", detail: "The mentor has not responded yet. No credits have been charged." };
  }
  if (booking === "REJECTED") {
    return { tone: "rejected", title: "Request rejected", detail: session.rejection_reason || "The mentor declined this request. No meeting was created." };
  }
  if (booking === "CANCELLED") {
    return { tone: "cancelled", title: "Session cancelled", detail: "This session was cancelled. No credits were charged." };
  }
  if (booking === "ACCEPTED") {
    return { tone: "pending", title: "Accepted by the mentor", detail: "Waiting for the learner to confirm the schedule and reserve wallet credits." };
  }
  if (booking === "CONFIRMING") {
    return { tone: "pending", title: "Booking confirmed", detail: "Credits are reserved but not deducted. The meeting link is being generated." };
  }
  if (meeting === "FAILED") {
    return { tone: "failed", title: "Booking confirmed — meeting needs attention", detail: session.meeting_error || "The Zoom meeting could not be created. A mentor can retry without creating a duplicate meeting." };
  }
  if (meeting === "CREATING") {
    return { tone: "pending", title: "Booking confirmed — link is being generated", detail: "The Zoom meeting is still being created. This page will update once it is ready." };
  }
  if (meeting === "ENDED" || booking === "COMPLETED") {
    return { tone: "ended", title: "Session ended", detail: "This session has ended." };
  }
  if (meeting === "STARTED" || (now >= start && now < end)) {
    return { tone: "started", title: "Session in progress", detail: "The session is running. Join the Zoom meeting below." };
  }
  if (booking === "CONFIRMED" || booking === "IN_PROGRESS") {
    if (hasJoinUrl) {
      return { tone: "ready", title: "Meeting link ready", detail: "The Zoom meeting is scheduled and will open at the session start time." };
    }
    return { tone: "pending", title: "Booking confirmed", detail: "The Zoom meeting link is not available yet." };
  }
  return { tone: "pending", title: bookingStatusLabel(session?.status), detail: "" };
}

module.exports = {
  BOOKING_STATUS,
  MEETING_STATUS,
  CANONICAL_BOOKING_STATUS,
  CANONICAL_MEETING_STATUS,
  BOOKING_TRANSITIONS,
  MEETING_TRANSITIONS,
  ACTIVE_BOOKING_STATUSES,
  canonicalBookingStatus,
  canonicalMeetingStatus,
  bookingStatusLabel,
  meetingStatusLabel,
  bookingStatusBadge,
  meetingStatusBadge,
  isActiveBookingStatus,
  canTransitionBooking,
  canTransitionMeeting,
  assertBookingTransition,
  assertMeetingTransition,
  statusError,
  describeSessionState,
};
