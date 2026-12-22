import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/router";
import Layout from "../components/Layout";
import { apiFetch } from "../lib/api-client";

const COURSE_ACCENTS = ["#2858e8", "#ff4f32", "#171719", "#7eaa16"];

export default function Courses() {
  const router = useRouter();
  const [courses, setCourses] = useState([]);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All courses");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [requestingCourseId, setRequestingCourseId] = useState(null);
  const [requestMessage, setRequestMessage] = useState("");

  useEffect(() => {
    apiFetch("/api/courses")
      .then((data) => {
        setCourses(data.courses || []);
      })
      .catch((err) => { setCourses([]); setError(err.message || "Could not load courses."); })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!router.isReady || !router.query.book || !courses.length) return;
    const course = courses.find((item) => String(item.id) === String(router.query.book));
    if (course) requestEnrollment(course);
    router.replace("/courses", undefined, { shallow: true });
  }, [router.isReady, router.query.book, courses]);

  const categories = [
    "All courses",
    "Programming",
    "Languages",
    "Data & Analytics",
    "Creative",
    ...new Set(courses.map((course) => course.category).filter(Boolean)),
  ].filter((item, index, items) => items.indexOf(item) === index);
  const visibleCourses = courses.filter((course) => {
    const matchesCategory = category === "All courses" || course.category === category;
    const searchable = [course.title, course.skill_name, course.description, course.mentor_name]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return matchesCategory && searchable.includes(query.toLowerCase());
  });
  const displayedCourses = visibleCourses;

  async function requestEnrollment(course) {
    setRequestingCourseId(course.id);
    setRequestMessage("");
    try {
      await apiFetch("/api/enrollments", {
        method: "POST",
        body: JSON.stringify({ courseId: course.id }),
      });
      setRequestMessage(`Course request sent to ${course.mentor_name}. Credits are not reserved until you book a session.`);
    } catch (err) {
      setRequestMessage(err.message || "Could not send this course request.");
    } finally {
      setRequestingCourseId(null);
    }
  }

  return (
    <Layout>
      <div className="space-y-7 pb-10">
        <div className="hero-dark marketplace-banner">
          <div className="hero-glow-a" />
          <div className="hero-glow-b" />
          <div className="relative z-10 flex flex-col gap-6 p-6 md:flex-row md:items-center md:justify-between">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent-200">NeuroVerse community</p>
              <h1 className="mt-2 text-3xl font-semibold tracking-tight text-white md:text-4xl">Learn from mentors who turn skills into momentum.</h1>
              <p className="mt-3 max-w-xl text-sm leading-relaxed text-slate-200">Explore short, practical sessions built by members who have already mastered the skills you want to grow.</p>
            </div>
            <div className="flex items-center gap-3 self-start md:self-auto">
              <Link href="/teach" className="inline-flex items-center gap-2 rounded-lg bg-white px-4 py-2.5 text-sm font-semibold text-[#171719] transition-colors hover:bg-slate-100">
                Share your expertise <span aria-hidden>↗</span>
              </Link>
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <label className="relative block w-full max-w-lg">
            <span className="sr-only">Search courses and mentors</span>
            <svg className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="1.8" />
              <path d="m16 16 5 5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
            <input className="input-field pl-10" placeholder="Search courses, skills, or mentors" value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
          <p className="text-sm text-ink-500">{loading ? "Loading courses..." : `${displayedCourses.length} ${displayedCourses.length === 1 ? "course" : "courses"}`}</p>
        </div>
        {requestMessage && <p role="status" className="text-sm text-accent-700">{requestMessage}</p>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}

        <nav aria-label="Filter courses by category" className="flex gap-2 overflow-x-auto pb-1">
          {categories.map((item) => (
            <button
              key={item}
              onClick={() => setCategory(item)}
              className={`shrink-0 rounded-md border px-3.5 py-2 text-sm capitalize transition-colors ${category === item ? "border-[#2858e8] bg-[#2858e8] text-white" : "border-gray-300 bg-white text-ink-700 hover:border-ink-500"}`}
            >
              {item}
            </button>
          ))}
        </nav>

        {!loading && displayedCourses.length > 0 && (
          <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
            {displayedCourses.map((course, index) => (
              <article key={course.id} className="course-discovery-card" style={{ '--course-accent': COURSE_ACCENTS[index % COURSE_ACCENTS.length] }}>
                <div className="course-discovery-card__bar" style={{ backgroundColor: COURSE_ACCENTS[index % COURSE_ACCENTS.length] }} />
                <div className="flex flex-1 flex-col p-5">
                  <div className="flex items-center justify-between gap-3">
                    <span className="course-tag">{course.category || course.skill_name}</span>
                  </div>
                  <h2 className="mt-4 text-xl font-semibold leading-snug text-ink-900">{course.title}</h2>
                  <p className="mt-2 text-sm leading-relaxed text-ink-500">{course.description || `Build your ${course.skill_name} skills with a NeuroVerse mentor.`}</p>

                  <div className="mt-auto border-t border-gray-200 pt-4">
                    <div className="flex items-start gap-3">
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#e8edff] text-sm font-semibold text-[#2858e8]">
                        {course.mentor_profile_pic
                          ? <img src={course.mentor_profile_pic} alt={course.mentor_name} className="h-full w-full object-cover" />
                          : (course.mentor_name || "M").split(" ").map((part) => part[0]).join("").slice(0, 2).toUpperCase()}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <p className="text-sm font-semibold text-ink-900">{course.mentor_name}</p>
                          {course.avg_rating && <span className="text-xs text-ink-500">{Number(course.avg_rating).toFixed(1)} ★</span>}
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-ink-500">{course.mentor_bio || `${course.mentor_level} ${course.skill_name} mentor`}</p>
                        {course.mentor_languages?.length > 0 && <p className="mt-1 text-xs text-ink-500">{course.mentor_languages.join(" · ")}</p>}
                      </div>
                    </div>
                    <div className="mt-4 flex items-center justify-between gap-3">
                      <p className="text-xs text-ink-500">
                        {course.total_hours} hours · <span className="font-semibold text-ink-900">{Number(course.price_per_hour || course.base_rate_credits).toFixed(0)} credits/hour</span>
                        <span className="block mt-1">Total: {Number(course.total_cost_credits || 0).toFixed(2)} credits incl. fee</span>
                      </p>
                      <div className="flex items-center gap-2">
                        <Link href={`/courses/${course.id}`} className="btn-secondary px-3 py-2 text-sm">View</Link>
                        <button
                          type="button"
                          onClick={() => requestEnrollment(course)}
                          disabled={requestingCourseId === course.id}
                          className="rounded-md bg-[#5149e8] px-3 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#423bd0]"
                        >
                          {requestingCourseId === course.id ? "Sending..." : "Request course"}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}

        {!loading && displayedCourses.length === 0 && (
          <div className="border-y border-gray-200 py-12 text-center">
            <h2 className="text-lg font-semibold text-ink-900">No courses found</h2>
            <p className="mt-2 text-sm text-ink-500">Try a different search or category, or be the first to share what you know.</p>
            <Link href="/teach" className="mt-4 inline-flex text-sm font-semibold text-accent-600">Create a course <span className="ml-2" aria-hidden>→</span></Link>
          </div>
        )}

      </div>
    </Layout>
  );
}
