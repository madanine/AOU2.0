
import React, { useState, useEffect, useRef, createContext, useContext, lazy, Suspense } from 'react';
import { HashRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { storage } from '@/lib/storage';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { supabase } from '@/lib/supabase';
import { supabaseService } from '@/lib/supabaseService';
import { User, Language, SiteSettings } from '@/types';
import { TRANSLATIONS } from '@/lib/constants';
import { initErrorReporter, reportEvent } from '@/lib/errorReporter';
import { initWebVitals } from '@/lib/webVitals';
import { defaultRouteForUser } from '@/lib/accessControl';
import OfflineIndicator from '@/components/OfflineIndicator';
import PageSkeleton from '@/components/PageSkeleton';
import './print-styles.css';

initErrorReporter();
initWebVitals();

// ─── Eagerly loaded (critical path - user sees these immediately) ──────────
import LoginPage from '@/pages/auth/Login';
import SignupPage from '@/pages/auth/Signup';
import MainLayout from '@/components/layout/MainLayout';
import MaintenancePage from '@/components/MaintenancePage';

// ─── Lazy loaded (only downloaded when user navigates to that page) ────────
// Student pages
const StudentDashboard = lazy(() => import('@/pages/student/Dashboard'));
const StudentRegistration = lazy(() => import('@/pages/student/Registration'));
const StudentMyCourses = lazy(() => import('@/pages/student/MyCourses'));
const StudentTimetable = lazy(() => import('@/pages/student/Timetable'));
const StudentProfile = lazy(() => import('@/pages/student/Profile'));
const StudentAttendance = lazy(() => import('@/pages/student/Attendance'));
const StudentAssignments = lazy(() => import('@/pages/student/Assignments'));
const StudentAssignmentSubmission = lazy(() => import('@/pages/student/AssignmentSubmission'));
const StudentExams = lazy(() => import('@/pages/student/Exams'));
const StudentTranscript = lazy(() => import('@/pages/student/Transcript'));
const StudentRequests = lazy(() => import('@/pages/student/Requests'));
const StudentCalendar = lazy(() => import('@/pages/student/Calendar'));
const StudentMessages = lazy(() => import('@/pages/student/Messages'));

// Admin pages
const AdminDashboard = lazy(() => import('@/pages/admin/Dashboard'));
const AdminCourses = lazy(() => import('@/pages/admin/Courses'));
const AdminStudents = lazy(() => import('@/pages/admin/Students'));
const AdminEnrollments = lazy(() => import('@/pages/admin/Enrollments'));
const AdminExport = lazy(() => import('@/pages/admin/Export'));
const AdminSiteSettings = lazy(() => import('@/pages/admin/SiteSettings'));
const AdminAttendance = lazy(() => import('@/pages/admin/Attendance'));
const AdminSupervisors = lazy(() => import('@/pages/admin/Supervisors'));
const AdminAssignments = lazy(() => import('@/pages/admin/Assignments'));
const AdminGrading = lazy(() => import('@/pages/admin/Grading'));
const AdminManagement = lazy(() => import('@/pages/admin/AdminManagement'));
const ChangePassword = lazy(() => import('@/pages/admin/ChangePassword'));
const UniversityIdRegistry = lazy(() => import('@/pages/admin/UniversityIdRegistry'));
const AdminExams = lazy(() => import('@/pages/admin/Exams'));
const AdminTranscripts = lazy(() => import('@/pages/admin/Transcripts'));
const AdminAuditLog = lazy(() => import('@/pages/admin/AuditLog'));
const AdminRequests = lazy(() => import('@/pages/admin/Tickets').then(m => ({ default: m.AdminRequests })));
const AdminAppeals = lazy(() => import('@/pages/admin/Tickets').then(m => ({ default: m.AdminAppeals })));
const AdminWaitlist = lazy(() => import('@/pages/admin/Waitlist'));
const AdminCalendar = lazy(() => import('@/pages/admin/Calendar'));
const AdminNotifications = lazy(() => import('@/pages/admin/Notifications'));
const AdminMessages = lazy(() => import('@/pages/admin/Tickets').then(m => ({ default: m.AdminMessages })));
const NotificationsInbox = lazy(() => import('@/pages/Notifications'));

// Supervisor pages
const SupervisorDashboard = lazy(() => import('@/pages/supervisor/Dashboard'));

// ─── Suspense fallback — skeleton بدل spinner (أفضل نفسياً) ──────────────

interface AppContextType {
  user: User | null;
  setUser: (user: User | null) => void;
  lang: Language;
  setLang: (lang: Language) => void;
  t: any;
  settings: SiteSettings;
  updateSettings: (settings: SiteSettings) => void;
  translate: (obj: any, field: string) => string;
  isDarkMode: boolean;
  toggleDarkMode: () => void;
  dataReady: boolean;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp must be used within AppProvider');
  return context;
};

const App: React.FC = () => {
  const [user, setUserState] = useState<User | null>(storage.getAuthUser());
  const [lang, setLangState] = useState<Language>(storage.getLanguage() as Language);
  const [settings, setSettings] = useState<SiteSettings>(storage.getSettings());
  const [isLoading, setIsLoading] = useState(true);
  const [dataReady, setDataReady] = useState(storage.isInitialized);
  const [sessionExpired, setSessionExpired] = useState(false);
  const prevUserRef = useRef<User | null>(storage.getAuthUser());

  const [isDarkMode, setIsDarkMode] = useState(() => {
    const stored = localStorage.getItem('aou_dark_mode');
    return stored === 'true';
  });

  const t = TRANSLATIONS[lang];

  useEffect(() => {
    // ✅ Frontend cache versioning — يحل مشكلة cache القديم على Android/Samsung
    // غيّر APP_VERSION مع كل تحديث مهم لإجبار المستخدمين على تحميل النسخة الجديدة
    const APP_VERSION = "1.8.2";
    const storedVersion = localStorage.getItem("app_version");

    if (!storedVersion) {
      // أول دخول — خزّن الـ version بدون reload
      localStorage.setItem("app_version", APP_VERSION);
    } else if (storedVersion !== APP_VERSION) {
      // نسخة قديمة — سجّل خروج من Supabase ثم امسح localStorage وأعد التحميل
      supabase.auth.signOut().catch(() => {}).finally(() => {
        storage.clearAllAppData();
        localStorage.setItem("app_version", APP_VERSION);
        localStorage.setItem('app_stuck_count', '0');
        window.location.reload();
      });
      return;
    }

    // ✅ Stuck state detection — 3 محاولات فاشلة متتالية فقط = تنظيف
    const stuckCount = parseInt(localStorage.getItem('app_stuck_count') || '0', 10);

    if (stuckCount >= 3) {
      supabase.auth.signOut().catch(() => {}).finally(() => {
        storage.clearAllAppData();
        localStorage.setItem("app_version", APP_VERSION);
        localStorage.setItem('app_stuck_count', '0');
        // ✅ علامة تُسجَّل بعد المسح (تنجو منه) لنعرف كم مستخدم يصطدم بهذا المسار
        localStorage.setItem('aou_stuck_recovered', new Date().toISOString());
        window.location.reload();
      });
      return;
    }

    // الـ counter يزيد فقط لو init() علق (لم يصل لـ finally). الـ finally يصفّره دائماً.
    localStorage.setItem('app_stuck_count', String(stuckCount + 1));

    // ✅ telemetry: لو وصلنا هنا بعد تعافٍ من حالة عالقة، سجّل الحدث مرة واحدة
    try {
      const recoveredAt = localStorage.getItem('aou_stuck_recovered');
      if (recoveredAt) {
        localStorage.removeItem('aou_stuck_recovered');
        reportEvent(`app_stuck_recovery (was stuck at ${recoveredAt})`);
      }
    } catch { /* تجاهل */ }

    const init = async () => {
      let didFinish = false;

      // ✅ Fail-safe timeout — لو أي await علق، نفتح الـ UI بعد 10 ثواني بدون انتظار
      //    (مرفوع من 6 → 10 لدعم 3G/شبكات بطيئة. الـ _syncSecondaryData يكمل في الخلفية.)
      const timeout = setTimeout(() => {
        if (!didFinish) {
          console.warn('Init timeout — forcing UI render');
          setIsLoading(false);
        }
      }, 10000);

      try {
        // 1. Always sync settings from Supabase (Publicly accessible branding)
        try {
          const syncedSettings = await storage.syncFromSupabase();
          if (syncedSettings) setSettings(syncedSettings);
        } catch (e) {
          console.error('Sync failed:', e);
        }

        // 2. Check current session for user profile
        // ✅ try-catch ضروري — لو getSession() فشلت بدونه، setIsLoading(false) لن يُنفذ أبداً
        try {
          const session = await supabaseService.getSession();
          if (session) {
            try {
              const profile = await supabaseService.getProfile(session.user.id);
              setUserState(profile);
              storage.setAuthUser(profile);
              // ✅ خط أساس لوقت بدء الجلسة (للمقارنة مع sessions_revoked_at). لا نُعيد ضبطه إن وُجد.
              if (!localStorage.getItem('aou_session_start')) {
                localStorage.setItem('aou_session_start', String(Date.now()));
              }
              // On mobile, localStorage may be wiped so _syncSecondaryData ran with
              // currentUser=null and skipped enrollments. Re-run it now that we know
              // the user identity. Bypasses the cache intentionally (secondary data only).
              const isAdmin = profile.role === 'admin' || profile.role === 'supervisor';
              storage._syncSecondaryData(profile, isAdmin).catch(e => console.error('Re-sync secondary data failed:', e));

              // ✅ Preload Dashboard chunk حسب دور المستخدم — انتقال فوري بعد init
              // بدلاً من lazy load + Suspense spinner عند أول دخول للـ /dashboard
              if (profile.role === 'student') {
                import('@/pages/student/Dashboard').catch(() => {});
              } else if (profile.role === 'admin') {
                import('@/pages/admin/Dashboard').catch(() => {});
              } else if (profile.role === 'supervisor') {
                import('@/pages/supervisor/Dashboard').catch(() => {});
              }
            } catch (e) {
              console.error('Failed to fetch profile on init', e);
            }
          }
        } catch (e) {
          console.error('getSession failed:', e);
        }

        // Update local state with latest settings (already synced above)
        setDataReady(storage.isInitialized);

        // ✅ initRealtime داخل init() بعد معرفة هوية المستخدم — يمنع Realtime للطلاب بالغلط
        try {
          storage.initRealtime();
        } catch (e) {
          console.error('Realtime init failed', e);
        }

      } finally {
        // ✅ هذا أهم شيء — ينفذ دائماً حتى لو فيه error أو timeout
        didFinish = true;
        clearTimeout(timeout);
        setIsLoading(false);
        localStorage.setItem('app_stuck_count', '0'); // الـ init نجح — صفّر العداد
      }
    };
    init();

    // 2. Listen for auth changes
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      // تم إزالة INITIAL_SESSION لمنع جلب البروفايل مرتين عند بداية فتح الموقع
      if (event === 'SIGNED_IN' && session) {
        try {
          const profile = await supabaseService.getProfile(session.user.id);
          setUserState(profile);
          storage.setAuthUser(profile);
          // ✅ تسجيل دخول جديد — اضبط خط أساس وقت الجلسة من جديد
          localStorage.setItem('aou_session_start', String(Date.now()));
          // ✅ Preload Dashboard فور SIGNED_IN — انتقال فوري بدلاً من lazy load
          if (profile.role === 'student') {
            import('@/pages/student/Dashboard').catch(() => {});
          } else if (profile.role === 'admin') {
            import('@/pages/admin/Dashboard').catch(() => {});
          } else if (profile.role === 'supervisor') {
            import('@/pages/supervisor/Dashboard').catch(() => {});
          }
        } catch (e) {
          console.error('Auth change profile fetch failed', e);
        }
      } else if (event === 'SIGNED_OUT') {
        const wasManual = sessionStorage.getItem('aou_manual_logout');
        sessionStorage.removeItem('aou_manual_logout');
        if (prevUserRef.current && !wasManual) {
          setSessionExpired(true);
          setTimeout(() => setSessionExpired(false), 6000);
        }
        prevUserRef.current = null;
        setUserState(null);
        storage.setAuthUser(null);
        storage.stopRealtime().catch(e => console.warn('stopRealtime on SIGNED_OUT failed:', e));
      }
    });

    const unsubscribeStorage = storage.subscribe(() => {
      setSettings(storage.getSettings());
      setDataReady(storage.isInitialized);
    });

    // ✅ إعادة التحقق من صلاحية الجلسة: حذف الحساب / إيقافه / تغيير رمزه → إخراج فوري
    const forceLogout = async (reason: 'deleted' | 'disabled' | 'revoked') => {
      try { sessionStorage.setItem('aou_manual_logout', '1'); } catch { }
      await supabase.auth.signOut().catch(() => { });
      storage.clearAllAppData();
      try { sessionStorage.setItem('aou_forced_logout', reason); } catch { }
      window.location.reload();
    };

    let lastValidate = 0;
    const validateSession = async () => {
      // ✅ throttle: استدعاء واحد على الأكثر كل 30ث (يمنع تكرار عند تبديل التبويبات)
      const now = Date.now();
      if (now - lastValidate < 30_000) return;
      lastValidate = now;
      let session: Awaited<ReturnType<typeof supabaseService.getSession>>;
      try { session = await supabaseService.getSession(); } catch { return; }
      if (!session) return; // غير مسجّل دخول أصلاً
      let profile: User | null = null;
      try {
        profile = await supabaseService.getProfile(session.user.id);
      } catch (e: any) {
        // ✅ نُخرج فقط عند تأكّد الحذف (الاستعلام نجح بلا صف).
        //    أخطاء الشبكة/الانقطاع المؤقتة تُتجاهَل لتفادي خروج خاطئ.
        if (e?.message === 'PROFILE_NOT_FOUND') return forceLogout('deleted');
        return;
      }
      if (!profile) return forceLogout('deleted');
      if (profile.isDisabled) return forceLogout('disabled');
      const revokedAt = profile.sessionsRevokedAt ? Date.parse(profile.sessionsRevokedAt) : 0;
      const sessionStart = parseInt(localStorage.getItem('aou_session_start') || '0', 10);
      // +5s هامش لانحراف ساعة الخادم عن الجهاز
      if (revokedAt && sessionStart && revokedAt > sessionStart + 5000) {
        return forceLogout('revoked');
      }
    };

    const validateIv = setInterval(validateSession, 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') validateSession(); };
    document.addEventListener('visibilitychange', onVisible);
    const initialValidate = setTimeout(validateSession, 3000);

    const handleSessionExpired = () => {
      setSessionExpired(true);
      setUserState(null);
      storage.setAuthUser(null);
      setTimeout(() => setSessionExpired(false), 6000);
    };
    window.addEventListener('aou:session-expired', handleSessionExpired);

    return () => {
      subscription.unsubscribe();
      unsubscribeStorage();
      window.removeEventListener('aou:session-expired', handleSessionExpired);
      clearInterval(validateIv);
      clearTimeout(initialValidate);
      document.removeEventListener('visibilitychange', onVisible);
      storage.stopRealtime().catch(() => {});
    };
  }, []);


  useEffect(() => {
    const root = document.documentElement;
    // تحديد أي ثيم نستخدمه بناءً على الوضع الحالي
    const currentTheme = isDarkMode ? (settings.darkTheme || settings.theme) : settings.theme;

    root.style.setProperty('--background', currentTheme.background);
    root.style.setProperty('--card-bg', currentTheme.cardBg);
    root.style.setProperty('--text-primary', currentTheme.textPrimary);
    root.style.setProperty('--text-secondary', currentTheme.textSecondary);
    root.style.setProperty('--border-color', currentTheme.borderColor);
    root.style.setProperty('--primary', currentTheme.primary);
    root.style.setProperty('--secondary', currentTheme.secondary);
    root.style.setProperty('--accent', currentTheme.accent);

    // Add/remove 'dark' class so html.dark CSS rules apply
    if (isDarkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }

    localStorage.setItem('aou_dark_mode', isDarkMode.toString());
  }, [isDarkMode, settings.theme, settings.darkTheme]);

  const toggleDarkMode = () => setIsDarkMode(!isDarkMode);

  const setUser = (u: User | null) => {
    storage.setAuthUser(u);
    setUserState(u);
    prevUserRef.current = u;
  };

  useEffect(() => {
    if (!user) return;
    const prefetch = () => {
      if (user.role === 'student') {
        import('@/pages/student/MyCourses').catch(() => {});
        import('@/pages/student/Assignments').catch(() => {});
        import('@/pages/student/Exams').catch(() => {});
      } else if (user.role === 'admin') {
        import('@/pages/admin/Students').catch(() => {});
        import('@/pages/admin/Courses').catch(() => {});
        import('@/pages/admin/Enrollments').catch(() => {});
      }
    };
    if ('requestIdleCallback' in window) {
      (window as any).requestIdleCallback(prefetch);
    } else {
      setTimeout(prefetch, 2000);
    }
  }, [user?.role]);

  const setLang = (l: Language) => {
    storage.setLanguage(l);
    setLangState(l);
    document.documentElement.dir = TRANSLATIONS[l].dir;
    document.documentElement.lang = l.toLowerCase();
  };

  const updateSettings = (newSettings: SiteSettings) => {
    storage.setSettings(newSettings);
    setSettings(newSettings);
  };

  const translate = (obj: any, field: string) => {
    if (!obj) return '';
    const localizedField = `${field}_${lang.toLowerCase()}`;
    return obj[localizedField] || obj[field] || '';
  };

  useEffect(() => {
    document.documentElement.dir = t.dir;
    document.documentElement.lang = lang.toLowerCase();
  }, [lang, t.dir]);

  if (isLoading) {
    return (
      <div className="fixed inset-0 flex items-center justify-center bg-[var(--background)] z-[9999]">
        {/* Ambient gold glow behind logo */}
        <div className="absolute w-64 h-64 rounded-full bg-[var(--primary)] opacity-[0.06] blur-3xl pointer-events-none" />
        <div className="flex flex-col items-center gap-6 relative">
          {(settings.branding.logo || settings.branding.logoBase64) ? (
            <img src={settings.branding.logo || settings.branding.logoBase64} alt="Logo" className="h-16 w-auto object-contain animate-pulse" />
          ) : (
            <div className="w-16 h-16 bg-gold-gradient rounded-3xl flex items-center justify-center text-white font-bold text-3xl shadow-glow animate-pulse">
              A
            </div>
          )}
          <div className="flex flex-col items-center gap-2">
            <div className="w-24 h-[2px] bg-[var(--border-color)] rounded-full overflow-hidden">
              <div className="h-full bg-[var(--primary)] rounded-full animate-[loading_1.5s_infinite_linear]"></div>
            </div>
            <p className="text-[9px] font-black uppercase tracking-[0.3em] text-[var(--text-secondary)] animate-pulse mt-2">
              {lang === 'AR' ? 'جاري التحميل...' : 'Loading Portal...'}
            </p>
          </div>
        </div>
        <style>{`
          @keyframes loading {
            0% { transform: translateX(-100%); }
            100% { transform: translateX(200%); }
          }
        `}</style>
      </div>
    );
  }

  const isMaintenanceBlocked = settings.isMaintenanceMode && user?.role !== 'admin';
  // Allow only unauthenticated users to see the login page during maintenance
  const isLoginPage = !user && window.location.hash.includes('/auth/login');

  return (
    <ErrorBoundary lang={lang}>
    <OfflineIndicator lang={lang} />
    {sessionExpired && (
      <div style={{
        position: 'fixed', top: 0, left: 0, right: 0, zIndex: 99998,
        background: '#f59e0b', color: '#1a1410', padding: '10px 16px',
        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
        fontSize: '12px', fontWeight: 800, letterSpacing: '0.05em', textTransform: 'uppercase',
        direction: lang === 'AR' ? 'rtl' : 'ltr',
      }}>
        {lang === 'AR' ? 'انتهت جلستك — يرجى تسجيل الدخول مرة أخرى' : 'Session expired — please log in again'}
        <button onClick={() => setSessionExpired(false)} style={{ marginInlineStart: '12px', background: 'rgba(0,0,0,0.15)', border: 'none', color: 'inherit', borderRadius: '4px', padding: '2px 8px', cursor: 'pointer', fontWeight: 900, fontSize: '11px' }}>✕</button>
      </div>
    )}
    <AppContext.Provider value={{
      user, setUser, lang, setLang, t, settings, updateSettings, translate,
      isDarkMode, toggleDarkMode, dataReady
    }}>
      {isMaintenanceBlocked && !isLoginPage ? (
        <MaintenancePage settings={settings} lang={lang} />
      ) : (
        <Router>
          <Routes>
            {/* Auth routes — eagerly loaded, no Suspense needed */}
            <Route path="/auth/login" element={!user ? <LoginPage /> : <Navigate to={defaultRouteForUser(user)} />} />
            <Route path="/auth/signup" element={!user ? <SignupPage /> : <Navigate to={defaultRouteForUser(user)} />} />

            {/* All authenticated routes — wrapped in Suspense for lazy loading */}
            <Route element={
              <Suspense fallback={<PageSkeleton />}>
                {user ? <MainLayout /> : <Navigate to="/auth/login" />}
              </Suspense>
            }>
              {/* Student Routes */}
              <Route path="/student/dashboard" element={<StudentDashboard />} />
              <Route path="/student/registration" element={<StudentRegistration />} />
              <Route path="/student/my-courses" element={<StudentMyCourses />} />
              <Route path="/student/timetable" element={<StudentTimetable />} />
              <Route path="/student/profile" element={<StudentProfile />} />
              <Route path="/student/attendance" element={<StudentAttendance />} />
              <Route path="/student/assignments" element={<StudentAssignments />} />
              <Route path="/student/assignments/:courseId" element={<StudentAssignmentSubmission />} />
              <Route path="/student/exams" element={<StudentExams />} />
              <Route path="/student/transcript" element={<StudentTranscript />} />
              <Route path="/student/requests" element={<StudentRequests />} />
              <Route path="/student/calendar" element={<StudentCalendar />} />
              <Route path="/student/messages" element={<StudentMessages />} />

              {/* Admin Routes */}
              <Route path="/admin/dashboard" element={<AdminDashboard />} />
              <Route path="/admin/courses" element={<AdminCourses />} />
              <Route path="/admin/students" element={<AdminStudents />} />
              <Route path="/admin/enrollments" element={<AdminEnrollments />} />
              <Route path="/admin/attendance" element={<AdminAttendance />} />
              <Route path="/admin/supervisors" element={<AdminSupervisors />} />
              <Route path="/admin/assignments" element={<AdminAssignments />} />
              <Route path="/admin/grading" element={<AdminGrading />} />
              <Route path="/admin/export" element={<AdminExport />} />
              <Route path="/admin/site-settings" element={<AdminSiteSettings />} />
              <Route path="/admin/exams" element={<AdminExams />} />
              <Route path="/admin/transcripts" element={<AdminTranscripts />} />
              <Route path="/admin/admins" element={<AdminManagement />} />
              <Route path="/admin/change-password" element={<ChangePassword />} />
              <Route path="/admin/audit-log" element={<AdminAuditLog />} />
              <Route path="/admin/registry" element={<UniversityIdRegistry />} />
              <Route path="/admin/requests" element={<AdminRequests />} />
              <Route path="/admin/appeals" element={<AdminAppeals />} />
              <Route path="/admin/waitlist" element={<AdminWaitlist />} />
              <Route path="/admin/calendar" element={<AdminCalendar />} />
              <Route path="/admin/notifications" element={<AdminNotifications />} />
              <Route path="/admin/messages" element={<AdminMessages />} />
              <Route path="/notifications" element={<NotificationsInbox />} />

              {/* Supervisor Routes */}
              <Route path="/supervisor/dashboard" element={<SupervisorDashboard />} />
              <Route path="/supervisor/attendance" element={<AdminAttendance />} />
              <Route path="/supervisor/assignments" element={<AdminAssignments />} />
              <Route path="/supervisor/grading" element={<AdminGrading />} />
            </Route>

            <Route path="*" element={<Navigate to="/auth/login" />} />
          </Routes>
        </Router>
      )}
    </AppContext.Provider>
    </ErrorBoundary>
  );
};

export default App;
