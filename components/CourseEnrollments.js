import { useEffect, useState } from "react";
import Link from "next/link";
import { apiFetch } from "../lib/api-client";

export default function CourseEnrollments() {
  const [userId, setUserId] = useState(null);
  const [enrollments, setEnrollments] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [slotsByEnrollment, setSlotsByEnrollment] = useState({});
  const [alternativesByEnrollment, setAlternativesByEnrollment] = useState({});
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [workingId, setWorkingId] = useState("");

  async function load() {
    try {
      const [auth, enrollmentData, sessionData] = await Promise.all([
        apiFetch("/api/auth/me"),
        apiFetch("/api/enrollments"),
        apiFetch("/api/sessions"),
      ]);
      const currentUserId = auth.user.id;
      const currentEnrollments = enrollmentData.enrollments || [];
      setUserId(currentUserId);
      setEnrollments(currentEnrollments);
      setSessions(sessionData.sessions || []);
      const learnerActive = currentEnrollments.filter((item) => String(item.learner_id) === String(currentUserId) && item.status === "active");
      const slotResults = await Promise.all(learnerActive.map(async (enrollment) => {
        const result = await apiFetch(`/api/slots?enrollmentId=${enrollment.id}`);
        return [String(enrollment.id), result.slots || []];
      }));
      setSlotsByEnrollment(Object.fromEntries(slotResults));
      const slotMap = Object.fromEntries(slotResults);
      const noSlots = learnerActive.filter((item) => !(slotMap[String(item.id)] || []).length);
      const alternativeResults = await Promise.all(noSlots.map(async (enrollment) => {
        const result = await apiFetch(`/api/slots?skillId=${enrollment.skill_id}&excludeMentorId=${enrollment.mentor_id}`);
        return [String(enrollment.id), result.alternatives || []];
      }));
      setAlternativesByEnrollment(Object.fromEntries(alternativeResults));
      setError("");
    } catch (requestError) {
      setError(requestError.message || "Could not load course enrollment details.");
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function answerRequest(enrollment, status) {
    setWorkingId(String(enrollment.id));
    setMessage("");
    try {
      await apiFetch(`/api/enrollments/${enrollment.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      setMessage(status === "active" ? "Course request accepted. The learner can now book a one-hour slot." : "Course request declined.");
      await load();
    } catch (requestError) {
      setMessage(requestError.message || "Could not update this course request.");
    } finally {
      setWorkingId("");
    }
  }

  async function requestAlternative(courseId) {
    setWorkingId(String(courseId));
    setMessage("");
    try {
      await apiFetch("/api/enrollments", { method: "POST", body: JSON.stringify({ courseId }) });
      setMessage("Course request sent. No credits are reserved before a session is booked.");
      await load();
    } catch (requestError) {
      setMessage(requestError.message || "Could not request this course.");
    } finally {
      setWorkingId("");
    }
  }

  async function bookSlot(enrollment, slot) {
    setWorkingId(String(slot.id));
    setMessage("");
    try {
      const booking = await apiFetch("/api/sessions/book", {
        method: "POST",
        body: JSON.stringify({
          slotId: slot.id,
          enrollmentId: enrollment.id,
          requestKey: createRequestKey(),
        }),
      });
      setSessions((current) => [...current.filter((item) => String(item.id) !== String(booking.session.id)), booking.session]);
      try {
        await apiFetch(`/api/sessions/${booking.session.id}/confirm`, {
          method: "POST",
          body: JSON.stringify({ scheduledStart: booking.session.scheduled_start }),
        });
        setMessage("One-hour session booked. Credits are reserved and will transfer only after completion.");
      } catch (zoomError) {
        setMessage(zoomError.message || "The slot is reserved. Zoom setup can be retried from your session list.");
      }
      await load();
    } catch (requestError) {
      setMessage(requestError.message || "Could not book this slot.");
    } finally {
      setWorkingId("");
    }
  }

  async function retryZoom(session) {
    setWorkingId(String(session.id));
    setMessage("");
    try {
      const result = await apiFetch(`/api/sessions/${session.id}/confirm`, {
        method: "POST",
        body: JSON.stringify({ scheduledStart: session.scheduled_start }),
      });
      setMessage(result.processing ? "Zoom setup is still processing." : "Zoom session link is ready.");
      await load();
    } catch (requestError) {
      setMessage(requestError.message || "Zoom setup could not be retried.");
    } finally {
      setWorkingId("");
    }
  }

  async function cancelSession(session) {
    if (!window.confirm("Cancel this session? Its reserved credits will be released and the slot will reopen.")) return;
    setWorkingId(String(session.id));
    setMessage("");
    try {
      await apiFetch(`/api/sessions/${session.id}`, { method: "PATCH", body: JSON.stringify({ status: "cancelled" }) });
      setMessage("Session cancelled. Reserved credits were released and the slot is open again.");
      await load();
    } catch (requestError) {
      setMessage(requestError.message || "Could not cancel this session.");
    } finally {
      setWorkingId("");
    }
  }

  const visible = enrollments.filter((item) =>
    String(item.learner_id) === String(userId) || String(item.mentor_id) === String(userId)
  );
  const learner = (item) => String(item.learner_id) === String(userId);

  return (
    <section className="card space-y-4 p-5">
      <div>
        <h2 className="text-lg font-semibold text-ink-900">Course enrollments</h2>
        <p className="mt-1 text-sm text-ink-500">Requests do not reserve credits. Book individual one-hour sessions after acceptance.</p>
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {message && <p role="status" className="text-sm text-accent-700">{message}</p>}
      {visible.map((enrollment) => {
        const learnerView = learner(enrollment);
        const slots = slotsByEnrollment[String(enrollment.id)] || [];
        const alternatives = alternativesByEnrollment[String(enrollment.id)] || [];
        const enrollmentSessions = sessions.filter((session) => String(session.enrollment_id) === String(enrollment.id));
        return (
          <article key={enrollment.id} className="rounded-lg border border-gray-200 p-4">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
              <div>
                <h3 className="font-semibold text-ink-900">{enrollment.course_title}</h3>
                <p className="mt-1 text-sm text-ink-500">{enrollment.skill_name} · {learnerView ? `with ${enrollment.mentor_name}` : `learner: ${enrollment.learner_name}`}</p>
                {["active", "completed"].includes(enrollment.status) && (
                  <p className="mt-2 text-sm font-medium text-accent-700">Progress: {enrollment.completed_hours}/{enrollment.total_hours} hours</p>
                )}
              </div>
              <span className="badge bg-ink-100 text-ink-700 capitalize">{enrollment.status}</span>
            </div>

            {enrollment.status === "pending" && !learnerView && (
              <div className="mt-3 flex gap-2">
                <button type="button" disabled={workingId === String(enrollment.id)} onClick={() => answerRequest(enrollment, "active")} className="btn-primary text-sm">Accept request</button>
                <button type="button" disabled={workingId === String(enrollment.id)} onClick={() => answerRequest(enrollment, "declined")} className="btn-secondary text-sm">Decline</button>
              </div>
            )}
            {enrollment.status === "pending" && learnerView && <p className="mt-3 text-sm text-ink-500">Waiting for the mentor to accept. No credits are reserved.</p>}

            {enrollment.status === "active" && learnerView && (
              <div className="mt-4 space-y-3">
                <h4 className="text-sm font-semibold text-ink-800">Open one-hour slots (IST)</h4>
                {slots.length ? (
                  <ul className="space-y-2">
                    {slots.map((slot) => (
                      <li key={slot.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-gray-50 px-3 py-2">
                        <span className="text-sm text-ink-700">{formatSlot(slot)}</span>
                        <button type="button" disabled={Boolean(workingId)} onClick={() => bookSlot(enrollment, slot)} className="btn-primary text-sm">
                          {workingId === String(slot.id) ? "Booking..." : "Book · 1 hour"}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <>
                    <p className="text-sm text-ink-500">No suitable open slots from this mentor right now.</p>
                    {alternatives.length > 0 && (
                      <div className="space-y-2">
                        <p className="text-sm font-semibold text-ink-700">Other mentors teaching {enrollment.skill_name} with open slots</p>
                        {alternatives.map((alternative) => (
                          <div key={`${alternative.course_id}-${alternative.slot_id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-gray-200 p-3">
                            <span className="text-sm text-ink-700">{alternative.mentor_name} · {alternative.title} · {formatSlot(alternative)}</span>
                            <button type="button" disabled={Boolean(workingId)} onClick={() => requestAlternative(alternative.course_id)} className="btn-secondary text-sm">
                              {workingId === String(alternative.course_id) ? "Sending..." : "Request this mentor"}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {enrollmentSessions.map((session) => (
              <div key={session.id} className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 pt-3">
                <span className="text-sm text-ink-600">
                  {formatInstant(session.scheduled_start)} · {session.status} · {Number(session.total_charged_to_learner).toFixed(2)} credits {session.payment_status === "reserved" ? "reserved" : session.payment_status === "paid" ? "paid" : "not charged"}
                </span>
                <div className="flex gap-2">
                  {session.status === "meeting_pending" && (
                    <button type="button" disabled={Boolean(workingId)} onClick={() => retryZoom(session)} className="btn-secondary text-sm">Retry Zoom setup</button>
                  )}
                  {["confirmed", "in_progress"].includes(session.status) && <Link href={`/session/${session.id}`} className="btn-secondary text-sm">Open session</Link>}
                  {learnerView && ["meeting_pending", "confirmed"].includes(session.status) && !session.meeting_started_at && new Date(session.scheduled_start) > new Date() && (
                    <button type="button" disabled={Boolean(workingId)} onClick={() => cancelSession(session)} className="btn-secondary text-sm">Cancel · refund hold</button>
                  )}
                </div>
              </div>
            ))}
          </article>
        );
      })}
      {!error && userId && visible.length === 0 && <p className="text-sm text-ink-500">No course requests or active mentor links yet.</p>}
    </section>
  );
}

function createRequestKey() {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function formatSlot(slot) {
  const date = new Date(`${String(slot.slot_date).slice(0, 10)}T00:00:00Z`);
  const label = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kolkata", dateStyle: "medium" }).format(date);
  return `${label}, ${formatTime(slot.start_time)}–${formatTime(slot.end_time)} IST`;
}

function formatTime(value) {
  const [hour, minute] = String(value).slice(0, 5).split(":").map(Number);
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" })
    .format(new Date(Date.UTC(2020, 0, 1, hour, minute)));
}

function formatInstant(value) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value)) + " IST";
}
