-- Additive migration: mentor booking request records + automated Zoom meeting lifecycle.
--
-- Applied by `npm run db:init` right after `lib/schema.sql`. Every statement is
-- idempotent (`IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`), so the migration can
-- be re-applied against an existing database without dropping any records.
--
-- Design notes
-- ------------
-- * `sessions.status` stays the single source of truth for the *booking* status.
--   The values are unchanged from the shipped app (pending / accepted /
--   meeting_pending / confirmed / in_progress / completed / declined /
--   cancelled) so every existing query keeps working.
-- * `sessions.meeting_status` is a *separate* column so a confirmed booking can
--   always be distinguished from a successfully created Zoom meeting.
-- * `session_meeting_jobs` is a durable, database-backed job queue. Automatic
--   meeting termination is driven from it, so scheduled work survives process
--   restarts and redeployments (no in-memory timers).

-- ---------------------------------------------------------------------------
-- Optional per-user time zone. NULL means "use the app default" (APP_TIMEZONE).
-- ---------------------------------------------------------------------------
ALTER TABLE users ADD COLUMN IF NOT EXISTS time_zone TEXT;

-- ---------------------------------------------------------------------------
-- Booking request record fields (mirrors the product's booking contract).
-- ---------------------------------------------------------------------------
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS session_date DATE;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS start_time TIME;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS end_time TIME;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS duration_minutes INT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS session_end_at TIMESTAMPTZ;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS time_zone TEXT NOT NULL DEFAULT 'UTC';

-- ---------------------------------------------------------------------------
-- Meeting lifecycle state (kept separate from the booking status).
-- ---------------------------------------------------------------------------
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS meeting_status TEXT NOT NULL DEFAULT 'not_created';
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS zoom_meeting_uuid TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS zoom_host_id TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS zoom_start_time TIMESTAMPTZ;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS zoom_duration_minutes INT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS meeting_created_at TIMESTAMPTZ;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS meeting_started_at TIMESTAMPTZ;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS meeting_ended_at TIMESTAMPTZ;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS meeting_error TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS meeting_attempts INT NOT NULL DEFAULT 0;

-- Backfill the derived fields for rows created before this migration.
UPDATE sessions
   SET duration_minutes = ROUND(hours * 60)::int
 WHERE duration_minutes IS NULL;

UPDATE sessions
   SET session_end_at = scheduled_start + (hours * interval '1 hour')
 WHERE session_end_at IS NULL;

UPDATE sessions
   SET session_date = (scheduled_start AT TIME ZONE 'UTC')::date,
       start_time   = (scheduled_start AT TIME ZONE 'UTC')::time,
       end_time     = ((scheduled_start + (hours * interval '1 hour')) AT TIME ZONE 'UTC')::time
 WHERE session_date IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sessions_meeting_status_check'
  ) THEN
    ALTER TABLE sessions ADD CONSTRAINT sessions_meeting_status_check
      CHECK (meeting_status IN (
        'not_created', 'creating', 'scheduled', 'started', 'ending', 'ended', 'failed'
      ));
  END IF;
END
$$;

-- One Zoom meeting per booking, and fast lookups for the dashboards.
CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_zoom_meeting_id
  ON sessions(zoom_meeting_id) WHERE zoom_meeting_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sessions_meeting_status
  ON sessions(meeting_status);
CREATE INDEX IF NOT EXISTS idx_sessions_learner_status
  ON sessions(learner_id, status, scheduled_start);
CREATE INDEX IF NOT EXISTS idx_sessions_mentor_status
  ON sessions(mentor_id, status, scheduled_start);
CREATE INDEX IF NOT EXISTS idx_sessions_session_end_at
  ON sessions(session_end_at) WHERE session_end_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Durable job queue for automatic meeting termination.
--
-- UNIQUE(session_id, job_type) makes job creation idempotent: scheduling the
-- same termination twice can never create a duplicate Zoom end call.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS session_meeting_jobs (
  id BIGSERIAL PRIMARY KEY,
  session_id BIGINT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  job_type TEXT NOT NULL DEFAULT 'end_meeting',
  run_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 5,
  locked_at TIMESTAMPTZ,
  last_error TEXT,
  result JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(session_id, job_type)
);

CREATE INDEX IF NOT EXISTS idx_session_meeting_jobs_due
  ON session_meeting_jobs(status, run_at);
