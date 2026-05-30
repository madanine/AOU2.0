import { supabase } from './supabase';

export type AuditAction =
  | 'delete_student'
  | 'delete_admin'
  | 'delete_supervisor'
  | 'reset_password'
  | 'change_grade'
  | 'bulk_grade'
  | 'auto_grade'
  | 'delete_submission'
  | 'create_admin'
  | 'edit_admin_permissions'
  | 'toggle_maintenance'
  | 'change_settings'
  | 'create_course'
  | 'edit_course'
  | 'delete_course'
  | 'toggle_registration'
  | 'enroll_student'
  | 'unenroll_student'
  | 'save_attendance'
  | 'create_assignment'
  | 'edit_assignment'
  | 'delete_assignment'
  | 'create_exam'
  | 'edit_exam'
  | 'publish_exam'
  | 'release_results'
  | 'delete_exam'
  | 'release_transcript'
  | 'unrelease_transcript'
  | 'add_university_id'
  | 'delete_university_id';

export async function logAudit(params: {
  adminId: string;
  adminName: string;
  action: AuditAction;
  targetType: string;
  targetId?: string;
  details?: Record<string, any>;
}) {
  try {
    await supabase.from('audit_log').insert({
      admin_id: params.adminId,
      admin_name: params.adminName,
      action: params.action,
      target_type: params.targetType,
      target_id: params.targetId || null,
      details: params.details || {},
    });
  } catch (e) {
    console.error('[AuditLog] Failed:', e);
  }
}
