
export type Role = 'admin' | 'student' | 'supervisor';

export type Major = string;

export interface User {
  id: string;
  email: string;
  password?: string;
  fullName: string;
  role: Role;
  universityId: string;
  phone?: string;
  major?: Major | string;
  nationality?: string;
  dateOfBirth?: string;
  passportNumber?: string;
  gender?: 'male' | 'female' | '';
  createdAt: string;
  assignedCourses?: string[];
  supervisorPermissions?: {
    attendance: boolean;
    assignments: boolean;
    grading: boolean;
  };
  permissions?: {
    dashboard: boolean;
    courses: boolean;
    attendance: boolean;
    supervisors: boolean;
    students: boolean;
    enrollments: boolean;
    exportData: boolean;
    siteSettings: boolean;
    assignments?: boolean;
    grading?: boolean;
    exams?: boolean;
    transcripts?: boolean;
    // ✅ طلبات الطلاب واعتراضات الدرجات
    requests?: boolean;
    appeals?: boolean;
    // ✅ التقويم الأكاديمي
    calendar?: boolean;
    // ✅ الإشعارات
    notifications?: boolean;
    // ✅ AOU 2.0: صلاحيات إدارة المسؤولين — مفصولة
    createAdmin?: boolean;
    deleteAdmin?: boolean;
    manageAdmins?: boolean;  // legacy — يُقبل كـ fallback للحسابات القديمة فقط
    // ✅ AOU 2.0: السماح بتغيير كلمات مرور الطلاب (Reset دون رؤية القديم)
    passwords?: boolean;
  };
  fullAccess?: boolean;
  isDisabled?: boolean;
  canAccessRegistry?: boolean;  // New: University ID Registry permission
  avatarUrl?: string;           // Profile photo URL (Supabase Storage)
  sessionsRevokedAt?: string | null; // ✅ يُخرج كل أجهزة المستخدم إن كان login قبل هذا الوقت
}

// University ID Registry
export interface AllowedStudent {
  id: string;
  universityId: string;
  name: string;
  isUsed: boolean;
  usedAt?: string;
  usedBy?: string;
  createdAt: string;
}

export interface ThemeSettings {
  primary: string;
  secondary: string;
  accent: string;
  background: string;
  cardBg: string;
  textPrimary: string;
  textSecondary: string;
  borderColor: string;
}

export interface SiteSettings {
  /** Increment this whenever DEFAULT_SETTINGS changes in a breaking way.
   *  If stored version doesn't match, settings are reset to DEFAULT_SETTINGS. */
  settingsVersion?: number;
  branding: {
    siteNameAr: string;
    siteNameEn: string;
    logoBase64?: string;
    logo?: string;
    footerText: string;
    announcements: string[];
  };
  theme: ThemeSettings;
  darkTheme: ThemeSettings;
  fonts: {
    arabicFont: string;
    latinFont: string;
    baseFontSize: string;
  };
  registrationStatus: 'open' | 'closed';
  activeSemesterId?: string;
  defaultSemesterId?: string;
  isDarkMode?: boolean;
  isMaintenanceMode?: boolean;
}

export type Language = 'AR' | 'EN';

// ✅ AOU 2.0: نظام الدرجات المرن
export interface GradingScheme {
  attendance: number;      // درجة الحضور (خصم 2 لكل غياب)
  participation: number;   // درجة المشاركة
  assignments: number;     // درجة التكاليف (تُحسب من معدل الواجبات)
  final: number;           // درجة الاختبار النهائي
}

export const DEFAULT_GRADING_SCHEME: GradingScheme = {
  attendance: 20,
  participation: 5,
  assignments: 25,
  final: 50,
};

export const DEFAULT_LECTURE_COUNT = 12;
export const DEFAULT_TOTAL_GRADE = 100;
// ✅ الحد الأقصى الافتراضي لعدد المواد لكل فصل (يُستخدم عندما لا يحدّد الأدمن قيمة)
export const DEFAULT_MAX_COURSES = 6;

export interface Course {
  id: string;
  title: string;
  title_ar: string;
  description?: string;
  description_ar?: string;
  doctor: string;
  doctor_ar?: string;
  day: string;
  time: string;
  isRegistrationEnabled: boolean;
  semesterId?: string;
  lectureLink?: string;
  whatsappLink?: string;
  telegramLink?: string;
  notes?: string;
  // ✅ AOU 2.0: overrides (NULL/undefined = inherit from semester)
  lectureCount?: number;
  gradingScheme?: GradingScheme;
  // ✅ ربط المادة بالتخصصات
  //    isShared=true  → متاحة لجميع التخصصات (مادة مشتركة)
  //    isShared=false → متاحة فقط للتخصصات في availableMajors (مفاتيح من majorList)
  isShared?: boolean;
  availableMajors?: string[];
  // ✅ سعة المقاعد (undefined/null = بلا حد)
  capacity?: number | null;
}

