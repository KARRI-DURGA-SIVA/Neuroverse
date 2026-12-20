import { useEffect, useState, useRef } from "react";
import Link from "next/link";
import { apiFetch } from "../lib/api-client";

export default function Topbar({ user }) {
  const [notifications, setNotifications] = useState([]);
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    apiFetch("/api/notifications").then((d) => setNotifications(d.notifications || [])).catch(() => {});
  }, []);

  useEffect(() => {
    function onClick(e) {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  const unread = notifications.filter((n) => !n.is_read).length;

  async function markAllRead() {
    if (!unread) return;
    setNotifications((items) => items.map((item) => ({ ...item, is_read: true })));
    try {
      await apiFetch("/api/notifications", { method: "PATCH", body: JSON.stringify({}) });
    } catch {
      apiFetch("/api/notifications").then((d) => setNotifications(d.notifications || [])).catch(() => {});
    }
  }

  return (
    <header className="sticky top-0 z-30 flex h-16 items-center gap-2 border-b border-[#e6e9f0] bg-white px-3 sm:gap-4 sm:px-5 lg:px-6">
      <Link href="/dashboard" className="flex h-full min-w-0 shrink items-center gap-2 border-r border-[#edf0f5] pr-3 sm:w-[190px] sm:shrink-0 sm:gap-2.5 sm:pr-4 lg:w-[208px]">
        <span className="flex h-8 w-8 items-center justify-center rounded-md bg-[#5149e8] text-sm font-bold text-white">N</span>
        <span className="truncate text-[15px] font-semibold tracking-tight text-[#26324b] sm:text-[17px]">NeuroVerse</span>
      </Link>
      <span className="hidden min-w-0 flex-1 text-xs text-[#7b8498] xl:block">Learn together. Teach together. Grow together.</span>
      <div className="relative mx-auto hidden w-full max-w-[320px] flex-1 md:block">
        <svg className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8690a4]" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="1.8" />
          <path d="m16 16 5 5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
        <input
          className="w-full rounded-full border border-[#edf0f5] bg-[#f7f8fb] py-2.5 pl-10 pr-3 text-xs text-[#35415b] outline-none transition-colors focus:border-[#aaa7ff] focus:bg-white"
          placeholder="Search courses, skills, people..."
          aria-label="Search courses, skills, and people"
        />
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-2 sm:gap-4">
        <Link href="/wallet" className="hidden items-center gap-2 rounded-full border border-[#edf0f5] px-3 py-2 text-xs font-semibold text-[#39445c] sm:flex">
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#fff2ca] text-[#e6a812]">●</span>
          {user?.available_credits ?? user?.credits ?? 0} Available Credits
        </Link>

        <div className="relative" ref={ref}>
          <button
            onClick={() => setOpen((o) => !o)}
            aria-label="Notifications"
            className="relative flex h-9 w-9 items-center justify-center rounded-full text-[#68738a] hover:bg-[#f5f6fa]"
          >
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 9a6 6 0 1112 0c0 4 1.5 5.5 1.5 5.5H4.5S6 13 6 9z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"/><path d="M10 18a2 2 0 004 0" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/></svg>
            {unread > 0 && <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-[#fa635f]" />}
          </button>
          {open && (
            <div className="fixed inset-x-2 top-16 z-30 mt-2 overflow-hidden rounded-2xl border border-[#e7e9f2] bg-white shadow-[0_20px_60px_rgba(31,38,72,0.18)] sm:absolute sm:inset-x-auto sm:right-0 sm:top-auto sm:w-[22rem]">
              <div className="flex items-center justify-between border-b border-[#edf0f5] px-4 py-3.5">
                <div>
                  <p className="text-sm font-semibold text-[#182238]">Notifications</p>
                  <p className="mt-0.5 text-[11px] text-[#7b8498]">{unread ? `${unread} unread update${unread === 1 ? "" : "s"}` : "You're all caught up"}</p>
                </div>
                {unread > 0 && <button type="button" onClick={markAllRead} className="text-xs font-semibold text-[#5149e8] hover:text-[#3930cc]">Mark all read</button>}
              </div>
              <div className="max-h-[calc(100dvh-9rem)] space-y-1 overflow-y-auto p-2 sm:max-h-[26rem]">
                {notifications.length === 0 && <div className="px-4 py-10 text-center"><p className="text-sm font-medium text-[#35415b]">No notifications yet</p><p className="mt-1 text-xs text-[#8b94a7]">Session and payment updates will appear here.</p></div>}
                {notifications.map((n) => (
                  <article key={n.id} className={`flex gap-3 rounded-xl px-3 py-3 ${n.is_read ? "hover:bg-[#f8f9fc]" : "bg-[#f2f0ff]"}`}>
                    <span className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${notificationColors(n.type)}`} aria-hidden="true">{notificationIcon(n.type)}</span>
                    <div className="min-w-0 flex-1">
                      <p className={`text-[13px] leading-5 ${n.is_read ? "text-[#59647a]" : "font-medium text-[#182238]"}`}>{n.message}</p>
                      <p className="mt-1 text-[11px] text-[#929aad]">{formatNotificationTime(n.created_at)}</p>
                    </div>
                    {!n.is_read && <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-[#6258eb]" aria-label="Unread" />}
                  </article>
                ))}
              </div>
            </div>
          )}
        </div>

        <Link href="/profile" aria-label="Open profile" className="flex items-center gap-2">
          <div className="flex h-9 w-9 items-center justify-center overflow-hidden rounded-full bg-[#e9e7ff] text-sm font-semibold text-[#5149e8]">
            {user?.profile_pic ? <img src={user.profile_pic} alt={user.name} className="h-full w-full object-cover" /> : (user?.name || "U").slice(0, 1).toUpperCase()}
          </div>
          <svg className="hidden h-3.5 w-3.5 text-[#8690a4] sm:block" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </Link>
      </div>
    </header>
  );
}

function notificationIcon(type = "") {
  if (type.includes("payment")) return "₹";
  if (type.includes("review")) return "★";
  if (type.includes("cancel") || type.includes("declin") || type.includes("release")) return "×";
  if (type.includes("book") || type.includes("accept")) return "✓";
  return "•";
}

function notificationColors(type = "") {
  if (type.includes("payment")) return "bg-emerald-100 text-emerald-700";
  if (type.includes("review")) return "bg-amber-100 text-amber-700";
  if (type.includes("cancel") || type.includes("declin") || type.includes("release")) return "bg-rose-100 text-rose-700";
  return "bg-[#e5e2ff] text-[#5149e8]";
}

function formatNotificationTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const elapsed = Date.now() - date.getTime();
  if (elapsed < 60_000) return "Just now";
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)} min ago`;
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)} hr ago`;
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}
