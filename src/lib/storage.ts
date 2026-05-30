
import { User, Course, Enrollment, SiteSettings, Semester, Assignment, Submission, AttendanceRecord, AttendanceRow, ParticipationRecord, ParticipationRow, Language } from '@/types';
import { supabaseService } from '@/lib/supabaseService';
import { supabase } from '@/lib/supabase';
import { DEFAULT_SETTINGS, SETTINGS_VERSION } from '@/lib/constants';

const KEYS = {
  USERS: 'aou_users',
  COURSES: 'aou_courses',
  ENROLLMENTS: 'aou_enrollments',
  SETTINGS: 'aou_settings',
  AUTH_USER: 'aou_current_user',
  LANGUAGE: 'aou_lang',
  ATTENDANCE: 'aou_attendance',
  PARTICIPATION: 'aou_participation',
  SEMESTERS: 'aou_semesters',
  ASSIGNMENTS: 'aou_assignments',
  SUBMISSIONS: 'aou_submissions'
};

// أولوية المفاتيح عند الامتلاء: الأقل أهمية يُحذف أولاً
// (نحتفظ بـ SETTINGS و AUTH_USER و LANGUAGE دائماً — هذه أساسية للتطبيق)
const KEYS_BY_PRIORITY_TO_EVICT = [
  KEYS.SUBMISSIONS,
  KEYS.ASSIGNMENTS,
  KEYS.PARTICIPATION,
  KEYS.ATTENDANCE,
  KEYS.ENROLLMENTS,
  KEYS.USERS,
  KEYS.COURSES,
  KEYS.SEMESTERS,
];

// ✅ safe localStorage wrapper — يتعامل مع QuotaExceededError بحذف ذكي للبيانات القديمة
// مفيد جداً على Android/iOS Safari حيث الحد قد يكون 5MB فقط
export function safeSetItem(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (e: any) {
    const isQuota =
      e?.name === 'QuotaExceededError' ||
      e?.code === 22 ||
      e?.code === 1014 ||
      (typeof e?.message === 'string' && e.message.toLowerCase().includes('quota'));
    if (!isQuota) {
      console.error('safeSetItem failed (non-quota):', e);
      return false;
    }
    // Quota exceeded — حاول حذف بيانات أقل أهمية ثم إعادة المحاولة
    console.warn('localStorage quota exceeded — evicting old data');
    for (const evictKey of KEYS_BY_PRIORITY_TO_EVICT) {
      if (evictKey === key) continue; // لا تحذف ما نحاول كتابته
      try {
        localStorage.removeItem(evictKey);
        localStorage.setItem(key, value);
        console.warn(`localStorage recovered by evicting "${evictKey}"`);
        return true;
      } catch {
        // ما زال ممتلئ — أكمل
      }
    }
    // فشل تماماً
    console.error('localStorage quota cannot be recovered — data not saved');
    return false;
  }
}

type Listener = () => void;
const listeners: Listener[] = [];
// Global flag: blocks _syncSecondaryData from overwriting attendance/participation
// during active save operations to prevent race conditions.
let _activeSaveCount = 0;
const notify = () => listeners.forEach(l => l());


// Promise Deduplication: all concurrent callers share the same in-flight Promise.
// This is immune to notify() re-entry because the reference is captured before any notify fires.
let _syncPromise: Promise<SiteSettings | undefined> | null = null;
let _settingsCache: SiteSettings | null = null;
let _settingsCacheTime: number = 0;
// Realtime channel reference — لتنظيفه عند logout/unmount
let _realtimeChannel: ReturnType<typeof supabase.channel> | null = null;

// ✅ In-Memory Cache Layer
// يقلّل JSON.parse من كل render إلى مرة واحدة لكل تغيير فعلي في localStorage.
// invalidation تلقائي عند كل setItem يمر عبر safeSetItem أو saveX/setX.
// TTL قصير جداً (5 ثوان) للحماية من تغييرات خارجية لم تمر عبر setX.
const _memCache = new Map<string, { value: any; time: number }>();
const MEM_CACHE_TTL = 5_000;

function memGet<T>(key: string, fallback: T): T {
  const cached = _memCache.get(key);
  if (cached && Date.now() - cached.time < MEM_CACHE_TTL) {
    return cached.value;
  }
  try {
    const raw = localStorage.getItem(key);
    const parsed: T = raw ? JSON.parse(raw) : fallback;
    _memCache.set(key, { value: parsed, time: Date.now() });
    return parsed;
  } catch {
    return fallback;
  }
}

function memInvalidate(key?: string) {
  if (key) _memCache.delete(key);
  else _memCache.clear();
}