// ✅ قائمة الانتظار
export interface WaitlistEntry {
  id: string;
  studentId: string;
  courseId: string;
  semesterId?: string | null;
  status: 'waiting' | 'accepted' | 'removed';
  createdAt: string;
  studentName?: string;
  studentUniversityId?: string;
}

// معلومات المقاعد لكل مادة (من RPC)
export interface CourseSeatInfo {
  courseId: string;
  capacity: number | null;
  enrolled: number;
  waiting: number;
}

export interface Enrollment {
  id: string;
  studentId: string;
  courseId: string;
  enrolledAt: string;
  semesterId?: string;
}

// ✅ نظام التذاكر الموحّد (الطلبات + الاعتراضات)
export type TicketKind = 'request' | 'appeal' | 'message';
// تصنيفات الرسائل الداخلية
export type MessageCategory = 'registration' | 'grades' | 'technical' | 'general';
export type TicketStatus = 'new' | 'in_review' | 'needs_info' | 'accepted' | 'rejected';
// أنواع الطلبات الفرعية
export type RequestSubtype = 'profile_edit' | 'registration_issue' | 'reopen_assignment' | 'extend_exam';
// أنواع الاعتراضات الفرعية
export type AppealSubtype = 'assignment' | 'exam';

export interface Ticket {
  id: string;
  studentId: string;
  kind: TicketKind;
  subtype: RequestSubtype | AppealSubtype | string;
  targetId?: string | null;       // معرّف الواجب/الاختبار/المادة المرتبط
  courseId?: string | null;
  title: string;
  body: string;
  meta?: Record<string, any> | null;
  status: TicketStatus;
  adminResponse?: string | null;
  attachmentUrl?: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string | null;
  // اسم الطالب ورقمه (يُجلب للأدمن عند العرض)
  studentName?: string;
  studentUniversityId?: string;
}

export interface TicketMessage {
  id: string;
  ticketId: string;
  senderId: string;
  senderRole: 'student' | 'admin';
  body: string;
  createdAt: string;
}

// ✅ الإشعارات
export type NotificationAudience = 'all' | 'course' | 'user' | 'supervisors' | 'admins';
export interface AppNotification {
  id: string;
  title: string;
  body: string;
  audienceType: NotificationAudience;
  audienceId?: string | null;
  link?: string | null;
  createdAt: string;
  read?: boolean;
}
export interface NotificationTemplate {
  id: string;
  name: string;
  title: string;
  body: string;
  type?: string | null;
  createdAt: string;
}

// ✅ التقويم الأكاديمي
export type CalendarEventType = 'registration' | 'exam' | 'general';
export type CalendarAudience = 'all' | 'course' | 'admins';
export interface CalendarEvent {
  id: string;
  title: string;
  type: CalendarEventType;
  eventDate: string;
  description?: string | null;
  pdfUrl?: string | null;
  audience: CalendarAudience;
  courseId?: string | null;
  createdAt: string;
}

export interface Semester {
  id: string;
  name: string;
  createdAt: string;
  // ✅ AOU 2.0: إعدادات الفصل
  lectureCount: number;          // عدد المحاضرات (12 عادي، 6 صيفي)
  totalGrade: number;            // الدرجة الكلية (100 default)
  gradingScheme: GradingScheme;  // توزيع الدرجات
  maxCourses?: number;           // أقصى عدد مواد للطالب (undefined = الافتراضي DEFAULT_MAX_COURSES)
  isArchived?: boolean;          // الفصل المؤرشف = قراءة فقط
}

// تقرير فحص ما قبل نشر النتائج
export interface PrepublishReport {
  enrolled: number;
  ungraded_submissions: number;
  exams_unreleased: number;
  missing_final_grades: number;
  ready: boolean;
}

