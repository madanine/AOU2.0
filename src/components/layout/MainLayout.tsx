import React, { useState, useEffect } from 'react';
import { Outlet, Link, useNavigate, useLocation, Navigate } from 'react-router-dom';
import { storage } from '@/lib/storage';
import { supabaseService } from '@/lib/supabaseService';
import { markManualLogout } from '@/lib/supabase';
import { useApp } from '@/App';
import { Language } from '@/types';
import { canAccessPath, canManageAdmins, defaultRouteForUser } from '@/lib/accessControl';
import {
  LayoutDashboard,
  BookOpen,
  Users,
  FileSpreadsheet,
  Settings,
  LogOut,
  User as UserIcon,
  Library,
  GraduationCap,
  Menu,
  X,
  Calendar,
  ShieldCheck,
  CheckSquare,
  History,
  Lock,
  Key,
  ClipboardList,
  GraduationCap as GradIcon,
  Sun,
  Moon,
  FileEdit,
  ScrollText,
  Bell,
  BellOff,
  Inbox,
  Scale,
  Hourglass,
  MessageSquare
} from 'lucide-react';

const MainLayout: React.FC = () => {
  const { user, setUser, lang, setLang, t, settings, isDarkMode, toggleDarkMode } = useApp();
  const navigate = useNavigate();
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushLoading, setPushLoading] = useState(false);
  const [unreadNotifs, setUnreadNotifs] = useState(0);

  const isRtl = lang === 'AR';

  useEffect(() => {
    import('@/lib/pushNotifications').then(({ isSubscribed }) => {
      isSubscribed().then(setPushEnabled);
    });
  }, []);

  // ✅ عدّاد الإشعارات غير المقروءة — يُحدَّث عند التنقل وكل دقيقتين
  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    const refresh = () => {
      supabaseService.getUnreadNotificationCount(user.id!)
        .then(c => { if (!cancelled) setUnreadNotifs(c); })
        .catch(() => {});
    };
    refresh();
    const iv = setInterval(refresh, 120_000);
    // ✅ تحديث فوري عند قراءة إشعارات (يُطلَق من صفحة الإشعارات)
    const onRead = () => refresh();
    window.addEventListener('notifications-read', onRead);
    return () => { cancelled = true; clearInterval(iv); window.removeEventListener('notifications-read', onRead); };
  }, [user?.id, location.pathname]);

  const togglePush = async () => {
    if (pushLoading || !user) return;
    setPushLoading(true);
    try {
      const { subscribeToPush, unsubscribeFromPush, isPushSupported } = await import('@/lib/pushNotifications');
      if (!isPushSupported()) return;
      if (pushEnabled) {
        await unsubscribeFromPush(user.id);
        setPushEnabled(false);
      } else {
        const ok = await subscribeToPush(user.id);
        setPushEnabled(ok);
      }
    } catch (e) {
      console.error('Push toggle failed:', e);
    } finally {
      setPushLoading(false);
    }
  };

  useEffect(() => {
    if (sidebarOpen) {
      document.body.classList.add('sidebar-open');
    } else {
      document.body.classList.remove('sidebar-open');
    }
    return () => {
      document.body.classList.remove('sidebar-open');
    };
  }, [sidebarOpen]);

  const handleLogout = async () => {
    // ✅ تنظيف Realtime channel قبل أي شيء — يمنع memory leak
    try {
      await storage.stopRealtime();
    } catch (e) {
      console.warn('stopRealtime failed during logout:', e);
    }
    try {
      markManualLogout();
      await supabaseService.signOut();
    } catch (e) {
      console.warn('Supabase signOut failed, continuing cleanup:', e);
    }
    storage.clearAllAppData();
    window.location.reload();
  };

  const getMenuItems = () => {
    if (user?.role === 'admin') {
      const items = [
        { label: t.dashboard, path: '/admin/dashboard', icon: LayoutDashboard, key: 'dashboard' },
        { label: t.courses, path: '/admin/courses', icon: BookOpen, key: 'courses' },
        { label: t.assignments, path: '/admin/assignments', icon: ClipboardList, key: 'assignments' },
        { label: t.grading, path: '/admin/grading', icon: GradIcon, key: 'grading' },
        { label: lang === 'AR' ? 'الحضور والمشاركة' : 'Attendance & Participation', path: '/admin/attendance', icon: CheckSquare, key: 'attendance' },
        { label: lang === 'AR' ? 'المشرفين' : 'Supervisors', path: '/admin/supervisors', icon: ShieldCheck, key: 'supervisors' },
        { label: t.students, path: '/admin/students', icon: Users, key: 'students' },
        { label: t.enrollments, path: '/admin/enrollments', icon: Library, key: 'enrollments' },
        { label: t.export, path: '/admin/export', icon: FileSpreadsheet, key: 'exportData' },
        { label: t.settings, path: '/admin/site-settings', icon: Settings, key: 'siteSettings' },
        { label: lang === 'AR' ? 'الامتحانات' : 'Exams', path: '/admin/exams', icon: FileEdit, key: 'exams' },
        { label: lang === 'AR' ? 'السجلات الأكاديمية' : 'Transcripts', path: '/admin/transcripts', icon: ScrollText, key: 'transcripts' },
      ];

      const filtered = items.filter(item => canAccessPath(user, item.path));

      if (canAccessPath(user, '/admin/waitlist')) {
        filtered.push({ label: lang === 'AR' ? 'قائمة الانتظار' : 'Waitlist', path: '/admin/waitlist', icon: Hourglass, key: 'waitlist' });
      }
      if (canAccessPath(user, '/admin/requests')) {
        filtered.push({ label: lang === 'AR' ? 'طلبات الطلاب' : 'Student Requests', path: '/admin/requests', icon: Inbox, key: 'requests' });
      }
      if (canAccessPath(user, '/admin/appeals')) {
        filtered.push({ label: lang === 'AR' ? 'اعتراضات الدرجات' : 'Grade Appeals', path: '/admin/appeals', icon: Scale, key: 'appeals' });
      }
      if (canAccessPath(user, '/admin/calendar')) {
        filtered.push({ label: lang === 'AR' ? 'إدارة التقويم' : 'Calendar', path: '/admin/calendar', icon: Calendar, key: 'calendar' });
      }
      if (canAccessPath(user, '/admin/notifications')) {
        filtered.push({ label: lang === 'AR' ? 'إرسال إشعارات' : 'Send Notifications', path: '/admin/notifications', icon: Bell, key: 'notifications' });
      }
      filtered.push({ label: lang === 'AR' ? 'صندوق الإشعارات' : 'Notification Inbox', path: '/notifications', icon: Inbox, key: 'notifInbox' });
      if (canAccessPath(user, '/admin/messages')) {
        filtered.push({ label: lang === 'AR' ? 'الرسائل الواردة' : 'Messages', path: '/admin/messages', icon: MessageSquare, key: 'messages' });
      }

      if (canAccessPath(user, '/admin/registry')) {
        filtered.push({ label: t.universityIdRegistry, path: '/admin/registry', icon: FileSpreadsheet, key: 'registry' });
      }

      if (canManageAdmins(user)) {
        filtered.push({ label: lang === 'AR' ? 'إدارة المسؤولين' : 'Admin Management', path: '/admin/admins', icon: Lock, key: 'adminManagement' });
      }
      if (canAccessPath(user, '/admin/audit-log')) {
        filtered.push({ label: lang === 'AR' ? 'سجل المراقبة' : 'Audit Log', path: '/admin/audit-log', icon: ScrollText, key: 'auditLog' });
      }
      filtered.push({ label: lang === 'AR' ? 'تغيير كلمة المرور' : 'Change Password', path: '/admin/change-password', icon: Key, key: 'changePassword' });

      return filtered;
    }
    if (user?.role === 'supervisor') {
      const perms = user.supervisorPermissions || { attendance: true, assignments: false, grading: false };
      const items = [];

      if (perms.attendance) {
        items.push({ label: lang === 'AR' ? 'الحضور والمشاركة' : 'Attendance & Participation', path: '/supervisor/attendance', icon: CheckSquare, key: 'attendance' });
      }
      if (perms.assignments) {
        items.push({ label: t.assignments, path: '/supervisor/assignments', icon: ClipboardList, key: 'assignments' });
      }
      if (perms.grading) {
        items.push({ label: t.grading, path: '/supervisor/grading', icon: GradIcon, key: 'grading' });
      }

      items.unshift({ label: t.dashboard, path: '/supervisor/dashboard', icon: LayoutDashboard, key: 'dashboard' });
      items.push({ label: lang === 'AR' ? 'الإشعارات' : 'Notifications', path: '/notifications', icon: Bell, key: 'notifInbox' });

      return items;
    }
    return [
      { label: t.dashboard, path: '/student/dashboard', icon: LayoutDashboard, key: 'dashboard' },
      { label: t.registration, path: '/student/registration', icon: GraduationCap, key: 'registration' },
      { label: t.myCourses, path: '/student/my-courses', icon: BookOpen, key: 'myCourses' },
      { label: t.assignments, path: '/student/assignments', icon: ClipboardList, key: 'assignments' },
      { label: lang === 'AR' ? 'سجل الحضور والمشاركة' : 'Attendance History', path: '/student/attendance', icon: History, key: 'attendance' },
      { label: t.myTimetable, path: '/student/timetable', icon: Calendar, key: 'timetable' },
      { label: lang === 'AR' ? 'الامتحانات' : 'Exams', path: '/student/exams', icon: FileEdit, key: 'exams' },
      { label: lang === 'AR' ? 'كشف الدرجات' : 'Transcript', path: '/student/transcript', icon: ScrollText, key: 'transcript' },
      { label: lang === 'AR' ? 'التقويم الأكاديمي' : 'Calendar', path: '/student/calendar', icon: Calendar, key: 'calendar' },
      { label: lang === 'AR' ? 'الإشعارات' : 'Notifications', path: '/notifications', icon: Bell, key: 'notifInbox' },
      { label: lang === 'AR' ? 'طلباتي' : 'My Requests', path: '/student/requests', icon: Inbox, key: 'requests' },
      { label: lang === 'AR' ? 'الرسائل' : 'Messages', path: '/student/messages', icon: MessageSquare, key: 'messages' },
      { label: t.profile, path: '/student/profile', icon: UserIcon, key: 'profile' },
    ];
  };

  const menuItems = getMenuItems();

  const isAuthorized = () => {
    return canAccessPath(user, location.pathname);
  };

  if (!isAuthorized()) {
    return <Navigate to={defaultRouteForUser(user)} replace />;
  }

  const closeSidebar = () => setSidebarOpen(false);

  return (
    <div className="app-shell flex flex-col md:flex-row relative bg-background" style={{ height: "100dvh", overflow: "hidden" }}>
      {/* Mobile Header */}
      <div className="mobile-topbar md:hidden flex items-center justify-between p-4 border-b border-border sticky top-0 z-50 shadow-sm bg-card">
        <div className="flex items-center gap-2">
          {(settings.branding.logo || settings.branding.logoBase64) ? (
            <img src={settings.branding.logo || settings.branding.logoBase64} alt="Logo" className="h-10 w-auto object-contain" />
          ) : (
            <div className="w-8 h-8 rounded-lg flex items-center justify-center text-white font-bold bg-gold-gradient">A</div>
          )}
          <div className="flex flex-col">
            <span className="font-bold text-[10px] tracking-tight leading-none text-text-primary">
              {isRtl ? settings.branding.siteNameAr : settings.branding.siteNameEn}
            </span>
            <span className="text-xs font-bold opacity-70 text-text-primary">{t.regionalCenter}</span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to="/notifications"
            className="relative p-2 rounded-lg transition-colors hover:bg-black/5 dark:hover:bg-white/5 text-text-secondary"
            title={isRtl ? 'الإشعارات' : 'Notifications'}
          >
            <Inbox size={20} />
            {unreadNotifs > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 bg-red-500 text-white text-[9px] font-black rounded-full flex items-center justify-center">{unreadNotifs > 9 ? '9+' : unreadNotifs}</span>
            )}
          </Link>
          <button
            onClick={togglePush}
            disabled={pushLoading}
            className="p-2 rounded-lg transition-colors hover:bg-black/5 dark:hover:bg-white/5 text-text-secondary"
            title={pushEnabled ? (isRtl ? 'إيقاف إشعارات الجهاز' : 'Disable push') : (isRtl ? 'تفعيل إشعارات الجهاز' : 'Enable push')}
          >
            {pushEnabled ? <Bell size={20} className="text-primary" /> : <BellOff size={20} />}
          </button>
          <button
            onClick={toggleDarkMode}
            className="p-2 rounded-lg transition-colors hover:bg-black/5 dark:hover:bg-white/5 text-text-secondary"
          >
            {isDarkMode ? <Sun size={20} /> : <Moon size={20} />}
          </button>
          <button
            onClick={() => setSidebarOpen(!sidebarOpen)}
            className="p-2 rounded-lg transition-colors hover:bg-black/5 dark:hover:bg-white/5 text-text-secondary"
          >
            {sidebarOpen ? <X size={24} /> : <Menu size={24} />}
          </button>
        </div>
      </div>

      {/* Sidebar */}
      <aside className={`
        mobile-sidebar fixed inset-y-0 z-50 w-72 border-r border-border bg-card transition-transform duration-300 ease-in-out
        md:relative md:translate-x-0 md:z-auto md:flex md:w-64
        ${isRtl ? 'right-0' : 'left-0'}
        ${isRtl ? (sidebarOpen ? 'translate-x-0' : 'translate-x-full') : (sidebarOpen ? 'translate-x-0' : '-translate-x-full')}
      `}>
        <div className="h-full flex flex-col p-6 w-full">
          <div className="flex items-center justify-between mb-10">
            <div className="flex items-center gap-3">
              {(settings.branding.logo || settings.branding.logoBase64) ? (
                <img src={settings.branding.logo || settings.branding.logoBase64} alt="Logo" className="h-12 w-auto object-contain" />
              ) : (
                <div className="w-10 h-10 rounded-xl flex items-center justify-center text-white font-bold text-xl shadow-lg bg-gold-gradient">A</div>
              )}
              <div className="flex flex-col">
                <h1 className="font-bold text-sm leading-tight max-w-[140px] text-text-primary">
                  {isRtl ? settings.branding.siteNameAr : settings.branding.siteNameEn}
                </h1>
                <p className="text-xs font-bold opacity-60 text-text-primary">{t.regionalCenter}</p>
              </div>
            </div>
          </div>

          <nav className="flex-1 space-y-1.5 overflow-y-auto custom-scrollbar">
            {menuItems.map((item) => {
              const Icon = item.icon;
              const isActive = location.pathname === item.path || (item.path !== '/' && location.pathname.startsWith(item.path));
              return (
                <Link
                  key={item.path}
                  to={item.path}
                  onClick={closeSidebar}
                  className={`flex items-center gap-3 px-4 py-3 rounded-xl transition-all font-semibold ${isActive
                    ? 'bg-gold-gradient text-white shadow-premium'
                    : 'text-text-secondary hover:bg-black/5 dark:hover:bg-white/5 hover:text-primary'
                    }`}
                >
                  <Icon size={20} />
                  <span className="text-xs uppercase tracking-widest">{item.label}</span>
                  {item.key === 'notifInbox' && unreadNotifs > 0 && (
                    <span className={`${isRtl ? 'mr-auto' : 'ml-auto'} min-w-[18px] h-[18px] px-1 text-[9px] font-black rounded-full flex items-center justify-center ${isActive ? 'bg-white text-red-500' : 'bg-red-500 text-white'}`}>
                      {unreadNotifs > 9 ? '9+' : unreadNotifs}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>

          <div className="mt-auto pt-6 border-t border-border space-y-4">
            {/* Language Switcher */}
            <div className="flex justify-center gap-4 py-4 border-b border-border items-center">
              {(['AR', 'EN'] as Language[]).map(l => (
                <button
                  key={l}
                  onClick={() => setLang(l)}
                  className={`text-[10px] font-black tracking-widest transition-all p-1 rounded-md hover:bg-black/5 dark:hover:bg-white/5 ${lang === l ? 'text-primary' : 'text-text-secondary'}`}
                >
                  {l}
                </button>
              ))}
              <div className="w-px h-4 bg-border mx-1"></div>
              <button
                onClick={toggleDarkMode}
                className="p-1 rounded-lg transition-colors hover:bg-black/5 dark:hover:bg-white/5 text-text-secondary"
                title={isDarkMode ? 'Light Mode' : 'Dark Mode'}
              >
                {isDarkMode ? <Sun size={16} /> : <Moon size={16} />}
              </button>
            </div>

            {/* زر إعادة تهيئة البيانات — للمستخدمين الذين يواجهون مشاكل على Android */}
            <button
              onClick={() => { storage.clearAllAppData(); window.location.reload(); }}
              className="w-full mb-2 px-3 py-2 rounded-xl border border-border text-text-secondary hover:text-primary hover:border-primary hover:bg-primary/5 transition-all text-[10px] font-black uppercase tracking-widest flex items-center justify-center gap-2"
              title={lang === 'AR' ? 'إذا كان الموقع يعاني من مشاكل، اضغط هنا' : 'If the site has issues, tap here'}
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>
              {lang === 'AR' ? 'إعادة تهيئة' : 'Reset Data'}
            </button>

            <div className="flex items-center justify-between gap-3 mb-2">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-surface flex items-center justify-center text-text-secondary shadow-sm border border-border">
                  <UserIcon size={16} />
                </div>
                <div className="flex flex-col">
                  <span className="text-[10px] font-black text-text-primary truncate max-w-[100px]">{user?.fullName}</span>
                  <span className="text-[11px] font-bold text-text-secondary uppercase tracking-tighter">{user?.role}</span>
                </div>
              </div>
              <button
                onClick={handleLogout}
                className="p-2 text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 rounded-lg transition-all"
                title={t.logout}
              >
                <LogOut size={18} />
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 flex flex-col relative overflow-y-auto w-full bg-background">
        <div className="app-content flex-1 p-6 md:p-10 relative">
          <Outlet />
        </div>
      </main>

      {/* Mobile Sidebar Overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-black/50 backdrop-blur-sm z-40 md:hidden"
          onClick={closeSidebar}
        />
      )}
    </div>
  );
};

export default MainLayout;
