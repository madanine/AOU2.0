-- ============================================================================
-- AOU 2.0+ Migration 20: نظام التذاكر الموحّد (الطلبات + الاعتراضات)
-- ============================================================================
-- نمط واحد يخدم:
--   • طلبات الطلاب (kind='request'): تعديل بيانات / مشكلة تسجيل / إعادة فتح واجب / تمديد اختبار
--   • اعتراضات الدرجات (kind='appeal'): على واجب أو اختبار داخل مادة
--
-- منع التكرار:
--   • request: طلب مفتوح واحد فقط لكل (طالب، نوع فرعي، عنصر) — يُسمح بطلب جديد بعد الحسم
--   • appeal : اعتراض واحد لكل (طالب، مادة) نهائيًا — لا يُسمح بثانٍ حتى بعد الحسم
--
-- المتطلبات: aou2_03 (helper functions: is_admin, is_aouadmin, is_admin_with) مطبقة
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('request', 'appeal')),
  subtype text NOT NULL,
  -- العنصر المرتبط: معرّف واجب/اختبار/مادة حسب النوع (نص لمرونة الأنواع)
  target_id text,
  -- المادة المرتبطة (للاعتراضات ومشاكل التسجيل)
  course_id uuid REFERENCES courses(id) ON DELETE SET NULL,
  title text NOT NULL,
  body text NOT NULL,
  meta jsonb,                       -- بيانات إضافية حسب النوع (الدرجة الحالية، اسم الاختبار...)
  status text NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'in_review', 'needs_info', 'accepted', 'rejected')),
  admin_response text,
  attachment_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_tickets_student ON tickets (student_id);
CREATE INDEX IF NOT EXISTS idx_tickets_kind_status ON tickets (kind, status);
CREATE INDEX IF NOT EXISTS idx_tickets_course ON tickets (course_id);

-- منع التكرار: طلب مفتوح واحد لكل (طالب، نوع فرعي، عنصر)
CREATE UNIQUE INDEX IF NOT EXISTS uq_open_request
  ON tickets (student_id, subtype, COALESCE(target_id, ''))
  WHERE kind = 'request' AND status NOT IN ('accepted', 'rejected');

-- منع التكرار: اعتراض واحد لكل (طالب، مادة) نهائيًا
CREATE UNIQUE INDEX IF NOT EXISTS uq_appeal_per_course
  ON tickets (student_id, course_id)
  WHERE kind = 'appeal';

-- رسائل/توضيحات التذكرة (محادثة بين الطالب والأدمن)
CREATE TABLE IF NOT EXISTS ticket_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  sender_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  sender_role text NOT NULL CHECK (sender_role IN ('student', 'admin')),
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ticket_messages_ticket ON ticket_messages (ticket_id, created_at);

-- ============================================================================
-- Trigger: تحديث updated_at و resolved_at تلقائيًا
-- ============================================================================
CREATE OR REPLACE FUNCTION tickets_touch() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  IF NEW.status IN ('accepted', 'rejected') AND OLD.resolved_at IS NULL THEN
    NEW.resolved_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tickets_touch ON tickets;
CREATE TRIGGER trg_tickets_touch BEFORE UPDATE ON tickets
  FOR EACH ROW EXECUTE FUNCTION tickets_touch();

-- ============================================================================
-- RLS
-- ============================================================================
ALTER TABLE tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE ticket_messages ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE pol record;
BEGIN
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.tickets'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.tickets', pol.polname);
  END LOOP;
  FOR pol IN SELECT polname FROM pg_policy WHERE polrelid = 'public.ticket_messages'::regclass LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.ticket_messages', pol.polname);
  END LOOP;
END $$;

-- الطالب يقرأ تذاكره
CREATE POLICY "students read own tickets" ON tickets FOR SELECT TO authenticated
USING (student_id = auth.uid());

-- الطالب ينشئ تذكرة لنفسه بحالة جديدة فقط
CREATE POLICY "students create own tickets" ON tickets FOR INSERT TO authenticated
WITH CHECK (student_id = auth.uid() AND status = 'new' AND admin_response IS NULL);

-- الأدمن يقرأ كل التذاكر
CREATE POLICY "admins read tickets" ON tickets FOR SELECT TO authenticated
USING (is_aouadmin() OR is_admin_with('requests') OR is_admin_with('appeals'));

-- الأدمن يحدّث الحالة والرد
CREATE POLICY "admins update tickets" ON tickets FOR UPDATE TO authenticated
USING (is_aouadmin() OR is_admin_with('requests') OR is_admin_with('appeals'))
WITH CHECK (is_aouadmin() OR is_admin_with('requests') OR is_admin_with('appeals'));

-- ticket_messages: الطالب صاحب التذكرة أو الأدمن يقرأ
CREATE POLICY "read ticket messages" ON ticket_messages FOR SELECT TO authenticated
USING (
  is_aouadmin() OR is_admin_with('requests') OR is_admin_with('appeals')
  OR EXISTS (SELECT 1 FROM tickets t WHERE t.id = ticket_id AND t.student_id = auth.uid())
);

-- الطالب يضيف توضيحًا على تذكرته؛ الأدمن يرد
CREATE POLICY "insert ticket messages" ON ticket_messages FOR INSERT TO authenticated
WITH CHECK (
  sender_id = auth.uid()
  AND (
    (sender_role = 'student'
      AND EXISTS (SELECT 1 FROM tickets t WHERE t.id = ticket_id AND t.student_id = auth.uid()))
    OR (sender_role = 'admin'
      AND (is_aouadmin() OR is_admin_with('requests') OR is_admin_with('appeals')))
  )
);

COMMIT;

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- BEGIN;
-- DROP TABLE IF EXISTS ticket_messages;
-- DROP TABLE IF EXISTS tickets;
-- DROP FUNCTION IF EXISTS tickets_touch();
-- COMMIT;
