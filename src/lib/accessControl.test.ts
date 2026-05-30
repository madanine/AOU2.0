import { describe, it, expect } from 'vitest';
import { canAccessPath, canManageAdmins, defaultRouteForUser } from '@/lib/accessControl';
import type { User } from '@/types';

const mk = (p: Partial<User>): User => ({
  id: 'u1',
  fullName: 'Test',
  universityId: '1000',
  role: 'student',
  ...p,
} as User);

const aouadmin = mk({ role: 'admin', universityId: 'aouadmin' });
const fullAdmin = mk({ role: 'admin', universityId: '9001', fullAccess: true });
const limitedAdmin = mk({ role: 'admin', universityId: '9002', fullAccess: false, permissions: { students: true } as any });
const student = mk({ role: 'student', universityId: '1234' });
const supervisor = mk({ role: 'supervisor', universityId: '8001', supervisorPermissions: { attendance: true, assignments: false, grading: false } as any });

describe('defaultRouteForUser', () => {
  it('routes by role', () => {
    expect(defaultRouteForUser(null)).toBe('/auth/login');
    expect(defaultRouteForUser(student)).toBe('/student/dashboard');
    expect(defaultRouteForUser(fullAdmin)).toBe('/admin/dashboard');
    expect(defaultRouteForUser(supervisor)).toBe('/supervisor/dashboard');
  });
});

describe('canAccessPath — denies unauthorized', () => {
  it('null user can access nothing', () => {
    expect(canAccessPath(null, '/student/dashboard')).toBe(false);
    expect(canAccessPath(null, '/admin/students')).toBe(false);
  });

  it('student cannot reach admin pages', () => {
    expect(canAccessPath(student, '/admin/students')).toBe(false);
    expect(canAccessPath(student, '/admin/dashboard')).toBe(false);
  });

  it('admin cannot reach student pages', () => {
    expect(canAccessPath(fullAdmin, '/student/dashboard')).toBe(false);
  });

  it('limited admin without a permission is denied that page', () => {
    expect(canAccessPath(limitedAdmin, '/admin/courses')).toBe(false);
    expect(canAccessPath(limitedAdmin, '/admin/students')).toBe(true); // له صلاحية students
  });

  it('supervisor blocked from pages without the matching permission', () => {
    expect(canAccessPath(supervisor, '/supervisor/grading')).toBe(false);
    expect(canAccessPath(supervisor, '/supervisor/attendance')).toBe(true);
  });
});

describe('canAccessPath — allows authorized', () => {
  it('any authenticated user can open notifications', () => {
    expect(canAccessPath(student, '/notifications')).toBe(true);
    expect(canAccessPath(fullAdmin, '/notifications')).toBe(true);
  });

  it('student can open own pages', () => {
    expect(canAccessPath(student, '/student/dashboard')).toBe(true);
    expect(canAccessPath(student, '/student/exams')).toBe(true);
  });

  it('aouadmin can open every admin page', () => {
    expect(canAccessPath(aouadmin, '/admin/students')).toBe(true);
    expect(canAccessPath(aouadmin, '/admin/registry')).toBe(true);
    expect(canAccessPath(aouadmin, '/admin/admins')).toBe(true);
    expect(canAccessPath(aouadmin, '/admin/audit-log')).toBe(true);
  });

  it('full-access admin can open the dashboard and managed pages', () => {
    expect(canAccessPath(fullAdmin, '/admin/dashboard')).toBe(true);
    expect(canAccessPath(fullAdmin, '/admin/courses')).toBe(true);
  });
});

describe('canManageAdmins', () => {
  it('only aouadmin or admins with the right permission', () => {
    expect(canManageAdmins(null)).toBe(false);
    expect(canManageAdmins(student)).toBe(false);
    expect(canManageAdmins(aouadmin)).toBe(true);
    expect(canManageAdmins(limitedAdmin)).toBe(false);
    expect(canManageAdmins(mk({ role: 'admin', universityId: '9003', permissions: { manageAdmins: true } as any }))).toBe(true);
  });
});
