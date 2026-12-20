import { useEffect, useState } from "react";
import Link from "next/link";
import Layout from "../components/Layout";
import { apiFetch } from "../lib/api-client";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const HOURS = Array.from({ length: 12 }, (_, index) => String(index + 1));
const MINUTES = ["00", "15", "30", "45"];

export default function Teach() {
  const [knownSkills, setKnownSkills] = useState([]);
  const [myCourses, setMyCourses] = useState([]);
  const [form, setForm] = useState({
    skillId: "",
    title: "",
    description: "",
    availabilityDays: [],
    availableFromDate: "",
    availableUntilDate: "",
    fromHour: "6",
    fromMinute: "00",
    fromPeriod: "PM",
    toHour: "9",
    toMinute: "00",
    toPeriod: "PM",
  });
  const [msg, setMsg] = useState("");
  const [workingCourseId, setWorkingCourseId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [requestKey, setRequestKey] = useState("");

  async function load() {
    try {
      const [skillsData, coursesData] = await Promise.all([
        apiFetch("/api/user/skills"),
        apiFetch("/api/courses?mine=true"),
      ]);
      setKnownSkills(skillsData.skills.filter((s) => s.type === "known" && s.level && s.level !== "not_assessed"));
      setMyCourses(coursesData.courses || []);
    } catch (error) {
      setMsg(error.message || "Could not load your teaching data.");
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function publish(e) {
    e.preventDefault();
    setMsg("");
    const title = form.title.trim();
    const description = form.description.trim();
    const availability = formatAvailability(form);
    if (!form.skillId || title.length < 3 || title.length > 120 || description.length > 2000) {
      setMsg("Choose an assessed skill, enter a 3-120 character title, and keep the description within its limit.");
      return;
    }
    if (!form.availabilityDays.length) {
      setMsg("Select at least one available day.");
      return;
    }
    if (!form.availableFromDate || !form.availableUntilDate) {
      setMsg("Select both the availability start and end dates.");
      return;
    }
    if (form.availableUntilDate < form.availableFromDate) {
      setMsg("The availability end date cannot be before the start date.");
      return;
    }
    if (timeToMinutes(form.fromHour, form.fromMinute, form.fromPeriod) >= timeToMinutes(form.toHour, form.toMinute, form.toPeriod)) {
      setMsg("The availability end time must be later than the start time.");
      return;
    }
    if (submitting) return;
    const publishKey = requestKey || createPublishKey();
    setRequestKey(publishKey);
    setSubmitting(true);
    try {
      const res = await apiFetch("/api/courses", {
        method: "POST",
        body: JSON.stringify({ skillId: form.skillId, title, description, availability, requestKey: publishKey }),
      });
      setMyCourses((c) => [res.course, ...c]);
      setMsg("Course published successfully.");
      setForm({
        skillId: "", title: "", description: "", availabilityDays: [],
        availableFromDate: "", availableUntilDate: "",
        fromHour: "6", fromMinute: "00", fromPeriod: "PM",
        toHour: "9", toMinute: "00", toPeriod: "PM",
      });
      setRequestKey("");
    } catch (err) {
      setMsg(err.message || "Course could not be published. Your entries are saved; please retry.");
    } finally {
      setSubmitting(false);
    }
  }

  function updateForm(field, value) {
    setForm((current) => ({ ...current, [field]: value }));
    setRequestKey("");
  }

  function toggleAvailabilityDay(day) {
    setForm((current) => ({
      ...current,
      availabilityDays: current.availabilityDays.includes(day)
        ? current.availabilityDays.filter((item) => item !== day)
        : WEEKDAYS.filter((item) => [...current.availabilityDays, day].includes(item)),
    }));
    setRequestKey("");
  }

  async function withdrawCourse(courseId) {
    if (!window.confirm("Withdraw this published course? Learners will no longer see it in the marketplace.")) return;

    setWorkingCourseId(courseId);
    try {
      await apiFetch(`/api/courses/${courseId}`, { method: "DELETE" });
      setMyCourses((courses) => courses.filter((course) => course.id !== courseId));
      setMsg("Course withdrawn successfully.");
    } catch (err) {
      setMsg(err.message || "Unable to withdraw this course.");
    } finally {
      setWorkingCourseId("");
    }
  }

  return (
    <Layout>
      <div className="max-w-3xl mx-auto space-y-6">
        <div>
          <h1 className="text-2xl font-semibold text-ink-900">Teach a skill</h1>
          <p className="text-ink-500 text-sm mt-1">
            Publish a course for any skill you've completed the assessment for. Your session base rate is calculated automatically from your classified level, the skill's difficulty, and your mentor reputation.
          </p>
        </div>

        {knownSkills.length === 0 ? (
          <div className="card p-6 text-sm text-ink-500">
            You haven't taken any skill assessments yet. Head to <strong>Explore Skills</strong> and take a test to get classified before publishing a course.
          </div>
        ) : (
            <form onSubmit={publish} className="card p-6 space-y-4">
            <div>
              <label className="label">Skill</label>
              <select className="input-field" required value={form.skillId} onChange={(e) => updateForm("skillId", e.target.value)}>
                <option value="">Select an assessed skill</option>
                {knownSkills.map((s) => (
                  <option key={s.skill_id} value={s.skill_id}>{s.skill_name} — {s.level}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Course title</label>
              <input className="input-field" required minLength={3} maxLength={120} value={form.title} onChange={(e) => updateForm("title", e.target.value)} placeholder="e.g. Python for Beginners" />
            </div>
            <div>
              <label className="label">Description</label>
              <textarea className="input-field h-24" maxLength={2000} value={form.description} onChange={(e) => updateForm("description", e.target.value)} placeholder="What will learners get from this course?" />
            </div>
            <fieldset className="space-y-3">
              <legend className="label">Availability</legend>
              <p className="text-xs text-ink-500">Select the days and the time range when learners may request a session.</p>
              <div className="flex flex-wrap gap-2" aria-label="Available days">
                {WEEKDAYS.map((day) => {
                  const selected = form.availabilityDays.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleAvailabilityDay(day)}
                      className={`rounded-md border px-3 py-2 text-sm font-medium transition-colors ${selected ? "border-accent-600 bg-accent-600 text-white" : "border-gray-300 bg-white text-ink-700 hover:border-accent-400"}`}
                    >
                      {day.slice(0, 3)}
                    </button>
                  );
                })}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label>
                  <span className="label">Available from</span>
                  <input
                    type="date"
                    className="input-field"
                    min={todayDate()}
                    required
                    value={form.availableFromDate}
                    onChange={(event) => updateForm("availableFromDate", event.target.value)}
                  />
                </label>
                <label>
                  <span className="label">Available until</span>
                  <input
                    type="date"
                    className="input-field"
                    min={form.availableFromDate || todayDate()}
                    required
                    value={form.availableUntilDate}
                    onChange={(event) => updateForm("availableUntilDate", event.target.value)}
                  />
                </label>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <TimeSelector label="From" prefix="from" form={form} updateForm={updateForm} />
                <TimeSelector label="To" prefix="to" form={form} updateForm={updateForm} />
              </div>
              <p className="rounded-md bg-accent-50 px-3 py-2 text-sm text-accent-700">
                {form.availabilityDays.length ? formatAvailability(form) : "Select one or more days to preview availability."}
              </p>
            </fieldset>
            {msg && <p role="status" className="text-sm text-accent-700">{msg}</p>}
            <button disabled={submitting} className="btn-primary disabled:opacity-60">{submitting ? "Publishing..." : "Publish course"}</button>
          </form>
        )}

        <section className="card p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-ink-900">Your published courses</h2>
            <span className="text-sm text-ink-500">{myCourses.length} active</span>
          </div>

          {myCourses.length === 0 ? (
            <p className="text-sm text-ink-500">You haven't published any courses yet.</p>
          ) : (
            <div className="space-y-3">
              {myCourses.map((course) => (
                <div key={course.id} className="rounded-lg border border-gray-200 p-4">
                  <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                    <div>
                      <p className="text-base font-semibold text-ink-900">{course.title}</p>
                      <p className="text-sm text-ink-500">{course.skill_name || "Skill"}</p>
                      <p className="text-xs text-ink-500">{Number(course.price_per_hour || 0).toFixed(1)} credits/hour</p>
                    </div>
                    <button
                      type="button"
                      disabled={workingCourseId === course.id}
                      onClick={() => withdrawCourse(course.id)}
                      className="btn-secondary text-sm disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {workingCourseId === course.id ? "Withdrawing..." : "Withdraw course"}
                    </button>
                  </div>
                  <CourseAvailability availability={course.availability_text} createdAt={course.created_at} />
                  {course.description && <p className="mt-3 text-sm text-ink-600">{course.description}</p>}
                  <Link href={`/courses/${course.id}`} className="mt-3 inline-flex text-sm font-semibold text-accent-600">View course details</Link>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </Layout>
  );
}

function createPublishKey() {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function TimeSelector({ label, prefix, form, updateForm }) {
  return (
    <div>
      <span className="label">{label} time</span>
      <div className="grid grid-cols-[1fr_1fr_1.2fr] gap-2">
        <label>
          <span className="sr-only">{label} hour</span>
          <select className="input-field" value={form[`${prefix}Hour`]} onChange={(event) => updateForm(`${prefix}Hour`, event.target.value)}>
            {HOURS.map((hour) => <option key={hour} value={hour}>{hour}</option>)}
          </select>
        </label>
        <label>
          <span className="sr-only">{label} minutes</span>
          <select className="input-field" value={form[`${prefix}Minute`]} onChange={(event) => updateForm(`${prefix}Minute`, event.target.value)}>
            {MINUTES.map((minute) => <option key={minute} value={minute}>{minute}</option>)}
          </select>
        </label>
        <label>
          <span className="sr-only">{label} AM or PM</span>
          <select className="input-field" value={form[`${prefix}Period`]} onChange={(event) => updateForm(`${prefix}Period`, event.target.value)}>
            <option value="AM">AM</option>
            <option value="PM">PM</option>
          </select>
        </label>
      </div>
    </div>
  );
}

function formatAvailability(form) {
  const days = form.availabilityDays.join(", ");
  const from = `${form.fromHour}:${form.fromMinute} ${form.fromPeriod}`;
  const to = `${form.toHour}:${form.toMinute} ${form.toPeriod}`;
  const dates = form.availableFromDate && form.availableUntilDate
    ? `${formatDate(form.availableFromDate)}–${formatDate(form.availableUntilDate)}`
    : "Select a date range";
  return days ? `${dates} · ${days} · ${from}–${to}` : "";
}

function timeToMinutes(hour, minute, period) {
  const normalizedHour = Number(hour) % 12 + (period === "PM" ? 12 : 0);
  return normalizedHour * 60 + Number(minute);
}

function CourseAvailability({ availability, createdAt }) {
  const schedule = parseAvailability(availability);
  return (
    <div className="mt-4 grid gap-2 rounded-lg border border-accent-100 bg-accent-50/60 p-3 text-sm sm:grid-cols-2">
      {schedule ? (
        <>
          <ScheduleItem label="Available dates" value={schedule.dates} />
          <ScheduleItem label="Available time" value={schedule.time} />
          <div className="sm:col-span-2"><ScheduleItem label="Available days" value={schedule.days} /></div>
        </>
      ) : (
        <div className="sm:col-span-2">
          <ScheduleItem label="Availability" value={availability || "Not listed"} />
        </div>
      )}
      <div className="sm:col-span-2 border-t border-accent-100 pt-2">
        <ScheduleItem label="Published" value={formatStoredDate(createdAt)} />
      </div>
    </div>
  );
}

function ScheduleItem({ label, value }) {
  return (
    <div>
      <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-accent-600">{label}</p>
      <p className="mt-0.5 font-medium text-ink-800">{value}</p>
    </div>
  );
}

function parseAvailability(value) {
  const parts = String(value || "").split(" · ");
  if (parts.length !== 3 || !parts[2].includes("–")) return null;
  return { dates: parts[0], days: parts[1], time: parts[2] };
}

function formatStoredDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Recently published";
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit",
  }).format(date);
}

function todayDate() {
  const date = new Date();
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 10);
}

function formatDate(value) {
  const [year, month, day] = String(value).split("-").map(Number);
  if (!year || !month || !day) return value;
  return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" })
    .format(new Date(year, month - 1, day));
}
