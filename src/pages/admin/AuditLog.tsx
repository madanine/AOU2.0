import React, { useState, useEffect } from 'react';
import { useApp } from '@/App';
import { supabase } from '@/lib/supabase';
import { Loader2, Shield, Clock, Search, Filter, User, Trash2, Key, Edit3, AlertTriangle } from 'lucide-react';

interface AuditEntry {
  id: string;
  admin_id: string;
  admin_name: string;
  action: string;
  target_type: string;
  target_id: string | null;
  details: Record<string, any>;
  created_at: string;
}

const ACTION_LABELS: Record<string, { ar: string; en: string; icon: React.ReactNode; color: string }> = {
  delete_student: { ar: 'حذف طالب', en: 'Delete Student', icon: <Trash2 size={14} />, color: '#dc2626' },
  delete_admin: { ar: 'حذف مسؤول', en: 'Delete Admin', icon: <Trash2 size={14} />, color: '#dc2626' },
  delete_supervisor: { ar: 'حذف مشرف', en: 'Delete Supervisor', icon: <Trash2 size={14} />, color: '#dc2626' },
  delete_submission: { ar: 'حذف تسليم', en: 'Delete Submission', icon: <Trash2 size={14} />, color: '#dc2626' },
  delete_course: { ar: 'حذف مقرر', en: 'Delete Course', icon: <Trash2 size={14} />, color: '#dc2626' },
  delete_assignment: { ar: 'حذف واجب', en: 'Delete Assignment', icon: <Trash2 size={14} />, color: '#dc2626' },
  delete_exam: { ar: 'حذف امتحان', en: 'Delete Exam', icon: <Trash2 size={14} />, color: '#dc2626' },
  delete_university_id: { ar: 'حذف رقم جامعي', en: 'Delete University ID', icon: <Trash2 size={14} />, color: '#dc2626' },
  unenroll_student: { ar: 'إلغاء تسجيل', en: 'Unenroll Student', icon: <Trash2 size={14} />, color: '#dc2626' },
  reset_password: { ar: 'إعادة تعيين كلمة مرور', en: 'Reset Password', icon: <Key size={14} />, color: '#f59e0b' },
  toggle_maintenance: { ar: 'وضع الصيانة', en: 'Maintenance Mode', icon: <AlertTriangle size={14} />, color: '#f59e0b' },
  change_settings: { ar: 'تعديل إعدادات', en: 'Change Settings', icon: <Shield size={14} />, color: '#f59e0b' },
  change_grade: { ar: 'تعديل درجة', en: 'Change Grade', icon: <Edit3 size={14} />, color: '#2563eb' },
  bulk_grade: { ar: 'تقييم جماعي', en: 'Bulk Grade', icon: <Edit3 size={14} />, color: '#2563eb' },
  auto_grade: { ar: 'تقييم تلقائي', en: 'Auto Grade', icon: <Edit3 size={14} />, color: '#2563eb' },
  edit_course: { ar: 'تعديل مقرر', en: 'Edit Course', icon: <Edit3 size={14} />, color: '#2563eb' },
  edit_assignment: { ar: 'تعديل واجب', en: 'Edit Assignment', icon: <Edit3 size={14} />, color: '#2563eb' },
  edit_exam: { ar: 'تعديل امتحان', en: 'Edit Exam', icon: <Edit3 size={14} />, color: '#2563eb' },
  edit_admin_permissions: { ar: 'تعديل صلاحيات', en: 'Edit Permissions', icon: <Shield size={14} />, color: '#7c3aed' },
  toggle_registration: { ar: 'تبديل التسجيل', en: 'Toggle Registration', icon: <Shield size={14} />, color: '#7c3aed' },
  save_attendance: { ar: 'حفظ حضور', en: 'Save Attendance', icon: <Clock size={14} />, color: '#0891b2' },
  create_admin: { ar: 'إنشاء مسؤول', en: 'Create Admin', icon: <User size={14} />, color: '#16a34a' },
  create_course: { ar: 'إنشاء مقرر', en: 'Create Course', icon: <User size={14} />, color: '#16a34a' },
  create_assignment: { ar: 'إنشاء واجب', en: 'Create Assignment', icon: <User size={14} />, color: '#16a34a' },
  create_exam: { ar: 'إنشاء امتحان', en: 'Create Exam', icon: <User size={14} />, color: '#16a34a' },
  enroll_student: { ar: 'تسجيل طالب', en: 'Enroll Student', icon: <User size={14} />, color: '#16a34a' },
  add_university_id: { ar: 'إضافة رقم جامعي', en: 'Add University ID', icon: <User size={14} />, color: '#16a34a' },
  publish_exam: { ar: 'نشر امتحان', en: 'Publish Exam', icon: <Shield size={14} />, color: '#16a34a' },
  release_results: { ar: 'إصدار نتائج', en: 'Release Results', icon: <Shield size={14} />, color: '#16a34a' },
  release_transcript: { ar: 'إصدار كشف درجات', en: 'Release Transcript', icon: <Shield size={14} />, color: '#16a34a' },
  unrelease_transcript: { ar: 'سحب كشف درجات', en: 'Unrelease Transcript', icon: <Shield size={14} />, color: '#f59e0b' },
};

