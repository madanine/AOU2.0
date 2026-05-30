-- ============================================================================
-- AOU 2.0 — Migration 06: Database Indexes للأداء
-- ============================================================================
-- يضيف indexes للأعمدة المُستخدمة في WHERE و JOIN و ORDER BY بكثرة.
-- IF NOT EXISTS يضمن أن الـ migration idempotent وآمن.
-- ============================================================================

BEGIN;

-- ============================================================================
-- profiles
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_profiles_role ON profiles (role);
CREATE INDEX IF NOT EXISTS idx_profiles_university_id ON profiles (university_id);
CREATE INDEX IF NOT EXISTS idx_profiles_is_disabled ON profiles (is_disabled) WHERE is_disabled = false;

-- ============================================================================
-- courses
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_courses_semester_id ON courses (semester_id);
CREATE INDEX IF NOT EXISTS idx_courses_code ON courses (code);

-- ============================================================================
-- enrollments
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_enrollments_student_id ON enrollments (student_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_course_id ON enrollments (course_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_semester_id ON enrollments (semester_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_student_semester ON enrollments (student_id, semester_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_course_semester ON enrollments (course_id, semester_id);

-- ============================================================================
-- attendance
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_attendance_student_id ON attendance (student_id);
CREATE INDEX IF NOT EXISTS idx_attendance_course_id ON attendance (course_id);
CREATE INDEX IF NOT EXISTS idx_attendance_course_student ON attendance (course_id, student_id);
-- unique constraint موجود بالفعل على (course_id, student_id, lecture_index) — يخلق index تلقائياً

-- ============================================================================
-- participation
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_participation_student_id ON participation (student_id);
CREATE INDEX IF NOT EXISTS idx_participation_course_id ON participation (course_id);
CREATE INDEX IF NOT EXISTS idx_participation_course_student ON participation (course_id, student_id);

-- ============================================================================
-- assignments
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_assignments_course_id ON assignments (course_id);
CREATE INDEX IF NOT EXISTS idx_assignments_semester_id ON assignments (semester_id);
CREATE INDEX IF NOT EXISTS idx_assignments_course_semester ON assignments (course_id, semester_id);
CREATE INDEX IF NOT EXISTS idx_assignments_deadline ON assignments (deadline);

-- ============================================================================
-- submissions
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_submissions_student_id ON submissions (student_id);
CREATE INDEX IF NOT EXISTS idx_submissions_assignment_id ON submissions (assignment_id);
CREATE INDEX IF NOT EXISTS idx_submissions_course_id ON submissions (course_id);
CREATE INDEX IF NOT EXISTS idx_submissions_student_assignment ON submissions (student_id, assignment_id);
-- unique constraint موجود بالفعل على (assignment_id, student_id) — يخلق index تلقائياً

-- ============================================================================
-- exams
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_exams_course_id ON exams (course_id);
CREATE INDEX IF NOT EXISTS idx_exams_semester_id ON exams (semester_id);
CREATE INDEX IF NOT EXISTS idx_exams_course_semester ON exams (course_id, semester_id);
CREATE INDEX IF NOT EXISTS idx_exams_is_published ON exams (is_published) WHERE is_published = true;

-- ============================================================================
-- exam_questions
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_exam_questions_exam_id ON exam_questions (exam_id);

-- ============================================================================
-- exam_options
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_exam_options_question_id ON exam_options (question_id);

-- ============================================================================
-- exam_attempts
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_exam_attempts_exam_id ON exam_attempts (exam_id);
CREATE INDEX IF NOT EXISTS idx_exam_attempts_student_id ON exam_attempts (student_id);
CREATE INDEX IF NOT EXISTS idx_exam_attempts_exam_student ON exam_attempts (exam_id, student_id);
CREATE INDEX IF NOT EXISTS idx_exam_attempts_is_submitted ON exam_attempts (is_submitted);

-- ============================================================================
-- exam_answers
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_exam_answers_attempt_id ON exam_answers (attempt_id);
CREATE INDEX IF NOT EXISTS idx_exam_answers_question_id ON exam_answers (question_id);

-- ============================================================================
-- profile_passwords (الجدول الجديد من migration 02)
-- ============================================================================
-- user_id هو PRIMARY KEY بالفعل — index موجود تلقائياً

-- ============================================================================
-- semester_transcripts + transcript_courses
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_semester_transcripts_student_id ON semester_transcripts (student_id);
CREATE INDEX IF NOT EXISTS idx_semester_transcripts_semester_id ON semester_transcripts (semester_id);
CREATE INDEX IF NOT EXISTS idx_transcript_courses_transcript_id ON transcript_courses (transcript_id);

-- ============================================================================
-- VACUUM ANALYZE — يجبر Postgres على استخدام الـ indexes الجديدة فوراً
-- ============================================================================
-- (يحدث تلقائياً لاحقاً، لكن نُسرّعه)

COMMIT;

-- بعد commit، نشغّل ANALYZE خارج الـ transaction (لا يحتاج)
ANALYZE profiles;
ANALYZE courses;
ANALYZE enrollments;
ANALYZE attendance;
ANALYZE participation;
ANALYZE assignments;
ANALYZE submissions;
ANALYZE exams;
ANALYZE exam_questions;
ANALYZE exam_attempts;
ANALYZE exam_answers;

-- ============================================================================
-- ROLLBACK Script (drop كل indexes أُنشئت في هذه الـ migration):
-- ============================================================================
-- DROP INDEX IF EXISTS idx_profiles_role;
-- DROP INDEX IF EXISTS idx_profiles_university_id;
-- DROP INDEX IF EXISTS idx_profiles_is_disabled;
-- DROP INDEX IF EXISTS idx_courses_semester_id;
-- DROP INDEX IF EXISTS idx_courses_code;
-- DROP INDEX IF EXISTS idx_enrollments_student_id;
-- DROP INDEX IF EXISTS idx_enrollments_course_id;
-- DROP INDEX IF EXISTS idx_enrollments_semester_id;
-- DROP INDEX IF EXISTS idx_enrollments_student_semester;
-- DROP INDEX IF EXISTS idx_enrollments_course_semester;
-- DROP INDEX IF EXISTS idx_attendance_student_id;
-- DROP INDEX IF EXISTS idx_attendance_course_id;
-- DROP INDEX IF EXISTS idx_attendance_course_student;
-- DROP INDEX IF EXISTS idx_participation_student_id;
-- DROP INDEX IF EXISTS idx_participation_course_id;
-- DROP INDEX IF EXISTS idx_participation_course_student;
-- DROP INDEX IF EXISTS idx_assignments_course_id;
-- DROP INDEX IF EXISTS idx_assignments_semester_id;
-- DROP INDEX IF EXISTS idx_assignments_course_semester;
-- DROP INDEX IF EXISTS idx_assignments_deadline;
-- DROP INDEX IF EXISTS idx_submissions_student_id;
-- DROP INDEX IF EXISTS idx_submissions_assignment_id;
-- DROP INDEX IF EXISTS idx_submissions_course_id;
-- DROP INDEX IF EXISTS idx_submissions_student_assignment;
-- DROP INDEX IF EXISTS idx_exams_course_id;
-- DROP INDEX IF EXISTS idx_exams_semester_id;
-- DROP INDEX IF EXISTS idx_exams_course_semester;
-- DROP INDEX IF EXISTS idx_exams_is_published;
-- DROP INDEX IF EXISTS idx_exam_questions_exam_id;
-- DROP INDEX IF EXISTS idx_exam_options_question_id;
-- DROP INDEX IF EXISTS idx_exam_attempts_exam_id;
-- DROP INDEX IF EXISTS idx_exam_attempts_student_id;
-- DROP INDEX IF EXISTS idx_exam_attempts_exam_student;
-- DROP INDEX IF EXISTS idx_exam_attempts_is_submitted;
-- DROP INDEX IF EXISTS idx_exam_answers_attempt_id;
-- DROP INDEX IF EXISTS idx_exam_answers_question_id;
-- DROP INDEX IF EXISTS idx_semester_transcripts_student_id;
-- DROP INDEX IF EXISTS idx_semester_transcripts_semester_id;
-- DROP INDEX IF EXISTS idx_transcript_courses_transcript_id;
