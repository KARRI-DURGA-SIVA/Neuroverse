import { useEffect, useState } from "react";
import Link from "next/link";
import Layout from "../components/Layout";
import { apiFetch } from "../lib/api-client";
import CourseEnrollments from "../components/CourseEnrollments";

export default function MyLearning() {
  const [sessions, setSessions] = useState([]);
  const [courses, setCourses] = useState([]);
  const [courseError, setCourseError] = useState("");
  const [userId, setUserId] = useState(null);
  const [workingId, setWorkingId] = useState(null);
  const [message, setMessage] = useState("");
  const [policyOpen, setPolicyOpen] = useState(false);
  const [confirmationTimes, setConfirmationTimes] = useState({});
  const [clockNow, setClockNow] = useState(Date.now());

  useEffect(() => {
    apiFetch("/api/auth/me").then((d) => setUserId(d.user.id));
    apiFetch("/api/sessions").then((d) => setSessions(d.sessions));
    apiFetch("/api/courses")
      .then((d) => setCourses(d.courses || []))
      .catch((err) => { setCourses([]); setCourseError(err.message || "Could not load available courses."); });
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setClockNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const learnerSessions = sessions.filter((s) => s.learner_id === userId && !s.enrollment_id);
  const upcomingSession = learnerSessions
    .filter((session) => ["confirmed", "in_progress"].includes(session.status) && sessionEndTime(session) > clockNow)
    .sort((left, right) => new Date(left.scheduled_start) - new Date(right.scheduled_start))[0];
  const displayedCourses = courses.slice(0, 3);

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

  async function confirmSession(session) {
    setWorkingId(session.id);
    setMessage("");
    try {
      const localTime = confirmationTimes[session.id] || toLocalDateTime(session.scheduled_start);
      const result = await apiFetch(`/api/sessions/${session.id}/confirm`, {
        method: "POST",
        body: JSON.stringify({ scheduledStart: new Date(localTime).toISOString() }),
      });
      setSessions((current) => current.map((item) => item.id === session.id ? { ...item, ...(result.session || {}), status: result.session?.status || "meeting_pending" } : item));
      setMessage(result.processing ? "The credit reservation is being reconciled with Zoom. Do not confirm again." : "Schedule confirmed. Credits are reserved and will only transfer after the Zoom session completes.");
    } catch (err) {
      setMessage(err.message || "Could not confirm this session.");
    } finally {
      setWorkingId(null);
    }
  }

  return (
    <Layout>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold text-ink-900">My Learning</h1>
          <p className="text-ink-500 text-sm mt-1">Explore courses and track the sessions you've booked as a learner.</p>
        </div>

        <CourseEnrollments />

        {upcomingSession && (
          <section className="rounded-[24px] bg-slate-950 p-5 text-white shadow-lg sm:p-6" aria-labelledby="next-class-heading">
            <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-center">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-violet-300">Next live class</p>
                <h2 id="next-class-heading" className="mt-2 text-xl font-semibold">{upcomingSession.course_title}</h2>
                <p className="mt-1 text-sm text-slate-300">with {upcomingSession.mentor_name} · {new Date(upcomingSession.scheduled_start).toLocaleString()}</p>
                <p className="mt-3 font-mono text-lg font-semibold text-white" aria-live="polite">{sessionCountdown(upcomingSession, clockNow)}</p>
                <p className="mt-1 text-xs text-slate-400">The countdown uses the agreed wall-clock schedule and continues during network interruptions.</p>
              </div>
              <Link href={`/session/${upcomingSession.id}`} className="btn-primary shrink-0 text-center text-sm">Open class portal</Link>
            </div>
          </section>
        )}

        <section className="rounded-[24px] border border-slate-200 bg-gradient-to-br from-[#f9f7ff] via-white to-[#eef5ff] p-5 shadow-[0_12px_28px_rgba(15,23,42,0.04)] sm:p-6">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-violet-600">Courses</p>
              <h2 className="mt-2 text-xl font-semibold text-slate-900">Courses available to learn</h2>
            </div>
            <Link href="/courses" className="inline-flex items-center gap-2 text-sm font-semibold text-violet-700">Browse all <span aria-hidden>↗</span></Link>
          </div>

          <div className="mt-5 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {displayedCourses.map((course) => (
              <article key={course.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="flex items-center justify-between gap-3">
                  <span className="rounded-full bg-violet-50 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-violet-700">{course.skill_name || "Skill"}</span>
                </div>
                <h3 className="mt-4 text-lg font-semibold leading-snug text-slate-900">{course.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">{course.description}</p>

                <div className="mt-4 flex items-center gap-3 border-t border-slate-200 pt-4">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-gradient-to-br from-violet-500 to-indigo-500 text-[10px] font-semibold text-white">
                    {(course.mentor_name || "M").split(" ").map((part) => part[0]).join("").slice(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-800">{course.mentor_name}</p>
                    <p className="text-xs text-slate-500">{Number(course.avg_rating || 4.8).toFixed(1)} ★ rating</p>
                  </div>
                </div>

                <div className="mt-4 flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{course.total_hours} hours · {Number(course.price_per_hour || course.base_rate_credits || 35).toFixed(0)} credits/hour</p>
                    <p className="mt-1 text-xs text-slate-500">Total: {Number(course.total_cost_credits || 0).toFixed(2)} credits incl. fee</p>
                  </div>
                  <Link href={`/courses/${course.id}`} className="rounded-md bg-slate-900 px-3 py-2 text-xs font-semibold text-white">View</Link>
                </div>
              </article>
            ))}
            {courseError && <p role="alert" className="col-span-full py-3 text-sm text-red-700">{courseError}</p>}
            {!courseError && displayedCourses.length === 0 && <p className="col-span-full py-6 text-center text-sm text-slate-500">No active courses are available yet.</p>}
          </div>
        </section>

        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-xl font-semibold text-slate-900">Your sessions</h2>
          </div>
          {message && <p role="status" className="text-sm text-accent-700">{message}</p>}
          {learnerSessions.map((s) => (
            <div key={s.id} className="card flex flex-col justify-between gap-4 p-5 sm:flex-row sm:items-center">
              <div>
                <p className="font-medium text-ink-900">{s.course_title} <span className="badge bg-ink-100 text-ink-700 ml-2">{s.status === "pending" ? "Awaiting mentor" : s.status === "accepted" ? "Accepted · confirm schedule" : s.status === "meeting_pending" ? "Zoom setup processing" : s.status === "declined" ? "Declined" : s.status}</span></p>
                <p className="text-sm text-ink-500">with {s.mentor_name} · {s.skill_name} · {new Date(s.scheduled_start).toLocaleString()}</p>
                <p className="text-xs text-ink-500 mt-1">{s.hours}h · {s.status === "pending" ? "No credits reserved until mentor acceptance and your confirmation" : s.status === "accepted" ? `${s.total_charged_to_learner} credits will be reserved after confirmation` : s.status === "meeting_pending" ? "Credits reserved; Zoom setup is being reconciled" : s.status === "declined" ? "No credits were deducted" : s.payment_status === "released" ? "Reservation released; no credits deducted" : s.payment_status === "reserved" ? `${s.total_charged_to_learner} credits reserved until successful completion` : `${s.total_charged_to_learner} credits paid after completion`}</p>
              </div>
              <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap">
                {s.status === "confirmed" || s.status === "in_progress" ? <Link href={`/session/${s.id}`} className="btn-secondary text-sm">Open session</Link> : <span className="text-xs text-ink-500">{s.status === "pending" ? "Request sent to mentor" : s.status === "accepted" ? "Accepted · confirm to create meeting" : s.status === "meeting_pending" ? "Zoom meeting being created" : s.status === "declined" ? "Request rejected" : s.status === "cancelled" ? "Withdrawn/cancelled" : "Request closed"}</span>}
                {s.status === "pending" && <button disabled={workingId === s.id} onClick={() => cancelSession(s)} className="btn-secondary text-sm">{workingId === s.id ? "Withdrawing..." : "Withdraw request"}</button>}
                {s.status === "accepted" && (
                  <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                    <input aria-label={`Confirm schedule for ${s.course_title}`} type="datetime-local" min={new Date().toISOString().slice(0, 16)} value={confirmationTimes[s.id] || toLocalDateTime(s.scheduled_start)} onChange={(event) => setConfirmationTimes((current) => ({ ...current, [s.id]: event.target.value }))} className="input-field text-xs" />
                    <button disabled={workingId === s.id} onClick={() => confirmSession(s)} className="btn-primary text-sm">{workingId === s.id ? "Confirming..." : `Confirm · ${s.total_charged_to_learner} credits · Create Zoom link`}</button>
                    <Link href="/wallet" className="btn-secondary text-sm">Add credits</Link>
                    <button disabled={workingId === s.id} onClick={() => cancelSession(s)} className="btn-secondary text-sm">Withdraw request</button>
                  </div>
                )}
                {s.status === "meeting_pending" && <Link href={`/session/${s.id}`} className="btn-secondary text-sm">View status</Link>}
                {s.status === "confirmed" && <button onClick={() => setPolicyOpen(true)} className="text-xs font-medium text-ink-500 underline underline-offset-2">Cancellation policy</button>}
              </div>
            </div>
          ))}
          {learnerSessions.length === 0 && !sessions.some((session) => session.learner_id === userId && session.enrollment_id) && (
            <div className="card p-6 text-center text-sm text-ink-500">
              No sessions yet. <Link href="/explore" className="text-accent-600 font-medium">Explore skills</Link> to book your first one.
            </div>
          )}
        </div>
        {policyOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4" onMouseDown={(event) => { if (event.target === event.currentTarget) setPolicyOpen(false); }}>
            <section role="dialog" aria-modal="true" aria-labelledby="cancel-policy-title" className="w-full max-w-sm bg-white p-6 shadow-xl">
              <h2 id="cancel-policy-title" className="text-lg font-semibold text-ink-900">Session confirmed</h2>
              <p className="mt-2 text-sm leading-relaxed text-ink-500">Pending or accepted requests can be withdrawn. After confirmation, credits are reserved but remain in your wallet until the Zoom session successfully completes.</p>
              <button onClick={() => setPolicyOpen(false)} className="btn-primary mt-5 text-sm">Got it</button>
            </section>
          </div>
        )}
      </div>
    </Layout>
  );
}

function canCancelSession(session) {
  return session.status === "pending";
}

function toLocalDateTime(value) {
  const date = new Date(value);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

function sessionEndTime(session) {
  const explicitEnd = new Date(session.session_end_at).getTime();
  if (Number.isFinite(explicitEnd)) return explicitEnd;
  return new Date(session.scheduled_start).getTime() + Number(session.hours) * 60 * 60 * 1000;
}

function sessionCountdown(session, now) {
  const start = new Date(session.scheduled_start).getTime();
  const end = sessionEndTime(session);
  const target = now < start ? start : end;
  const totalSeconds = Math.max(0, Math.floor((target - now) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const value = `${hours}h ${String(minutes).padStart(2, "0")}m ${String(seconds).padStart(2, "0")}s`;
  return now < start ? `Starts in ${value}` : `Time remaining ${value}`;
}