// أي كتابة في localStorage تُبطل الـ cache لذلك المفتاح فوراً
const _originalSetItem = localStorage.setItem.bind(localStorage);
localStorage.setItem = (key: string, value: string) => {
  _originalSetItem(key, value);
  if (_memCache.has(key)) memInvalidate(key);
};
const _originalRemoveItem = localStorage.removeItem.bind(localStorage);
localStorage.removeItem = (key: string) => {
  _originalRemoveItem(key);
  memInvalidate(key);
};

export const storage = {
  isInitialized: false,

  // Sync logic
  syncFromSupabase(): Promise<SiteSettings | undefined> {
    // If a sync is already in-flight, return the same Promise — no duplicate requests.
    if (_syncPromise) return _syncPromise;

    _syncPromise = (async () => {
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Sync timeout: network took > 30s')), 30_000)
      );

      try {
        const currentUser = storage.getAuthUser();
        const isAdmin = currentUser?.role === 'admin' || currentUser?.role === 'supervisor';
        const isStudent = currentUser?.role === 'student';

        const lastSync = localStorage.getItem('last_sync_time');
        const debounceMs = isAdmin ? 120 * 1000 : 30 * 1000;
        if (lastSync && Date.now() - parseInt(lastSync, 10) < debounceMs) {
          storage.isInitialized = true;
          notify();
          return storage.getSettings();
        }

        const phase1Promises: Promise<any>[] = [
          supabaseService.getSettings(),
          supabaseService.getCourses(),
          supabaseService.getSemesters(),
        ];

        if (isStudent && currentUser?.id) {
          phase1Promises.push(supabaseService.getEnrollments(currentUser.id));
        }

        // ✅ allSettled: فشل query واحد لا يُسقط كل الـ sync (يحافظ على البيانات القديمة كـ fallback)
        const settledResults: any = await Promise.race([
          Promise.allSettled(phase1Promises),
          timeout,
        ]);

        const pickValue = (r: any) => r?.status === 'fulfilled' ? r.value : undefined;
        const settings = pickValue(settledResults[0]);
        const courses = pickValue(settledResults[1]);
        const semesters = pickValue(settledResults[2]);
        const studentEnrollments = isStudent ? pickValue(settledResults[3]) : null;

        // log failures دون كسر الـ flow
        settledResults.forEach((r: any, i: number) => {
          if (r?.status === 'rejected') {
            console.warn(`Phase1 sync item ${i} failed:`, r.reason?.message || r.reason);
          }
        });

        if (settings) {
          const stampedSettings = { ...settings, settingsVersion: SETTINGS_VERSION };
          safeSetItem(KEYS.SETTINGS, JSON.stringify(stampedSettings));
          // ✅ أبطل كاش الإعدادات فوراً — وإلا getSettings() قد يعيد نسخة قديمة حتى 5 دقائق
          //    (يؤثر على وضع الصيانة / الفصل النشط / الهوية بعد تغيير الأدمن لها)
          _settingsCache = null;
          _settingsCacheTime = 0;
          const verified = storage.getSettings();
          if (settings.activeSemesterId && !verified.activeSemesterId) {
            const patched = {
              ...verified,
              activeSemesterId: settings.activeSemesterId,
              defaultSemesterId: settings.defaultSemesterId ?? verified.defaultSemesterId,
            };
            safeSetItem(KEYS.SETTINGS, JSON.stringify(patched));
            _settingsCache = null;
            _settingsCacheTime = 0;
          }
        }
        if (courses) safeSetItem(KEYS.COURSES, JSON.stringify(courses));
        if (semesters) safeSetItem(KEYS.SEMESTERS, JSON.stringify(semesters));
        if (studentEnrollments) safeSetItem(KEYS.ENROLLMENTS, JSON.stringify(studentEnrollments));

        storage.isInitialized = true;
        localStorage.setItem('last_sync_time', Date.now().toString());
        notify();

        storage._syncSecondaryData(currentUser, isAdmin).catch(e =>
          console.error('Secondary sync failed (non-critical):', e)
        );

        return settings || storage.getSettings();
      } catch (e: any) {
        console.error('Failed to sync initial data:', e);
        storage.isInitialized = true;
        notify();
        return storage.getSettings();
      } finally {
        _syncPromise = null;
      }
    })();

    return _syncPromise;
  },

  // Secondary (non-critical) data sync — runs after initial render
  async _syncSecondaryData(currentUser: User | null, isAdmin: boolean) {
    // assignments قد تفشل لـ network temporarily — نتجاهل بأمان
    try {
      const assignments = await supabaseService.getAssignments();
      if (assignments) safeSetItem(KEYS.ASSIGNMENTS, JSON.stringify(assignments));
    } catch (e) {
      console.warn('Assignments sync failed (will retry next time):', e);
    }

    if (currentUser) {
      const isStudent = currentUser.role === 'student';

      // ✅ allSettled: لو فشل واحد، الباقي ينجح ونحتفظ بالبيانات القديمة كـ fallback
      const settled = await Promise.allSettled([
        isAdmin
          ? supabaseService.getUsers(currentUser.universityId)
          : (currentUser.id ? supabaseService.getProfile(currentUser.id).then(p => p ? [p] : []) : Promise.resolve([])),
        isAdmin ? supabaseService.getEnrollments() : Promise.resolve(null),
        isStudent ? supabaseService.getSubmissions(currentUser.id, undefined, true) : Promise.resolve([]),
      ]);

      const users = settled[0].status === 'fulfilled' ? settled[0].value : undefined;
      const enrollments = settled[1].status === 'fulfilled' ? settled[1].value : undefined;
      const submissions = settled[2].status === 'fulfilled' ? settled[2].value : undefined;

      settled.forEach((r, i) => {
        if (r.status === 'rejected') {
          console.warn(`Secondary sync item ${i} failed:`, r.reason?.message || r.reason);
        }
      });

      if (users) {
        // Supabase هي مصدر الحقيقة — لا نستبدل بيانات محلية قديمة
        safeSetItem(KEYS.USERS, JSON.stringify(users));
      }
      if (isAdmin && enrollments) safeSetItem(KEYS.ENROLLMENTS, JSON.stringify(enrollments));
      if (submissions) safeSetItem(KEYS.SUBMISSIONS, JSON.stringify(submissions));

      // NOTE: attendance/participation are NOT fetched here intentionally.
      // Supabase has a 1000-row server limit per request which corrupts large datasets.
      // attendance/participation are fetched per-course via syncAttendanceForCourse()
      // when the user selects a course — this is the correct and safe approach.

      notify();
    }
  },

  getUsers: (): User[] => memGet<User[]>(KEYS.USERS, []),
  setUsers: async (users: User[], sync = false) => {
    safeSetItem(KEYS.USERS, JSON.stringify(users));
    if (sync) {
      const results = await Promise.allSettled(users.map(u => supabaseService.upsertUser(u)));
      const failed = results.filter(r => r.status === 'rejected');
      if (failed.length > 0) {
        console.error(`[storage.setUsers] ${failed.length}/${users.length} users failed to sync to Supabase`);
      }
    }
  },
  saveUser: async (user: User) => {
    let users = storage.getUsers();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user.id)) {
      user.id = crypto.randomUUID();
    }
    const index = users.findIndex(u => u.universityId === user.universityId);
    if (index > -1) {
      users[index] = user;
    } else {
      users.push(user);
    }
    safeSetItem(KEYS.USERS, JSON.stringify(users));
    await supabaseService.upsertUser(user);
    return users;
  },
  deleteUser: async (userId: string) => {
    await supabaseService.deleteUser(userId);
    let users = storage.getUsers();
    users = users.filter(u => u.id !== userId);
    safeSetItem(KEYS.USERS, JSON.stringify(users));
    return users;
  },

  getCourses: (): Course[] => memGet<Course[]>(KEYS.COURSES, []),
  setCourses: (courses: Course[], sync = true) => {
    safeSetItem(KEYS.COURSES, JSON.stringify(courses));
    if (sync) {
      // ✅ bulk upsert — طلب واحد بدل طلب لكل مادة
      supabaseService.bulkUpsertCourses(courses).catch(err => console.error('Sync Courses Error:', err));
    }
  },
  saveCourse: async (course: Course) => {
    let courses = storage.getCourses();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(course.id)) {
      course.id = crypto.randomUUID();
    }
    const index = courses.findIndex(c => c.id === course.id);
    if (index > -1) {
      courses[index] = course;
    } else {
      courses.push(course);
    }
    safeSetItem(KEYS.COURSES, JSON.stringify(courses));
    await supabaseService.upsertCourse(course).catch(err => console.error('Save Course Error:', err));
    return courses;
  },
  deleteCourse: async (courseId: string) => {
    let courses = storage.getCourses();
    courses = courses.filter(c => c.id !== courseId);
    safeSetItem(KEYS.COURSES, JSON.stringify(courses));
    await supabaseService.deleteCourse(courseId).catch(err => console.error('Delete Course Error:', err));
    return courses;
  },

  getEnrollments: (): Enrollment[] => memGet<Enrollment[]>(KEYS.ENROLLMENTS, []),
  setEnrollments: (enrollments: Enrollment[]) => {
    safeSetItem(KEYS.ENROLLMENTS, JSON.stringify(enrollments));
    enrollments.forEach(e => supabaseService.upsertEnrollment(e).catch(err => {
      console.error('Failed to save enrollment to Supabase:', err);
    }));
  },
  saveEnrollment: async (enrollment: Enrollment) => {
    let enrollments = storage.getEnrollments();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(enrollment.id)) {
      enrollment.id = crypto.randomUUID();
    }
    enrollments.push(enrollment);
    safeSetItem(KEYS.ENROLLMENTS, JSON.stringify(enrollments));
    await supabaseService.upsertEnrollment(enrollment).catch(err => console.error('Save Enrollment Error:', err));
    return enrollments;
  },
  deleteEnrollment: async (id: string) => {
    await supabaseService.deleteEnrollment(id);
    let enrollments = storage.getEnrollments();
    enrollments = enrollments.filter(e => e.id !== id);
    safeSetItem(KEYS.ENROLLMENTS, JSON.stringify(enrollments));
    return enrollments;
  },

  getSettings: (): SiteSettings => {
    if (_settingsCache && Date.now() - _settingsCacheTime < 300000) {
      return _settingsCache;
    }
    const stored = localStorage.getItem(KEYS.SETTINGS);
    if (!stored) return DEFAULT_SETTINGS;
    try {
      const parsed = JSON.parse(stored);
      if (!parsed.settingsVersion || parsed.settingsVersion !== SETTINGS_VERSION) {
        safeSetItem(KEYS.SETTINGS, JSON.stringify(DEFAULT_SETTINGS));
        return DEFAULT_SETTINGS;
      }
      if (!parsed.theme || !parsed.branding) return DEFAULT_SETTINGS;
      _settingsCache = parsed;
      _settingsCacheTime = Date.now();
      return parsed;
    } catch (e) {
      return DEFAULT_SETTINGS;
    }
  },
  setSettings: (settings: SiteSettings) => {
    const versioned: SiteSettings = { ...settings, settingsVersion: SETTINGS_VERSION };
    const current = localStorage.getItem(KEYS.SETTINGS);
    const currentParsed = current ? JSON.parse(current) : null;
    safeSetItem(KEYS.SETTINGS, JSON.stringify(versioned));
    _settingsCache = versioned;
    _settingsCacheTime = Date.now();
    if (JSON.stringify(currentParsed) !== JSON.stringify(versioned)) {
      supabaseService.updateSettings(versioned).catch(() => {});
    }
  },

  getAuthUser: (): User | null => {
    try {
      return JSON.parse(localStorage.getItem(KEYS.AUTH_USER) || 'null');
    } catch {
      localStorage.removeItem(KEYS.AUTH_USER);
      return null;
    }
  },
  setAuthUser: (user: User | null) => {
    // ✅ أمان: لا نخزن password في localStorage مطلقاً (XSS / جهاز مشترك)
    if (user && (user as any).password !== undefined) {
      const { password: _stripped, ...safe } = user as any;
      safeSetItem(KEYS.AUTH_USER, JSON.stringify(safe));
    } else {
      safeSetItem(KEYS.AUTH_USER, JSON.stringify(user));
    }
  },
  clearAuth: () => localStorage.removeItem(KEYS.AUTH_USER),
  clearAllAppData: () => {
    // Nuclear clear: مسح كامل للـ localStorage مع الحفاظ فقط على اللغة وإصدار التطبيق
    // هذا يحل مشكلة البيانات القديمة الفاسدة على Android التي تبقى حتى بعد الخروج والدخول
    const lang = localStorage.getItem(KEYS.LANGUAGE);
    const version = localStorage.getItem('app_version');
    localStorage.clear();
    if (lang) safeSetItem(KEYS.LANGUAGE, lang);
    if (version) localStorage.setItem('app_version', version);
    // إعادة تهيئة الـ in-memory caches
    _settingsCache = null;
    _settingsCacheTime = 0;
    _syncPromise = null;
    memInvalidate(); // امسح كامل الـ in-memory cache (localStorage.clear() لا يمر عبر الـ wrapper)
  },

  getLanguage: (): Language => (localStorage.getItem(KEYS.LANGUAGE) as Language) || 'AR',
  setLanguage: (lang: Language) => {
    safeSetItem(KEYS.LANGUAGE, lang);
    document.documentElement.lang = lang.toLowerCase();
  },

  getAttendance: (): AttendanceRecord => memGet<AttendanceRecord>(KEYS.ATTENDANCE, {}),

  // ✅ AOU 2.0: helper لجلب lectureCount لـ course معين (مادة override > الفصل > 12)
  getEffectiveLectureCount: (courseId: string): number => {
    const course = storage.getCourses().find(c => c.id === courseId);
    if (course?.lectureCount) return course.lectureCount;
    const semester = course?.semesterId
      ? storage.getSemesters().find(s => s.id === course.semesterId)
      : null;
    return semester?.lectureCount ?? 12;
  },

  syncAttendanceForCourse: async (courseId: string) => {
    try {
      // ✅ AOU 2.0+: Atomic fetch عبر RPC (Migration 09)
      //    لا حدود 1000 row — يجلب كل البيانات في query واحد JSONB
      let rows: AttendanceRow[];
      try {
        rows = await supabaseService.getCourseAttendanceAtomic(courseId);
      } catch (rpcErr: any) {
        // Fallback لو RPC غير موجودة (قبل migration 09)
        const isMissing = rpcErr?.code === 'PGRST202' ||
          (typeof rpcErr?.message === 'string' && rpcErr.message.toLowerCase().includes('not exist'));
        if (!isMissing) throw rpcErr;
        rows = await supabaseService.getAttendance(undefined, courseId);
      }

      const current = storage.getAttendance();
      const lectureCount = storage.getEffectiveLectureCount(courseId);
      const courseMap: Record<string, (boolean | null)[]> = {};
      rows.forEach(r => {
        if (!courseMap[r.studentId]) courseMap[r.studentId] = Array(lectureCount).fill(null);
        if (r.lectureIndex >= 0 && r.lectureIndex < lectureCount) {
          courseMap[r.studentId][r.lectureIndex] = r.status;
        }
      });
      const updated = { ...current, [courseId]: courseMap };
      safeSetItem(KEYS.ATTENDANCE, JSON.stringify(updated));
      notify();
      return updated;
    } catch (e) {
      console.error('Failed to sync course attendance:', e);
      return storage.getAttendance();
    }
  },

  setAttendance: async (recordMap: AttendanceRecord, courseId?: string): Promise<void> => {
    // 1. Optimistic update
    safeSetItem(KEYS.ATTENDANCE, JSON.stringify(recordMap));
    notify();

    if (!storage.isInitialized) return;

    // 2. Block secondary sync from overwriting during this save
    _activeSaveCount++;

    // 3. حدد المواد المراد حفظها
    const coursesToSave = courseId
      ? { [courseId]: recordMap[courseId] || {} }
      : recordMap;

    try {
      // ✅ AOU 2.0+: Atomic save على السيرفر (Migration 09)
      //    كل التغييرات في transaction واحد → لا فقدان بيانات مهما كان العدد
      const saveOps: Promise<any>[] = [];
      for (const [cId, students] of Object.entries(coursesToSave)) {
        if (!students || Object.keys(students).length === 0) continue;
        // نُرسل كل بيانات المادة دفعة واحدة كـ JSONB
        saveOps.push(
          supabaseService.saveAttendanceForCourse(cId, students as any)
            .catch(async (err: any) => {
              // Fallback: لو RPC غير موجودة (قبل migration 09)، نستخدم الطريقة القديمة
              const isMissingRpc = err?.code === 'PGRST202' ||
                (typeof err?.message === 'string' && err.message.toLowerCase().includes('not exist'));
              if (!isMissingRpc) throw err;
              await storage._legacySaveAttendance(cId, students as any);
            })
        );
      }

      // ✅ AOU 2.0+: allSettled — لو فشلت مادة، لا تُسقط الأخرى
      const results = await Promise.allSettled(saveOps);
      const failures = results.filter(r => r.status === 'rejected');
      if (failures.length > 0) {
        console.error('Some attendance saves failed:', failures);
        // ارمي خطأ ليلتقطه الـ UI ويعرض رسالة للأدمن
        throw new Error(`Failed to save ${failures.length} course(s)`);
      }
    } finally {
      _activeSaveCount = Math.max(0, _activeSaveCount - 1);
    }
  },

  // ✅ Fallback للنسخ قبل migration 09 (إن لزم)
  _legacySaveAttendance: async (cId: string, students: Record<string, (boolean | null)[]>) => {
    const allUpserts: AttendanceRow[] = [];
    const allDeletions: Array<{ studentId: string; indices: number[] }> = [];
    Object.entries(students).forEach(([sId, arr]) => {
      const deleteIndices: number[] = [];
      arr.forEach((status, idx) => {
        if (status !== null) {
          allUpserts.push({ courseId: cId, studentId: sId, lectureIndex: idx, status });
        } else {
          deleteIndices.push(idx);
        }
      });
      if (deleteIndices.length > 0) {
        allDeletions.push({ studentId: sId, indices: deleteIndices });
      }
    });
    // Sequential (slower but safer) — chunks of 10 to avoid connection storm
    const CHUNK = 10;
    for (let i = 0; i < allDeletions.length; i += CHUNK) {
      const chunk = allDeletions.slice(i, i + CHUNK);
      await Promise.allSettled(
        chunk.map(d => supabaseService.bulkDeleteAttendance(cId, d.studentId, d.indices))
      );
    }
    if (allUpserts.length > 0) {
      await supabaseService.bulkUpsertAttendance(allUpserts);
    }
  },

  getParticipation: (): ParticipationRecord => memGet<ParticipationRecord>(KEYS.PARTICIPATION, {}),

  syncParticipationForCourse: async (courseId: string) => {
    try {
      // ✅ AOU 2.0+: Atomic fetch
      let rows: ParticipationRow[];
      try {
        rows = await supabaseService.getCourseParticipationAtomic(courseId);
      } catch (rpcErr: any) {
        const isMissing = rpcErr?.code === 'PGRST202' ||
          (typeof rpcErr?.message === 'string' && rpcErr.message.toLowerCase().includes('not exist'));
        if (!isMissing) throw rpcErr;
        rows = await supabaseService.getParticipation(undefined, courseId);
      }

      const current = storage.getParticipation();
      const lectureCount = storage.getEffectiveLectureCount(courseId);
      const courseMap: Record<string, (boolean | null)[]> = {};
      rows.forEach(r => {
        if (!courseMap[r.studentId]) courseMap[r.studentId] = Array(lectureCount).fill(null);
        if (r.lectureIndex >= 0 && r.lectureIndex < lectureCount) {
          courseMap[r.studentId][r.lectureIndex] = r.status;
        }
      });
      const updated = { ...current, [courseId]: courseMap };
      safeSetItem(KEYS.PARTICIPATION, JSON.stringify(updated));
      notify();
      return updated;
    } catch (e) {
      console.error('Failed to sync course participation:', e);
      return storage.getParticipation();
    }
  },

  syncStudentAttendance: async (studentId: string) => {
    try {
      const [attRows, partRows] = await Promise.all([
        supabaseService.getAttendance(studentId),
        supabaseService.getParticipation(studentId)
      ]);

      const attMap = storage.getAttendance();
      attRows.forEach(r => {
        if (!attMap[r.courseId]) attMap[r.courseId] = {};
        const lectureCount = storage.getEffectiveLectureCount(r.courseId);
        if (!attMap[r.courseId][r.studentId]) attMap[r.courseId][r.studentId] = Array(lectureCount).fill(null);
        if (r.lectureIndex >= 0 && r.lectureIndex < lectureCount) {
          attMap[r.courseId][r.studentId][r.lectureIndex] = r.status;
        }
      });
      safeSetItem(KEYS.ATTENDANCE, JSON.stringify(attMap));

      const partMap = storage.getParticipation();
      partRows.forEach(r => {
        if (!partMap[r.courseId]) partMap[r.courseId] = {};
        const lectureCount = storage.getEffectiveLectureCount(r.courseId);
        if (!partMap[r.courseId][r.studentId]) partMap[r.courseId][r.studentId] = Array(lectureCount).fill(null);
        if (r.lectureIndex >= 0 && r.lectureIndex < lectureCount) {
          partMap[r.courseId][r.studentId][r.lectureIndex] = r.status;
        }
      });
      safeSetItem(KEYS.PARTICIPATION, JSON.stringify(partMap));

      notify();
    } catch (e) {
      console.error('Student attendance sync failed:', e);
    }
  },

  setParticipation: async (recordMap: ParticipationRecord, courseId?: string): Promise<void> => {
    // 1. Optimistic update
    safeSetItem(KEYS.PARTICIPATION, JSON.stringify(recordMap));
    notify();

    if (!storage.isInitialized) return;

    _activeSaveCount++;

    const coursesToSave = courseId
      ? { [courseId]: recordMap[courseId] || {} }
      : recordMap;

    try {
      // ✅ AOU 2.0+: Atomic save (migration 09)
      const saveOps: Promise<any>[] = [];
      for (const [cId, students] of Object.entries(coursesToSave)) {
        if (!students || Object.keys(students).length === 0) continue;
        saveOps.push(
          supabaseService.saveParticipationForCourse(cId, students as any)
            .catch(async (err: any) => {
              const isMissingRpc = err?.code === 'PGRST202' ||
                (typeof err?.message === 'string' && err.message.toLowerCase().includes('not exist'));
              if (!isMissingRpc) throw err;
              await storage._legacySaveParticipation(cId, students as any);
            })
        );
      }
      const results = await Promise.allSettled(saveOps);
      const failures = results.filter(r => r.status === 'rejected');
      if (failures.length > 0) {
        console.error('Some participation saves failed:', failures);
        throw new Error(`Failed to save ${failures.length} course(s)`);
      }
    } finally {
      _activeSaveCount = Math.max(0, _activeSaveCount - 1);
    }
  },

  // Fallback للنسخ قبل migration 09
  _legacySaveParticipation: async (cId: string, students: Record<string, (boolean | null)[]>) => {
    const allUpserts: ParticipationRow[] = [];
    const allDeletions: Array<{ studentId: string; indices: number[] }> = [];
    Object.entries(students).forEach(([sId, arr]) => {
      const deleteIndices: number[] = [];
      arr.forEach((status, idx) => {
        if (status !== null) {
          allUpserts.push({ courseId: cId, studentId: sId, lectureIndex: idx, status });
        } else {
          deleteIndices.push(idx);
        }
      });
      if (deleteIndices.length > 0) {
        allDeletions.push({ studentId: sId, indices: deleteIndices });
      }
    });
    const CHUNK = 10;
    for (let i = 0; i < allDeletions.length; i += CHUNK) {
      const chunk = allDeletions.slice(i, i + CHUNK);
      await Promise.allSettled(
        chunk.map(d => supabaseService.bulkDeleteParticipation(cId, d.studentId, d.indices))
      );
    }
    if (allUpserts.length > 0) {
      await supabaseService.bulkUpsertParticipation(allUpserts);
    }
  },

  getSemesters: (): Semester[] => memGet<Semester[]>(KEYS.SEMESTERS, []),
  setSemesters: (semesters: Semester[]) => {
    safeSetItem(KEYS.SEMESTERS, JSON.stringify(semesters));
    semesters.forEach(s => supabaseService.upsertSemester(s).catch(err => console.error('Set Semesters Error:', err)));
  },
  saveSemester: async (semester: Semester) => {
    let semesters = storage.getSemesters();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(semester.id)) {
      semester.id = crypto.randomUUID();
    }
    const index = semesters.findIndex(s => s.id === semester.id);
    if (index > -1) semesters[index] = semester;
    else semesters.push(semester);
    safeSetItem(KEYS.SEMESTERS, JSON.stringify(semesters));
    await supabaseService.upsertSemester(semester).catch(err => console.error('Save Semester Error:', err));
    return semesters;
  },
  deleteSemester: async (id: string) => {
    let semesters = storage.getSemesters();
    semesters = semesters.filter(s => s.id !== id);
    safeSetItem(KEYS.SEMESTERS, JSON.stringify(semesters));
    await supabaseService.deleteSemester(id).catch(err => console.error('Delete Semester Error:', err));
    return semesters;
  },

  getAssignments: (): Assignment[] => memGet<Assignment[]>(KEYS.ASSIGNMENTS, []),
  setAssignments: (assignments: Assignment[]) => {
    safeSetItem(KEYS.ASSIGNMENTS, JSON.stringify(assignments));
    assignments.forEach(a => supabaseService.upsertAssignment(a).catch(err => {
      console.error('Failed to save assignment to Supabase:', err);
    }));
  },
  saveAssignment: async (assignment: Assignment) => {
    let assignments = storage.getAssignments();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(assignment.id)) {
      assignment.id = crypto.randomUUID();
    }
    const index = assignments.findIndex(a => a.id === assignment.id);
    if (index > -1) assignments[index] = assignment;
    else assignments.push(assignment);
    safeSetItem(KEYS.ASSIGNMENTS, JSON.stringify(assignments));
    await supabaseService.upsertAssignment(assignment).catch(err => {
      console.error('Failed to save assignment to Supabase:', err);
    });
    return assignments;
  },
  deleteAssignment: async (id: string) => {
    let assignments = storage.getAssignments();
    assignments = assignments.filter(a => a.id !== id);
    safeSetItem(KEYS.ASSIGNMENTS, JSON.stringify(assignments));
    await supabaseService.deleteAssignment(id).catch(err => console.error('Delete Assignment Error:', err));
    return assignments;
  },

  getSubmissions: (): Submission[] => memGet<Submission[]>(KEYS.SUBMISSIONS, []),
  setSubmissions: (submissions: Submission[]) => {
    safeSetItem(KEYS.SUBMISSIONS, JSON.stringify(submissions));
    // ✅ استخدم bulk upsert بدلاً من forEach — طلب شبكة 1 بدلاً من N
    // يقلّل العبء على Supabase ويُسرّع الحفظ بشكل ملحوظ مع batch كبير
    if (submissions.length === 0) return;
    supabaseService.bulkUpsertSubmissions(submissions).catch(err => {
      console.error('Failed to bulk-save submissions to Supabase:', err);
    });
  },
  saveSubmission: async (submission: Submission) => {
    let submissions = storage.getSubmissions();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(submission.id)) {
      submission.id = crypto.randomUUID();
    }
    const index = submissions.findIndex(s => s.id === submission.id);
    if (index > -1) submissions[index] = submission;
    else submissions.push(submission);
    safeSetItem(KEYS.SUBMISSIONS, JSON.stringify(submissions));
    await supabaseService.upsertSubmission(submission).catch(err => {
      console.error('Failed to save submission to Supabase:', err);
    });
    return submissions;
  },
  deleteSubmission: async (id: string) => {
    let submissions = storage.getSubmissions();
    submissions = submissions.filter(s => s.id !== id);
    safeSetItem(KEYS.SUBMISSIONS, JSON.stringify(submissions));
    await supabaseService.deleteSubmission(id).catch(err => console.error('Delete Submission Error:', err));
    return submissions;
  },

  seed: () => {
    // هذه الدالة no-op عمداً.
    // seed كانت تكتب باسوورد aouadmin الأصلي الثابت إلى Supabase
    // عند كل فقدان في localStorage، وتدوس على التعديلات الحقيقية.
    // aouadmin يجب أن يُنشأ مرة واحدة فقط عبر Supabase Dashboard.
    return;
  },

  subscribe: (listener: Listener) => {
    listeners.push(listener);
    return () => {
      const idx = listeners.indexOf(listener);
      if (idx > -1) listeners.splice(idx, 1);
    }
  },

  initRealtime: () => {
    const authUser = storage.getAuthUser();
    const userRole = authUser?.role;
    if (!userRole) return;

    const existingChannels = supabase.getChannels();
    if (existingChannels.some(ch => ch.topic === 'realtime:public_db_changes')) return;

    let syncTimeout: ReturnType<typeof setTimeout>;
    const triggerSync = () => {
      clearTimeout(syncTimeout);
      syncTimeout = setTimeout(() => {
        storage.syncFromSupabase().catch(() => {});
      }, 3000);
    };

    // ✅ الطلاب يحصلون على Realtime محدود — فقط الجداول الحرجة
    // (التكاليف، التسليمات، الامتحانات، محاولات الامتحانات).
    // هذا يحل مشكلة "بيانات قديمة" عند نشر المعلم لتكليف/امتحان جديد.
    if (userRole === 'student') {
      const uid = authUser?.id;
      // ✅ submissions/exam_attempts تُفلتر على صفوف الطالب نفسه فقط (student_id):
      //    تقلّل رسائل Realtime وتقييم RLS — الطالب يهمّه تغييراته هو فقط (تصحيح/درجة).
      //    assignments/exams بلا student_id فتبقى بلا فلتر (الـ RLS يقصرها على مواده).
      const submissionsOpts: any = uid
        ? { event: '*', schema: 'public', table: 'submissions', filter: `student_id=eq.${uid}` }
        : { event: '*', schema: 'public', table: 'submissions' };
      const attemptsOpts: any = uid
        ? { event: '*', schema: 'public', table: 'exam_attempts', filter: `student_id=eq.${uid}` }
        : { event: '*', schema: 'public', table: 'exam_attempts' };

      _realtimeChannel = supabase.channel('public_db_changes')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'assignments' }, triggerSync)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'exams' }, triggerSync)
        .on('postgres_changes', submissionsOpts, triggerSync)
        .on('postgres_changes', attemptsOpts, triggerSync)
        .subscribe();
      return;
    }

    // Admins and supervisors use manual/visibility sync only. A schema-wide
    // Realtime subscription is too expensive because every public table change
    // fans out to every connected admin client.
    return;
  },

  // ✅ تنظيف الـ Realtime channel — يُستدعى عند logout/unmount لتجنب memory leak
  stopRealtime: async () => {
    if (_realtimeChannel) {
      try {
        await supabase.removeChannel(_realtimeChannel);
      } catch (e) {
        console.warn('stopRealtime failed:', e);
      }
      _realtimeChannel = null;
    }
    // تنظيف أي channels متبقية تحمل نفس الـ topic (دفاع إضافي)
    try {
      const channels = supabase.getChannels();
      for (const ch of channels) {
        if (ch.topic === 'realtime:public_db_changes') {
          await supabase.removeChannel(ch);
        }
      }
    } catch {}
  }
};

