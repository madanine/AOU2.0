import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '@/App';
import { storage } from '@/lib/storage';
import { supabaseService } from '@/lib/supabaseService';
import { AlertTriangle, X, ChevronLeft } from 'lucide-react';

interface Alert { key: string; text: string; path: string; critical?: boolean; }
const DISMISS_KEY = 'admin_alerts_dismissed';

const AdminAlerts: React.FC = () => {
  const { user, lang, settings } = useApp();
  const isAR = lang === 'AR';
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [dismissed, setDismissed] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem(DISMISS_KEY) || '[]'); } catch { return []; }
  });

  useEffect(() => {
    let cancelled = false;
    const compute = async () => {
      // لا تستعلم والتبويب مخفي — يوفّر egress للأدمن الذي يترك التبويب مفتوحاً
      if (document.visibilityState !== 'visible') return;
      const out: Alert[] = [];
      try {
        const courses = storage.getCourses().filter(c => !settings.activeSemesterId || c.semesterId === settings.activeSemesterId);
        const supervisors = storage.getUsers().filter(u => u.role === 'supervisor');
        const assigned = new Set<string>();
        supervisors.forEach(s => (s.assignedCourses || []).forEach(id => assigned.add(id)));
        const noSup = courses.filter(c => !assigned.has(c.id));
        if (noSup.length > 0) out.push({ key: 'no_supervisor', text: isAR ? `${noSup.length} مادة بدون مشرف` : `${noSup.length} course(s) without supervisor`, path: '/admin/supervisors' });

        const [tickets, waitlist, examCounts, exams] = await Promise.all([
          supabaseService.getTicketsForAdmin().catch(() => []),
          supabaseService.getWaitlistForAdmin().catch(() => []),
          supabaseService.getExamQuestionCounts().catch(() => ({} as Record<string, number>)),
          supabaseService.getExams().catch(() => [] as any[]),
        ]);

        const newReq = tickets.filter(t => t.kind === 'request' && t.status === 'new').length;
        const newApp = tickets.filter(t => t.kind === 'appeal' && t.status === 'new').length;
        const newMsg = tickets.filter(t => t.kind === 'message' && t.status === 'new').length;
        if (newReq > 0) out.push({ key: 'new_requests', text: isAR ? `${newReq} طلب جديد` : `${newReq} new request(s)`, path: '/admin/requests', critical: true });
        if (newApp > 0) out.push({ key: 'new_appeals', text: isAR ? `${newApp} اعتراض جديد` : `${newApp} new appeal(s)`, path: '/admin/appeals', critical: true });
        if (newMsg > 0) out.push({ key: 'new_messages', text: isAR ? `${newMsg} رسالة جديدة` : `${newMsg} new message(s)`, path: '/admin/messages', critical: true });

        if (waitlist.length > 0) out.push({ key: 'waitlist', text: isAR ? `${waitlist.length} طالب في قائمة الانتظار` : `${waitlist.length} on waitlist`, path: '/admin/waitlist' });

        const publishedNoQ = (exams || []).filter((e: any) => (e.isPublished || e.is_published) && !(examCounts[e.id] > 0));
        if (publishedNoQ.length > 0) out.push({ key: 'exam_no_q', text: isAR ? `${publishedNoQ.length} امتحان منشور بدون أسئلة` : `${publishedNoQ.length} published exam(s) without questions`, path: '/admin/exams', critical: true });
      } catch (e) { console.error('Alerts compute failed:', e); }
      if (!cancelled) setAlerts(out);
    };
    compute();
    const iv = setInterval(compute, 120_000);
    // تحديث فوري عند العودة للتبويب (لأن compute يتجاهل الحالة المخفية)
    const onVisible = () => { if (document.visibilityState === 'visible') compute(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { cancelled = true; clearInterval(iv); document.removeEventListener('visibilitychange', onVisible); };
  }, [isAR, settings.activeSemesterId]);

  const dismiss = (key: string) => {
    const next = [...dismissed, key];
    setDismissed(next);
    localStorage.setItem(DISMISS_KEY, JSON.stringify(next));
  };

  // التنبيهات الحرجة لا تُخفى يدويًا؛ غير الحرجة قابلة للتجاهل المؤقت
  const visible = alerts.filter(a => a.critical || !dismissed.includes(a.key));
  if (!user || visible.length === 0) return null;

  return (
    <div className="bg-amber-500/5 border border-amber-500/20 rounded-2xl p-4 space-y-2">
      <div className="flex items-center gap-2 text-amber-600">
        <AlertTriangle size={16} />
        <h2 className="text-xs font-black uppercase tracking-widest">{isAR ? 'تنبيهات تحتاج مراجعة' : 'Needs Attention'}</h2>
      </div>
      <div className="grid gap-2">
        {visible.map(a => (
          <div key={a.key} className="flex items-center justify-between gap-2 bg-card border border-border rounded-xl px-4 py-2.5">
            <Link to={a.path} className="flex items-center gap-2 text-sm font-bold text-text-primary hover:text-[var(--primary)] min-w-0">
              {a.critical && <span className="w-2 h-2 rounded-full bg-red-500 shrink-0" />}
              <span className="truncate">{a.text}</span>
              <ChevronLeft size={14} className={`shrink-0 ${isAR ? '' : 'rotate-180'}`} />
            </Link>
            {!a.critical && (
              <button onClick={() => dismiss(a.key)} className="text-text-secondary hover:text-red-500 shrink-0" title={isAR ? 'تجاهل' : 'Dismiss'}><X size={14} /></button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

export default AdminAlerts;
