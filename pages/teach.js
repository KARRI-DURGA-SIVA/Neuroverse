import { useEffect, useState } from "react";
import Link from "next/link";
import Layout from "../components/Layout";
import { apiFetch } from "../lib/api-client";
import { formatSlotDate } from "../lib/slotDate";

const START_TIMES = Array.from({ length: 9 }, (_, index) => `${String(index + 9).padStart(2, "0")}:00`);

export default function Teach() {
  const [knownSkills, setKnownSkills] = useState([]);
  const [myCourses, setMyCourses] = useState([]);
  const [slots, setSlots] = useState([]);
  const [form, setForm] = useState({ skillId: "", title: "", description: "", totalHours: "1" });
  const [slotDate, setSlotDate] = useState("");
  const [slotTime, setSlotTime] = useState("09:00");
  const [message, setMessage] = useState("");
  const [workingId, setWorkingId] = useState("");
  const [workingCourseId, setWorkingCourseId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [requestKey, setRequestKey] = useState("");

  async function load() {
    try {
      const [skillsData, coursesData, slotsData] = await Promise.all([
        apiFetch("/api/user/skills"),
        apiFetch("/api/courses?mine=true"),
        apiFetch("/api/slots?mine=true"),
      ]);
      setKnownSkills((skillsData.skills || []).filter((skill) => skill.type === "known" && ["beginner", "intermediate", "expert"].includes(skill.level)));
      setMyCourses(coursesData.courses || []);
      setSlots(slotsData.slots || []);
    } catch (error) {
      setMessage(error.message || "Could not load your teaching data.");
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function publish(event) {
    event.preventDefault();
    const title = form.title.trim();
    const description = form.description.trim();
    if (!form.skillId || title.length < 3 || title.length > 120 || description.length > 2000) {
      setMessage("Choose an assessed skill, enter a 3-120 character title, and keep the description within its limit.");
      return;
    }
    if (!Number.isInteger(Number(form.totalHours)) || Number(form.totalHours) < 1 || Number(form.totalHours) > 1000) {
      setMessage("Course hours must be a whole number between 1 and 1000.");
      return;
    }
    if (submitting) return;
    const publishKey = requestKey || createPublishKey();
    setRequestKey(publishKey);
    setSubmitting(true);
    setMessage("");
    try {
      const result = await apiFetch("/api/courses", {
        method: "POST",
        body: JSON.stringify({
          skillId: form.skillId,
          title,
          description,
          totalHours: Number(form.totalHours),
          requestKey: publishKey,
        }),
      });
      setMyCourses((current) => [result.course, ...current.filter((course) => course.id !== result.course.id)]);
      setForm({ skillId: "", title: "", description: "", totalHours: "1" });
      setRequestKey("");
      setMessage("Course published. Add available one-hour slots below.");
    } catch (error) {
      setMessage(error.message || "Course could not be published. Please retry.");
    } finally {
      setSubmitting(false);
    }
  }

  async function addSlot(event) {
    event.preventDefault();
    setMessage("");
    try {
      const result = await apiFetch("/api/slots", {
        method: "POST",
        body: JSON.stringify({ date: slotDate, startTime: slotTime }),
      });
      setSlots((current) => [result.slot, ...current.filter((slot) => slot.id !== result.slot.id)]);
      setMessage("One-hour slot published in India Standard Time.");
    } catch (error) {
      setMessage(error.message || "Could not publish this slot.");
    }
  }

  async function removeSlot(slot) {
    setWorkingId(slot.id);
    setMessage("");
    try {
      await apiFetch(`/api/slots?id=${slot.id}`, { method: "DELETE" });
      setSlots((current) => current.filter((item) => item.id !== slot.id));
      setMessage("Open slot removed.");
    } catch (error) {
      setMessage(error.message || "Could not remove this slot.");
    } finally {
      setWorkingId("");
    }
  }

  async function withdrawCourse(course) {
    if (!window.confirm("Withdraw this published course? Existing enrollments and sessions will remain available.")) return;
    setWorkingCourseId(String(course.id));
    setMessage("");
    try {
      await apiFetch(`/api/courses/${course.id}`, { method: "DELETE" });
      setMyCourses((current) => current.filter((item) => String(item.id) !== String(course.id)));
      setMessage("Course withdrawn.");
    } catch (error) {
      setMessage(error.message || "Could not withdraw this course.");
    } finally {
      setWorkingCourseId("");
    }
  }

  function updateForm(field, value) {
    setForm((current) => ({ ...current, [field]: value }));
    setRequestKey("");
  }

  return (
    <Layout>
      <div className="mx-auto max-w-3xl space-y-6">
        <div>
          <h1 className="text-2xl font-semibold text-ink-900">Teach a skill</h1>
          <p className="mt-1 text-sm text-ink-500">Publish a course using your latest assessment, then publish the exact one-hour slots when learners can meet.</p>
        </div>

        {knownSkills.length === 0 ? (
          <div className="card p-6 text-sm text-ink-500">
            You need at least 35% on a skill assessment to teach it. Head to <strong>Explore Skills</strong> to take a test.
          </div>
        ) : (
          <form onSubmit={publish} className="card space-y-4 p-6">
            <label className="block">
              <span className="label">Skill</span>
              <select className="input-field" required value={form.skillId} onChange={(event) => updateForm("skillId", event.target.value)}>
                <option value="">Select an eligible assessed skill</option>
                {knownSkills.map((skill) => (
                  <option key={skill.skill_id} value={skill.skill_id}>{skill.skill_name} — {skill.level}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="label">Course title</span>
              <input className="input-field" required minLength={3} maxLength={120} value={form.title} onChange={(event) => updateForm("title", event.target.value)} placeholder="e.g. Python for Beginners" />
            </label>
            <label className="block">
              <span className="label">Description</span>
              <textarea className="input-field h-24" maxLength={2000} value={form.description} onChange={(event) => updateForm("description", event.target.value)} placeholder="What will learners get from this course?" />
            </label>
            <label className="block max-w-xs">
              <span className="label">Total course hours</span>
              <input className="input-field" type="number" min="1" max="1000" step="1" required value={form.totalHours} onChange={(event) => updateForm("totalHours", event.target.value)} />
            </label>
            <button disabled={submitting} className="btn-primary disabled:opacity-60">{submitting ? "Publishing..." : "Publish course"}</button>
          </form>
        )}

        <section className="card space-y-4 p-6">
          <div>
            <h2 className="text-lg font-semibold text-ink-900">Open one-hour slots</h2>
            <p className="mt-1 text-sm text-ink-500">Slots are shown to learners linked to you and can start between 9 AM and 5 PM IST.</p>
          </div>
          <form onSubmit={addSlot} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <label>
              <span className="label">Date</span>
              <input className="input-field" type="date" min={todayDate()} required value={slotDate} onChange={(event) => setSlotDate(event.target.value)} />
            </label>
            <label>
              <span className="label">Start time (IST)</span>
              <select className="input-field" value={slotTime} onChange={(event) => setSlotTime(event.target.value)}>
                {START_TIMES.map((time) => <option key={time} value={time}>{formatTime(time)} IST</option>)}
              </select>
            </label>
            <button type="submit" className="btn-primary">Add slot</button>
          </form>
          {slots.length ? (
            <ul className="divide-y divide-gray-200">
              {slots.map((slot) => (
                <li key={slot.id} className="flex items-center justify-between gap-3 py-3">
                  <span className="text-sm text-ink-700">{formatSlot(slot)} · {slot.status}</span>
                  {slot.status === "open" && (
                    <button type="button" disabled={workingId === slot.id} onClick={() => removeSlot(slot)} className="btn-secondary text-sm">
                      {workingId === slot.id ? "Removing..." : "Remove"}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-ink-500">No future slots published.</p>}
        </section>

        <section className="card space-y-4 p-6">
          <h2 className="text-lg font-semibold text-ink-900">Your published courses</h2>
          {myCourses.length ? myCourses.map((course) => (
            <div key={course.id} className="rounded-lg border border-gray-200 p-4">
              <p className="font-semibold text-ink-900">{course.title}</p>
              <p className="mt-1 text-sm text-ink-500">{course.skill_name} · {course.total_hours} hours · {Number(course.price_per_hour || 0).toFixed(1)} credits/hour · {Number(course.total_cost_credits || 0).toFixed(2)} credits total</p>
              {course.description && <p className="mt-2 text-sm text-ink-600">{course.description}</p>}
              <div className="mt-3 flex items-center justify-between gap-3">
                <Link href={`/courses/${course.id}`} className="inline-flex text-sm font-semibold text-accent-600">View course details</Link>
                <button type="button" disabled={workingCourseId === String(course.id)} onClick={() => withdrawCourse(course)} className="btn-secondary text-sm">
                  {workingCourseId === String(course.id) ? "Withdrawing..." : "Withdraw"}
                </button>
              </div>
            </div>
          )) : <p className="text-sm text-ink-500">You haven't published any courses yet.</p>}
        </section>
        {message && <p role="status" className="text-sm text-accent-700">{message}</p>}
      </div>
    </Layout>
  );
}

function createPublishKey() {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function todayDate() {
  const date = new Date();
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 10);
}

function formatTime(value) {
  const [hour, minute] = String(value).split(":").map(Number);
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" })
    .format(new Date(Date.UTC(2020, 0, 1, hour, minute)));
}

function formatSlot(slot) {
  const date = formatSlotDate(slot.slot_date) || "Date unavailable";
  const start = formatTime(String(slot.start_time).slice(0, 5));
  const end = formatTime(String(slot.end_time).slice(0, 5));
  return `${date} · ${start}–${end} IST`;
}
