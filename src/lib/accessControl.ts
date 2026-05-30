import { User } from '@/types';

type AdminPermissionKey = keyof NonNullable<User['permissions']>;
type SupervisorPermissionKey = keyof NonNullable<User['supervisorPermissions']>;

const ADMIN_ROUTE_PERMISSIONS: Array<[string, AdminPermissionKey]> = [
  ['/admin/courses', 'courses'],
  ['/admin/students', 'students'],
  ['/admin/enrollments', 'enrollments'],
  ['/admin/attendance', 'attendance'],
  ['/admin/supervisors', 'supervisors'],
  ['/admin/assignments', 'assignments'],
  ['/admin/grading', 'grading'],
  ['/admin/export', 'exportData'],
  ['/admin/site-settings', 'siteSettings'],
  ['/admin/exams', 'exams'],
  ['/admin/transcripts', 'transcripts'],
  ['/admin/requests', 'requests'],
  ['/admin/appeals', 'appeals'],
  ['/admin/waitlist', 'enrollments'],
  ['/admin/calendar', 'calendar'],
  ['/admin/notifications', 'notifications'],
  ['/admin/messages', 'requests'],
];

const SUPERVISOR_ROUTE_PERMISSIONS: Array<[string, SupervisorPermissionKey]> = [
  ['/supervisor/attendance', 'attendance'],
  ['/supervisor/assignments', 'assignments'],
  ['/supervisor/grading', 'grading'],
];

const isAouAdmin = (user: User) => user.role === 'admin' && user.universityId === 'aouadmin';
const hasFullAdminAccess = (user: User) => user.role === 'admin' && (isAouAdmin(user) || user.fullAccess !== false);

const hasAdminPermission = (user: User, key: AdminPermissionKey) => {
  if (hasFullAdminAccess(user)) return true;
  return user.permissions?.[key] === true;
};

export const canManageAdmins = (user: User | null) => {
  if (!user || user.role !== 'admin') return false;
  if (isAouAdmin(user)) return true;
  const perms = user.permissions || ({} as NonNullable<User['permissions']>);
  return perms.createAdmin === true || perms.deleteAdmin === true || perms.manageAdmins === true;
};

export const defaultRouteForUser = (user: User | null) => {
  if (!user) return '/auth/login';
  if (user.role === 'admin') return '/admin/dashboard';
  if (user.role === 'supervisor') return '/supervisor/dashboard';
  return '/student/dashboard';
};

export const canAccessPath = (user: User | null, pathname: string) => {
  if (!user) return false;

  // صفحة الإشعارات متاحة لكل المستخدمين المصادقين
  if (pathname === '/notifications') return true;

  if (pathname.startsWith('/student')) {
    return user.role === 'student';
  }

  if (pathname.startsWith('/supervisor')) {
    if (user.role !== 'supervisor') return false;
    if (pathname === '/supervisor/dashboard') return true;
    const matched = SUPERVISOR_ROUTE_PERMISSIONS.find(([prefix]) => pathname.startsWith(prefix));
    if (!matched) return false;
    const perms = user.supervisorPermissions || { attendance: true, assignments: false, grading: false };
    return perms[matched[1]] === true;
  }

  if (pathname.startsWith('/admin')) {
    if (user.role !== 'admin') return false;
    if (pathname === '/admin/dashboard' || pathname === '/admin/change-password') return true;
    if (pathname === '/admin/registry') return hasFullAdminAccess(user) || user.canAccessRegistry === true;
    if (pathname === '/admin/admins') return canManageAdmins(user);
    if (pathname === '/admin/audit-log') return hasFullAdminAccess(user);

    const matched = ADMIN_ROUTE_PERMISSIONS.find(([prefix]) => pathname.startsWith(prefix));
    if (!matched) return false;
    return hasAdminPermission(user, matched[1]);
  }

  return false;
};