// Cross-tab synchronization for instant updates on the same browser device
window.addEventListener('storage', (e) => {
  if (e.key && Object.values(KEYS).includes(e.key)) {
    notify();
  }
});

// ✅ Visibility-based auto-sync — يحل مشكلة "stale data" على الجوال
// السيناريو: الطالب يفتح التطبيق على iOS/Android، يخبئه في background،
// يعود بعد دقائق/ساعات — الكود القديم لم يكن يحدّث البيانات.
// الآن: عند كل عودة للتطبيق، نطلب sync (مع احترام الـ debounce الداخلي).
let _lastVisibilitySync = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;

  // لا نزعج المستخدمين الذين لم يسجلوا الدخول بعد
  const authUser = storage.getAuthUser();
  if (!authUser) return;

  const visibilityThrottleMs = authUser.role === 'student' ? 30_000 : 120_000;
  const now = Date.now();
  if (now - _lastVisibilitySync < visibilityThrottleMs) return;
  _lastVisibilitySync = now;

  // syncFromSupabase نفسه يحترم 30s debounce داخلياً للطلاب،
  // وله Promise deduplication، فالاستدعاء آمن حتى لو الـ tab زار ووعاد بسرعة.
  storage.syncFromSupabase().catch(e =>
    console.warn('Visibility sync failed (non-critical):', e)
  );
});
