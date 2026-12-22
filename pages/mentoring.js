import { useEffect, useState } from "react";
import Link from "next/link";
import Layout from "../components/Layout";
import { apiFetch } from "../lib/api-client";
import CourseEnrollments from "../components/CourseEnrollments";

const STATUS_STYLES = {
  pending: "bg-amber-50 text-amber-700",
  accepted: "bg-accent-50 text-accent-700",
  meeting_pending: "bg-accent-50 text-accent-700",
  confirmed: "bg-green-50 text-green-700",
  in_progress: "bg-green-50 text-green-700",
  completed: "bg-ink-100 text-ink-700",
  declined: "bg-red-50 text-red-700",
  cancelled: "bg-ink-100 text-ink-700",
};

const STATUS_LABELS = {
  pending: "Request pending",
  accepted: "Accepted · awaiting learner confirmation",
  meeting_pending: "Zoom setup processing",
  confirmed: "Confirmed",
  in_progress: "In progress",
  completed: "Completed",
  declined: "Rejected",
  cancelled: "Cancelled",
};

export default function Mentoring() {
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [workingId, setWorkingId] = useState(null);
  const [message, setMessage] = useState("");
  const [policyOpen, setPolicyOpen] = useState(false);
  const [rejecting, setRejecting] = useState(null);
  const [rejectReason, setRejectReason] = useState("");

  useEffect(() => {
    let active = true;
    apiFetch("/api/sessions?role=mentor")
      .then((data) => { if (active) setSessions(data.sessions || []); })
      .catch((err) => { if (active) setError(err.message || "Could not load mentor session requests."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const mentorSessions = sessions.filter((session) => !session.enrollment_id);
  const pendingRequests = mentorSessions.filter((session) => session.status === "pending");
  const otherSessions = mentorSessions.filter((session) => session.status !== "pending");

  async function refreshSessions() {
    setError("");
    setLoading(true);
    try {
      const data = await apiFetch("/api/sessions?role=mentor");
      setSessions(data.sessions || []);
    } catch (err) {
      setError(err.message || "Could not refresh mentor session requests.");
    } finally {
      setLoading(false);
    }
  }

  async function respondToRequest(session, status, reason = "") {
    setWorkingId(session.id);
    setMessage("");
    try {
      const result = await apiFetch(`/api/sessions/${session.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status, reason }),
      });
      setSessions((current) => current.map((item) => item.id === session.id ? { ...item, ...result.session } : item));
      setMessage(status === "accepted" ? "Session request accepted." : "Request rejected. The learner has been notified.");
      setRejecting(null);
      setRejectReason("");
    } catch (err) {
      setMessage(err.message || "Could not update this request.");
    } finally {
      setWorkingId(null);
    }
  }

  async function cancelSession(session) {
    if (!window.confirm("Withdraw this unpaid session request?")) return;
    setWorkingId(session.id);
    setMessage("");
    try {
      await apiFetch(`/api/sessions/${session.id}`, { method: "PATCH", body: JSON.stringify({ status: "cancelled" }) });
      setSessions((current) => current.map((item) => item.id === session.id ? { ...item, status: "cancelled" } : item));
      setMessage("Session request withdrawn.");
    } catch (err) {
      setMessage(err.message || "Could not cancel this session.");
    } finally {
      setWorkingId(null);
    }
  }

  return (
    <Layout>
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
          <h1 className="text-2xl font-semibold text-ink-900">Mentoring</h1>
          <p className="text-ink-500 text-sm mt-1">Review requests and manage sessions where you're the mentor.</p>
          </div>
          <button type="button" onClick={refreshSessions} disabled={loading} className="btn-secondary text-sm">
            {loading ? "Refreshing..." : "Refresh requests"}
          </button>
        </div>

        <CourseEnrollments />

        <div className="space-y-3">
          {message && <p role="status" className="text-sm text-accent-700">{message}</p>}
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          {loading && <p role="status" className="text-sm text-ink-500">Loading mentor session requests...</p>}
          {!loading && !error && <h2 className="text-lg font-semibold text-ink-900">Session Requests</h2>}
          {pendingRequests.map((s) => (
            <div key={s.id} className="card flex flex-col justify-between gap-4 p-5 sm:flex-row sm:items-center">
              <div>
                <p className="font-medium text-ink-900">{s.course_title} <span className={`badge ml-2 ${STATUS_STYLES[s.status] || "bg-ink-100 text-ink-700"}`}>{STATUS_LABELS[s.status] || s.status}</span></p>
                <div className="mt-2 flex items-center gap-2">
                  {s.learner_profile_pic ? <img src={s.learner_profile_pic} alt="" className="h-8 w-8 rounded-full object-cover" /> : <span aria-hidden="true" className="flex h-8 w-8 items-center justify-center rounded-full bg-accent-50 text-xs font-semibold text-accent-700">{(s.learner_name || "L").slice(0, 1).toUpperCase()}</span>}
                  <p className="text-sm text-ink-500">{s.learner_name} · {s.skill_name}</p>
                </div>
                <p className="mt-2 text-sm text-ink-500">Requested: {new Date(s.scheduled_start).toLocaleString()} · {s.duration_minutes || Math.round(Number(s.hours || 1) * 60)} min</p>
                <p className="text-xs text-ink-500">Received {new Date(s.created_at).toLocaleString()}</p>
                {s.learner_bio && <p className="mt-1 max-w-xl text-xs text-ink-500">{s.learner_bio}</p>}
                <p className="text-xs text-ink-500 mt-1">{(s.duration_minutes || Math.round(Number(s.hours || 1) * 60))} min · {s.payment_status === "paid" ? `Earned ${s.credited_to_mentor} credits` : s.payment_status === "reserved" ? `${s.credited_to_mentor} credits reserved until successful completion` : "No credits earned"}</p>
              </div>
              {s.status === "pending" ? (
                <div className="flex shrink-0 flex-wrap gap-2">
                  <button disabled={workingId === s.id} onClick={() => { setRejecting(s); setRejectReason(""); }} className="btn-secondary text-sm">Reject Request</button>
                  <button disabled={workingId === s.id} onClick={() => respondToRequest(s, "accepted")} className="btn-primary text-sm">{workingId === s.id ? "Saving..." : "Accept Request"}</button>
                  <button disabled={workingId === s.id} onClick={() => cancelSession(s)} className="btn-secondary text-sm">Withdraw</button>
                </div>
              ) : s.status === "accepted" ? (
                <div className="flex shrink-0 gap-2">
                  <p className="self-center text-xs text-ink-500">Waiting for learner confirmation</p>
                  <button disabled={workingId === s.id} onClick={() => cancelSession(s)} className="btn-secondary text-sm">Withdraw</button>
                </div>
              ) : ["meeting_pending", "confirmed", "in_progress", "completed"].includes(s.status) ? (
                <div className="flex shrink-0 items-center gap-2">
                  <Link href={`/session/${s.id}`} className="btn-secondary text-sm">Open session</Link>
                  <button onClick={() => setPolicyOpen(true)} className="text-xs font-medium text-ink-500 underline underline-offset-2">Cancellation policy</button>
                </div>
              ) : null}
            </div>
          ))}
          {!loading && !error && pendingRequests.length === 0 && (
            <div className="card p-6 text-center text-sm text-ink-500">
              No pending mentor requests.
            </div>
          )}
          {!loading && !error && otherSessions.length > 0 && (
            <>
              <h2 className="pt-4 text-lg font-semibold text-ink-900">Upcoming and Past Sessions</h2>
              {otherSessions.map((s) => (
                <div key={s.id} className="card flex flex-col justify-between gap-4 p-5 sm:flex-row sm:items-center">
                  <div>
                    <p className="font-medium text-ink-900">{s.course_title} <span className={`badge ml-2 ${STATUS_STYLES[s.status] || "bg-ink-100 text-ink-700"}`}>{STATUS_LABELS[s.status] || s.status}</span></p>
                    <p className="mt-2 text-sm text-ink-500">{s.learner_name} · {s.skill_name} · {new Date(s.scheduled_start).toLocaleString()} · {s.duration_minutes || Math.round(Number(s.hours || 1) * 60)} min</p>
                    <p className="text-xs text-ink-500">requested {new Date(s.created_at).toLocaleString()}</p>
                    {s.rejection_reason && <p className="mt-1 text-xs text-ink-500">Reason: {s.rejection_reason}</p>}
                  </div>
                  {s.status === "accepted" || ["meeting_pending", "confirmed", "in_progress", "completed"].includes(s.status)
                    ? <Link href={`/session/${s.id}`} className="btn-secondary text-sm">Open session</Link>
                    : null}
                </div>
              ))}
            </>
          )}
          {!loading && !error && mentorSessions.length === 0 && (
            <div className="text-center text-sm text-ink-500">
              No mentoring sessions yet. <Link href="/teach" className="text-accent-600 font-medium">Publish a course</Link> to start earning.
            </div>
          )}
        </div>
        {rejecting && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4" onMouseDown={(event) => { if (event.target === event.currentTarget && workingId !== rejecting.id) { setRejecting(null); setRejectReason(""); } }}>
            <section role="dialog" aria-modal="true" aria-labelledby="reject-request-title" className="w-full max-w-sm bg-white p-6 shadow-xl">
              <h2 id="reject-request-title" className="text-lg font-semibold text-ink-900">Reject request</h2>
              <p className="mt-2 text-sm text-ink-500">Rejecting will notify {rejecting.learner_name}. No Zoom meeting will be created and no credits will be charged.</p>
              <label className="label mt-4">Reason (optional)</label>
              <textarea className="input-field h-20" value={rejectReason} onChange={(event) => setRejectReason(event.target.value)} placeholder="e.g. schedule conflict" />
              <div className="mt-5 flex justify-end gap-2">
                <button disabled={workingId === rejecting.id} onClick={() => { setRejecting(null); setRejectReason(""); }} className="btn-secondary text-sm">Cancel</button>
                <button disabled={workingId === rejecting.id} onClick={() => respondToRequest(rejecting, "declined", rejectReason)} className="btn-primary text-sm">{workingId === rejecting.id ? "Rejecting..." : "Reject Request"}</button>
              </div>
            </section>
          </div>
        )}
        {policyOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4" onMouseDown={(event) => { if (event.target === event.currentTarget) setPolicyOpen(false); }}>
            <section role="dialog" aria-modal="true" aria-labelledby="mentor-cancel-policy-title" className="w-full max-w-sm bg-white p-6 shadow-xl">
              <h2 id="mentor-cancel-policy-title" className="text-lg font-semibold text-ink-900">Session confirmed</h2>
              <p className="mt-2 text-sm leading-relaxed text-ink-500">Once confirmed, the session cannot be cancelled. Only pending requests can be withdrawn.</p>
              <button onClick={() => setPolicyOpen(false)} className="btn-primary mt-5 text-sm">Got it</button>
            </section>
          </div>
        )}
      </div>
    </Layout>
  );
}

