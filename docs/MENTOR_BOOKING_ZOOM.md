# NuNovers — Mentor Booking and Automated Zoom Integration (Added)

This document covers the complete Mentor Booking + Automated Zoom Meeting system added on top of the existing NuNovers codebase. All changes are additive and reuse existing architecture/components/APIs/auth where possible.

## Overview

A learner selects a mentor/course, skill/target level, date, time and duration, then submits a booking request. The mentor sees the request in **Mentoring → Session Requests** and can **Accept Request** or **Reject Request**. If accepted, the learner confirms the schedule from **My Learning** (wallet credits are debited), the system creates a Zoom meeting via the official Zoom API, stores the join link securely (only accessible to authorized participants), schedules automatic termination at the end of the session via a durable database job queue, and the session ends automatically at the scheduled time.

## New workflow (how to use)

1. **Learner** finds a mentor (existing flow via courses/mentors). On the course/mentor page they choose **date/time/duration** and click **Send request** (booking becomes `PENDING`).
2. **Mentor** opens **Mentoring → Session Requests**. They see learner info, course/skill, requested date/time/duration/end time and status. Click **Accept Request** or **Reject Request** (with optional reason). Rejecting notifies the learner and **does not** create a Zoom meeting.
3. **Learner** opens **My Learning**. For an accepted request they pick/confirm the schedule and click **Confirm · X credits · Create Zoom link**. Wallet credits are charged once; on success a Zoom meeting is created and the status becomes `CONFIRMED` with a join link visible to both participants.
4. **Both participants** open **Session → [session]** to see the meeting card, **Join Zoom Meeting** button, session chat/files, and (for learners while in-session) the **Extend session** option. The countdown shows time until start/end.
5. **Automatic termination**: at `session_end_at + 60s` a durable worker/job attempts to end the Zoom meeting via the Zoom API. If already ended, it's treated idempotently.

## Database changes (additive)

Applied by `npm run db:init` (see `lib/init-db.js`):

- `lib/booking-schema.sql` (additive migration):
  - `users.time_zone` (nullable)
  - `sessions`: `session_date`, `start_time`, `end_time`, `duration_minutes`, `session_end_at`, `time_zone`, `meeting_status` (enum/check), `zoom_meeting_uuid`, `zoom_host_id`, `zoom_start_time`, `zoom_duration_minutes`, `meeting_created_at`, `meeting_started_at`, `meeting_ended_at`, `meeting_error`, `meeting_attempts`
  - Backfills for existing rows
  - Indexes for participant/status/time and `zoom_meeting_id` uniqueness
  - `session_meeting_jobs` table (durable queue): `session_id`, `job_type`, `run_at`, `status` (`pending|running|completed|failed|skipped`), `attempts`, `max_attempts`, `locked_at`, `last_error`, `result`, unique `(session_id, job_type)`

**Status model (separate booking vs meeting):**
- Booking (`sessions.status`): `pending | accepted | meeting_pending | confirmed | in_progress | completed | declined | cancelled` (unchanged naming for backward compatibility)
- Meeting (`sessions.meeting_status`): `not_created | creating | scheduled | started | ending | ended | failed`

## Environment variables

Add to `.env.local` (see `.env.example`):

```env
# Zoom Server-to-Server OAuth
ZOOM_ACCOUNT_ID=
ZOOM_CLIENT_ID=
ZOOM_CLIENT_SECRET=
ZOOM_USER_ID=me

# Zoom webhook signing secret (for /api/webhooks/zoom)
ZOOM_WEBHOOK_SECRET=

# Automatic meeting termination
CRON_SECRET=
APP_TIMEZONE=UTC
SESSION_JOIN_EARLY_MINUTES=15
```

Notes:
- **Never commit secrets.** Credentials must stay server-side.
- Only the participant `join_url` is ever returned to learners/mentors; the host `start_url` is never exposed to non-host contexts by the app.

## Zoom app configuration

1. Go to [Zoom App Marketplace](https://marketplace.zoom.us/) → Develop → Build App → **Server-to-Server OAuth**.
2. Add required scopes (at minimum): `meeting:write:admin`, `meeting:read:admin` (and ensure the app can create/update/delete meetings for `ZOOM_USER_ID`).
3. Copy `Account ID`, `Client ID`, `Client Secret` into `.env.local` as above.
4. Set `ZOOM_USER_ID` to `me` or the host user ID that should own the meetings.
5. For automatic completion and credit transfer, configure a webhook pointing to `https://<your-domain>/api/webhooks/zoom` with the events `meeting.started` and `meeting.ended`, and set `ZOOM_WEBHOOK_SECRET` to match the signing secret Zoom provides. The endpoint verifies the exact raw request body, supports Zoom URL validation, and returns an error during temporary database failures so Zoom retries the event.

## Running migrations & tests

```bash
# Apply schema + assistant schema + booking/Zoom schema + seed
npm run db:init

# Run tests (uses node --test)
npm test

# Dev
npm run dev

# Production build
npm run build
npm start
```

## Background worker / scheduler (automatic end-of-session)

The meeting is **not** ended by a frontend timer or `setTimeout`. Use one of:

1. **Standalone worker (recommended for self-hosted/long-running):**
   ```bash
   node lib/sessionWorker.js
   ```
   Polls `session_meeting_jobs` with row-level locking (`FOR UPDATE SKIP LOCKED`), retries with backoff, handles already-ended meetings idempotently, and survives restarts.

2. **Cron/scheduler (serverless-friendly):**
   Call `GET/POST /api/cron/end-sessions` on a schedule (e.g. every minute). If `CRON_SECRET` is set, send `Authorization: Bearer <CRON_SECRET>`. Optional `?limit=10`.

Jobs are created idempotently on booking confirmation (`ON CONFLICT (session_id, job_type) DO NOTHING`) and scheduled for `session_end_at + 60s`.

## Key API endpoints (new/extended)

- `POST /api/sessions/book` — creates a PENDING booking request with date/time/duration/end-time validation and duplicate/request-key protection
- `PATCH /api/sessions/[id]` — mentor accept/reject (validated transitions), learner/mentor cancel; rejects stale requests
- `POST /api/sessions/[id]/confirm` — learner confirms accepted request: debits wallet once, creates/retries Zoom meeting, finalizes to CONFIRMED and schedules auto-end
- `GET /api/sessions/[id]/meeting` — participant-only meeting details (join URL/status/state)
- `POST /api/webhooks/zoom` — verified Zoom webhook (updates meeting status)
- `GET/POST /api/cron/end-sessions` — run due auto-end jobs

## Security notes

- Zoom secrets/tokens never go to the client. Only `meeting_link` (join URL) is exposed to authorized participants.
- Authorization is enforced on every protected endpoint (mentor owns request to accept/reject; only learner can confirm/pay; only participants can view session/meeting details).
- Transitions are validated server-side; duplicate Zoom creation is prevented (`zoom_meeting_id` uniqueness + re-use logic).
- Webhook signatures are verified and unauthorized requests rejected.
- Overlapping confirmed/pending sessions are prevented on booking and on acceptance/confirmation.

## Remaining manual configuration

- Set Zoom Server-to-Server OAuth credentials and permissions
- (Optional) Configure Zoom webhooks + `ZOOM_WEBHOOK_SECRET`
- Run the background worker or configure a cron to hit `/api/cron/end-sessions`
- Ensure `DATABASE_URL`/`JWT_SECRET` are configured and `npm run db:init` has been run
- For production, use HTTPS and a persistent scheduler (serverless requires the cron endpoint)
