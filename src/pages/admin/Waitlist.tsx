import React, { useState, useEffect, useMemo } from 'react';
import { useApp } from '@/App';
import { storage } from '@/lib/storage';
import { supabaseService } from '@/lib/supabaseService';
import { WaitlistEntry, Enrollment, User } from '@/types';
import { logAudit } from '@/lib/auditLog';
import { Search, Inbox, Loader2, Check, Trash2, Hourglass, Filter } from 'lucide-react';

const AdminWaitlist: React.FC = () => {
  const { user, lang, settings } = useApp();
  const isAR = lang === 'AR';
  const [entries, setEntries] = useState<WaitlistEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [courseFilter, setCourseFilter] = useState<'all' | string>('all');
  const [search, setSearch] = useState('');
  const [sortDesc, setSortDesc] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState('');

  const users = storage.getUsers();
  const courses = storage.getCourses();
  const userMap = useMemo(() => {
    const m: Record<string, User> = {};
    users.forEach(u => { m[u.id] = u; });
    return m;
  }, [users.length]);

  const load = async () => {
    setLoading(true);
    try {
      const data = await supabaseService.getWaitlistForAdmin();
      setEntries(data.map(e => {
        const u = userMap[e.studentId];
        return { ...e, studentName: u?.fullName, studentUniversityId: u?.universityId };
      }));
    } catch (e) { console.error('Load waitlist failed:', e); }
    setLoading(false);
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, []);

  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(''), 2500); };
  const courseName = (id: string) => {
    const c = courses.find(c => c.id === id);
    return c ? (isAR ? (c.title_ar || c.title) : c.title) : id;
  };

  const accept = async (e: WaitlistEntry) => {
    if (busyId) return;
    setBusyId(e.id);
    try {
      const enrollment: Enrollment = {
        id: crypto.randomUUID(),
        studentId: e.studentId,
        courseId: e.courseId,
        enrolledAt: new Date().toISOString(),
        semesterId: e.semesterId || settings.activeSemesterId || '',
      };
      await supabaseService.upsertEnrollment(enrollment);
      await supabaseService.setWaitlistStatus(e.id, 'accepted');
      if (user) logAudit({ adminId: user.id, adminName: user.fullName, action: 'enroll_student', targetType: 'student', targetId: e.studentId, details: { course: courseName(e.courseId), via: 'waitlist' } });
      flash(isAR ? 'تم قبول الطالب وتسجيله' : 'Student accepted and enrolled');
      await load();
    } catch (err) {
      console.error('Accept waitlist failed:', err);
      flash(isAR ? 'فشل القبول' : 'Failed to accept');
    } finally { setBusyId(null); }
  };

  const remove = async (e: WaitlistEntry) => {
    if (busyId) return;
    setBusyId(e.id);
    try {
      await supabaseService.setWaitlistStatus(e.id, 'removed');
      await load();
    } catch (err) { console.error(err); }
    finally { setBusyId(null); }
  };

  const courseIds = useMemo(() => Array.from(new Set(entries.map(e => e.courseId))), [entries]);

  const filtered = entries
    .filter(e => courseFilter === 'all' || e.courseId === courseFilter)
    .filter(e => {
      if (!search.trim()) return true;
      const u = userMap[e.studentId];
      const q = search.toLowerCase();
      return (u?.fullName || '').toLowerCase().includes(q) || (u?.universityId || '').toLowerCase().includes(q);
    })
    .sort((a, b) => sortDesc
      ? new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      : new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      {toast && (
        <div className="fixed top-24 left-1/2 -translate-x-1/2 z-[200] bg-success text-white px-4 py-2 rounded-xl shadow-lg text-xs font-black">{toast}</div>
      )}
      <div>
        <h1 className="text-3xl font-black tracking-tight text-text-primary">{isAR ? 'قائمة الانتظار' : 'Waitlist'}</h1>
        <p className="font-medium mt-1 text-text-secondary">{isAR ? 'قبول الطلاب يدويًا حسب الترتيب' : 'Manually accept students by order'}</p>
      </div>

      <div className="bg-card border border-border rounded-2xl p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary" size={16} />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder={isAR ? 'بحث بالاسم أو الرقم الجامعي' : 'Search name / ID'}
            className="w-full pl-9 pr-3 py-2.5 bg-surface border border-border rounded-xl outline-none text-sm font-bold text-text-primary" />
        </div>
        <select value={courseFilter} onChange={e => setCourseFilter(e.target.value)}
          className="px-3 py-2.5 bg-surface border border-border rounded-xl outline-none text-xs font-bold text-text-primary">
          <option value="all">{isAR ? 'كل المواد' : 'All courses'}</option>
          {courseIds.map(id => <option key={id} value={id}>{courseName(id)}</option>)}
        </select>
        <button onClick={() => setSortDesc(!sortDesc)} className="px-3 py-2.5 bg-surface border border-border rounded-xl text-xs font-bold text-text-secondary flex items-center gap-1">
          <Filter size={14} />{sortDesc ? (isAR ? 'الأحدث' : 'Newest') : (isAR ? 'الأقدم' : 'Oldest')}
        </button>
      </div>

      {loading ? (
        <div className="flex justify-center py-20 text-text-secondary"><Loader2 className="animate-spin" /></div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-20 text-text-secondary">
          <Inbox size={40} className="mx-auto mb-3 opacity-40" />
          <p className="font-bold text-sm">{isAR ? 'لا يوجد طلاب في قائمة الانتظار' : 'No students on waitlist'}</p>
        </div>
      ) : (
        <div className="grid gap-3">
          {filtered.map((e, idx) => (
            <div key={e.id} className="bg-card border border-border rounded-2xl p-4 shadow-sm flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-amber-500/10 text-amber-600 flex items-center justify-center font-black text-xs shrink-0">#{idx + 1}</div>
                <div className="min-w-0">
                  <p className="text-sm font-black text-text-primary truncate">{e.studentName} · {e.studentUniversityId}</p>
                  <p className="text-[11px] text-text-secondary font-bold flex items-center gap-1"><Hourglass size={11} />{courseName(e.courseId)}</p>
                </div>
              </div>
              <div className="flex gap-2">
                <button onClick={() => accept(e)} disabled={busyId === e.id}
                  className="px-4 py-2 bg-success text-white font-black rounded-xl text-[10px] uppercase tracking-widest flex items-center gap-1.5 disabled:opacity-50">
                  {busyId === e.id ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}{isAR ? 'قبول' : 'Accept'}
                </button>
                <button onClick={() => remove(e)} disabled={busyId === e.id}
                  className="px-4 py-2 bg-red-500/10 text-red-500 font-black rounded-xl text-[10px] uppercase tracking-widest flex items-center gap-1.5 disabled:opacity-50">
                  <Trash2 size={14} />{isAR ? 'إزالة' : 'Remove'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default AdminWaitlist;