// ✅ AOU 2.0: الدرجة النهائية المُدخلة من الأدمن
export interface CourseFinalGrade {
  id: string;
  courseId: string;
  studentId: string;
  semesterId?: string;
  finalGrade: number;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

// ✅ AOU 2.0: تفاصيل الدرجة المحسوبة من السيرفر
export interface ComputedGrade {
  attendance: { earned: number; max: number; absences: number };
  participation: { earned: number; max: number; count: number; lectures: number };
  assignments: { earned: number; max: number; raw_earned: number; raw_total: number };
  final: { earned: number; max: number };
  total: { earned: number; max: number };
  scheme: GradingScheme;
  lecture_count: number;
}

export type AssignmentType = 'file' | 'mcq' | 'essay' | 'mixed';

export type AssignmentQuestionType = 'mcq' | 'true_false' | 'essay' | 'file';

export interface Question {
  id: string;
  type?: AssignmentQuestionType; // Optional for backwards compatibility
  text: string;
  options?: string[];
  correctAnswer?: string;
}

export interface Assignment {
  id: string;
  courseId: string;
  semesterId: string;
  title: string;
  subtitle?: string;
  type: AssignmentType;
  deadline: string;
  startTime?: string;
  questions: Question[];
  showResults: boolean;
  totalMarks?: number;
  createdAt: string;
}

export interface Submission {
  id: string;
  assignmentId: string;
  studentId: string;
  courseId: string;
  submittedAt: string;
  answers?: string[];
  fileBase64?: string;
  fileUrl?: string;
  fileName?: string;
  grade?: string;
  manualEntry?: boolean;
}

// Normalized Attendance Row (DB Compatible)
export interface AttendanceRow {
  id?: string;
  courseId: string;
  studentId: string;
  lectureIndex: number;
  status: boolean | null; // true=present, false=absent, null/undefined=not_taken
}

// Deprecated: UI Map Structure (We will convert to/from this)
export type AttendanceRecord = Record<string, Record<string, (boolean | null)[]>>;

// Participation Row (DB Compatible) - mirrors AttendanceRow
export interface ParticipationRow {
  id?: string;
  courseId: string;
  studentId: string;
  lectureIndex: number;
  status: boolean | null; // true=participated, false/null=not_participated
}

// UI Map Structure for Participation
export type ParticipationRecord = Record<string, Record<string, (boolean | null)[]>>;

// ============================================================
// EXAM SYSTEM TYPES
// ============================================================

export type ExamQuestionType = 'mcq' | 'true_false' | 'essay' | 'matrix';

export interface Exam {
  id: string;
  courseId: string;
  semesterId: string;
  title: string;
  startAt: string;
  endAt: string;
  totalMarks: number;
  isPublished: boolean;
  isResultsReleased: boolean;
  createdAt: string;
}

export interface ExamQuestion {
  id: string;
  examId: string;
  type: ExamQuestionType;
  questionText: string;
  marks: number;
  orderIndex: number;
  matrixRows?: string[];      // For matrix: row labels
  matrixAnswers?: Record<string, string[]>; // For matrix: { rowIndex: [correctOptionIds] }
  createdAt: string;
  options?: ExamOption[];      // Populated when fetched with options
}

export interface ExamOption {
  id: string;
  questionId: string;
  optionText: string;
  isCorrect: boolean;
  orderIndex: number;
}

export interface ExamAttempt {
  id: string;
  examId: string;
  studentId: string;
  startedAt: string;
  submittedAt?: string;
  totalScore?: number;
  isSubmitted: boolean;
  createdAt: string;
}

export interface ExamAnswer {
  id: string;
  attemptId: string;
  questionId: string;
  selectedOptionId?: string;
  essayAnswer?: string;
  matrixSelections?: Record<string, string[]>; // { rowIndex: [selectedOptionIds] }
  isCorrect?: boolean;
  awardedMarks?: number;
  createdAt: string;
}

export interface ExamException {
  id: string;
  examId: string;
  studentId: string;
  extendedUntil: string;
  createdAt: string;
}

// ============================================================
// TRANSCRIPT SYSTEM TYPES
// ============================================================

export interface SemesterTranscript {
  id: string;
  studentId: string;
  semesterId: string;
  semesterNameSnapshot: string;
  semesterAverage?: number;
  releasedAt: string;
  createdAt: string;
  courses?: TranscriptCourse[]; // Populated when fetched
}

export interface TranscriptCourse {
  id: string;
  transcriptId: string;
  courseId: string;
  courseNameSnapshot: string;
  attendanceScore: number;
  participationScore: number;
  assignmentsScore: number;
  examScore?: number;
  finalScore: number;
  percentage: number;
  createdAt: string;
}
