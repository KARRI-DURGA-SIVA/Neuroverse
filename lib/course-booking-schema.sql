-- Additive course enrollment and one-hour mentor availability schema.
ALTER TABLE courses
  ADD COLUMN IF NOT EXISTS total_hours INT NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'courses_total_hours_check'
  ) THEN
    ALTER TABLE courses ADD CONSTRAINT courses_total_hours_check CHECK (total_hours > 0);
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS course_enrollments (
  id BIGSERIAL PRIMARY KEY,
  course_id BIGINT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  learner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mentor_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'active', 'declined', 'completed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(course_id, learner_id)
);

CREATE TABLE IF NOT EXISTS mentor_slots (
  id BIGSERIAL PRIMARY KEY,
  mentor_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slot_date DATE NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  time_zone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'booked', 'removed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(mentor_id, slot_date, start_time),
  CHECK (start_time >= TIME '09:00' AND start_time < TIME '18:00'),
  CHECK (end_time = start_time + INTERVAL '1 hour' AND end_time <= TIME '18:00')
);

ALTER TABLE sessions
  ADD COLUMN IF NOT EXISTS enrollment_id BIGINT REFERENCES course_enrollments(id),
  ADD COLUMN IF NOT EXISTS slot_id BIGINT REFERENCES mentor_slots(id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_active_slot
  ON sessions(slot_id)
  WHERE slot_id IS NOT NULL AND status NOT IN ('cancelled', 'declined');
CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_learner_slot_per_day
  ON sessions(learner_id, session_date)
  WHERE slot_id IS NOT NULL AND status NOT IN ('cancelled', 'declined');
CREATE INDEX IF NOT EXISTS idx_course_enrollments_learner
  ON course_enrollments(learner_id, status);
CREATE INDEX IF NOT EXISTS idx_course_enrollments_mentor
  ON course_enrollments(mentor_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mentor_slots_open
  ON mentor_slots(mentor_id, slot_date, start_time)
  WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_sessions_enrollment
  ON sessions(enrollment_id, status);

-- Reclassify historical assessment results using their stored percentage.
UPDATE assessment_attempts
SET classified_level = CASE
  WHEN score >= 81 THEN 'expert'
  WHEN score >= 51 THEN 'intermediate'
  WHEN score >= 35 THEN 'beginner'
  ELSE 'not_assessed'
END;

WITH latest_attempt AS (
  SELECT DISTINCT ON (user_id, skill_id) user_id, skill_id, score
  FROM assessment_attempts
  WHERE completed = true
  ORDER BY user_id, skill_id, created_at DESC, id DESC
)
UPDATE user_skills AS us
SET level = CASE
      WHEN a.score >= 81 THEN 'expert'
      WHEN a.score >= 51 THEN 'intermediate'
      WHEN a.score >= 35 THEN 'beginner'
      ELSE 'not_assessed'
    END,
    assessment_score = a.score
FROM latest_attempt AS a
WHERE us.user_id = a.user_id AND us.skill_id = a.skill_id AND us.type = 'known';

UPDATE user_skills AS us
SET level = NULL, assessment_score = NULL
WHERE us.type = 'known' AND us.level = 'advanced'
  AND NOT EXISTS (
    SELECT 1 FROM assessment_attempts AS a
    WHERE a.user_id = us.user_id AND a.skill_id = us.skill_id AND a.completed = true
  );

UPDATE courses AS c
SET mentor_level = CASE
      WHEN a.score >= 81 THEN 'expert'
      WHEN a.score >= 51 THEN 'intermediate'
      WHEN a.score >= 35 THEN 'beginner'
      ELSE 'intermediate'
    END
FROM (
  SELECT DISTINCT ON (user_id, skill_id) user_id, skill_id, score
  FROM assessment_attempts
  WHERE completed = true
  ORDER BY user_id, skill_id, created_at DESC, id DESC
) AS a
WHERE c.mentor_id = a.user_id AND c.skill_id = a.skill_id;

UPDATE courses SET mentor_level = 'intermediate' WHERE mentor_level = 'advanced';

UPDATE learner_learning_profiles SET skill_level = 'intermediate' WHERE skill_level = 'advanced';
UPDATE user_skills SET desired_level = 'intermediate' WHERE desired_level = 'advanced';
ALTER TABLE learner_learning_profiles DROP CONSTRAINT IF EXISTS learner_learning_profiles_skill_level_check;
ALTER TABLE learner_learning_profiles ADD CONSTRAINT learner_learning_profiles_skill_level_check
  CHECK (skill_level IS NULL OR skill_level IN ('beginner', 'intermediate', 'expert'));