const AuditLog: React.FC = () => {
  const { user, lang } = useApp();
  const isAR = lang === 'AR';

  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filterAction, setFilterAction] = useState('');

  useEffect(() => {
    loadAuditLog();
  }, []);

  const loadAuditLog = async () => {
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from('audit_log')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(200);

      if (error) throw error;
      setEntries(data || []);
    } catch (e) {
      console.error('Failed to load audit log:', e);
    } finally {
      setLoading(false);
    }
  };

  const filtered = entries.filter(e => {
    if (filterAction && e.action !== filterAction) return false;
    if (search) {
      const q = search.toLowerCase();
      return (
        e.admin_name.toLowerCase().includes(q) ||
        e.action.toLowerCase().includes(q) ||
        (e.details?.studentName || '').toLowerCase().includes(q) ||
        (e.details?.targetName || '').toLowerCase().includes(q) ||
        (e.details?.newAdminName || '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  const formatTime = (iso: string) => {
    const d = new Date(iso);
    return d.toLocaleDateString(isAR ? 'ar-SA' : 'en-US', { year: 'numeric', month: 'short', day: 'numeric' })
      + ' ' + d.toLocaleTimeString(isAR ? 'ar-SA' : 'en-US', { hour: '2-digit', minute: '2-digit' });
  };

  const getActionInfo = (action: string) => ACTION_LABELS[action] || { ar: action, en: action, icon: <Shield size={14} />, color: '#6b7280' };

  const getTargetName = (e: AuditEntry) => {
    const d = e.details || {};
    return d.studentName || d.targetName || d.newAdminName || e.target_id?.slice(0, 8) || '-';
  };

  if (!user || user.role !== 'admin') return null;

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-20" dir={isAR ? 'rtl' : 'ltr'}>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black" style={{ color: 'var(--text-primary)' }}>
            {isAR ? 'سجل المراقبة' : 'Audit Log'}
          </h1>
          <p className="text-xs font-bold mt-1" style={{ color: 'var(--text-secondary)' }}>
            {isAR ? 'جميع الإجراءات الإدارية الحساسة' : 'All sensitive admin actions'}
          </p>
        </div>
        <button
          onClick={loadAuditLog}
          disabled={loading}
          className="px-4 py-2 rounded-xl border font-black text-xs uppercase tracking-widest transition-all hover:bg-surface"
          style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
        >
          {loading ? <Loader2 className="animate-spin" size={16} /> : (isAR ? 'تحديث' : 'Refresh')}
        </button>
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={isAR ? 'بحث بالاسم...' : 'Search by name...'}
            className="w-full pl-10 pr-4 py-3 rounded-xl border bg-transparent text-sm font-bold outline-none focus:ring-2 focus:ring-primary"
            style={{ borderColor: 'var(--border-color)', color: 'var(--text-primary)' }}
          />
        </div>
        <div className="relative">
          <Filter className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
          <select
            value={filterAction}
            onChange={e => setFilterAction(e.target.value)}
            className="pl-10 pr-8 py-3 rounded-xl border bg-transparent text-sm font-bold outline-none appearance-none focus:ring-2 focus:ring-primary"
            style={{ borderColor: 'var(--border-color)', color: 'var(--text-primary)', minWidth: 180 }}
          >
            <option value="">{isAR ? 'كل الإجراءات' : 'All Actions'}</option>
            {Object.entries(ACTION_LABELS).map(([key, val]) => (
              <option key={key} value={key}>{isAR ? val.ar : val.en}</option>
            ))}
          </select>
        </div>
      </div>

      {loading ? (
        <div className="flex justify-center py-20"><Loader2 className="animate-spin text-primary" size={32} /></div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-20">
          <Shield size={48} className="mx-auto mb-4 opacity-20" />
          <p className="font-black text-sm" style={{ color: 'var(--text-secondary)' }}>
            {isAR ? 'لا توجد سجلات' : 'No audit entries found'}
          </p>
        </div>
      ) : (
        <div className="bg-card rounded-2xl border overflow-hidden" style={{ borderColor: 'var(--border-color)' }}>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b" style={{ borderColor: 'var(--border-color)', background: 'var(--background)' }}>
                  <th className="px-4 py-3 text-start text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-secondary)' }}>{isAR ? 'الوقت' : 'Time'}</th>
                  <th className="px-4 py-3 text-start text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-secondary)' }}>{isAR ? 'المسؤول' : 'Admin'}</th>
                  <th className="px-4 py-3 text-start text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-secondary)' }}>{isAR ? 'الإجراء' : 'Action'}</th>
                  <th className="px-4 py-3 text-start text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-secondary)' }}>{isAR ? 'الهدف' : 'Target'}</th>
                  <th className="px-4 py-3 text-start text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-secondary)' }}>{isAR ? 'تفاصيل' : 'Details'}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(entry => {
                  const info = getActionInfo(entry.action);
                  return (
                    <tr key={entry.id} className="border-b last:border-0 hover:bg-surface/50 transition-colors" style={{ borderColor: 'var(--border-color)' }}>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2 text-xs font-bold" style={{ color: 'var(--text-secondary)' }}>
                          <Clock size={12} />
                          {formatTime(entry.created_at)}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span className="text-sm font-black" style={{ color: 'var(--text-primary)' }}>{entry.admin_name}</span>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-black"
                          style={{ background: info.color + '15', color: info.color }}
                        >
                          {info.icon}
                          {isAR ? info.ar : info.en}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>{getTargetName(entry)}</span>
                        <span className="block text-[10px] font-bold" style={{ color: 'var(--text-secondary)' }}>{entry.target_type}</span>
                      </td>
                      <td className="px-4 py-3">
                        {entry.details && Object.keys(entry.details).length > 0 && (
                          <details className="text-xs">
                            <summary className="cursor-pointer font-bold" style={{ color: 'var(--text-secondary)' }}>
                              {isAR ? 'عرض' : 'View'}
                            </summary>
                            <pre className="mt-1 p-2 rounded-lg text-[10px] overflow-auto max-w-xs" style={{ background: 'var(--background)', color: 'var(--text-secondary)' }}>
                              {JSON.stringify(entry.details, null, 2)}
                            </pre>
                          </details>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

export default AuditLog;
