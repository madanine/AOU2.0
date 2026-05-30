import React, { useState, useEffect } from 'react';
import { useApp } from '@/App';
import { supabaseService } from '@/lib/supabaseService';
import { CalendarEvent, CalendarEventType } from '@/types';
import { Calendar as CalIcon, FileText, Download, Loader2, GraduationCap, FileEdit, Megaphone } from 'lucide-react';

const TYPE_META: Record<CalendarEventType, { ar: string; en: string; cls: string; Icon: any }> = {
  registration: { ar: 'تسجيل', en: 'Registration', cls: 'bg-blue-500/10 text-blue-500', Icon: GraduationCap },
  exam: { ar: 'اختبار', en: 'Exam', cls: 'bg-red-500/10 text-red-500', Icon: FileEdit },
  general: { ar: 'عام', en: 'General', cls: 'bg-primary/10 text-[var(--primary)]', Icon: Megaphone },
};

const StudentCalendar: React.FC = () => {
  const { lang } = useApp();
  const isAR = lang === 'AR';
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    supabaseService.getCalendarEvents()
      .then(setEvents)
      .catch(e => console.error('Load calendar failed:', e))
      .finally(() => setLoading(false));
  }, []);

  const now = Date.now();
  const upcoming = events.filter(e => new Date(e.eventDate).getTime() >= now - 86400000);
  const past = events.filter(e => new Date(e.eventDate).getTime() < now - 86400000).reverse();

  const fmt = (d: string) => new Date(d).toLocaleString(isAR ? 'ar' : 'en', { dateStyle: 'medium', timeStyle: 'short' });

  const EventCard = (e: CalendarEvent) => {
    const tm = TYPE_META[e.type];
    return (
      <div key={e.id} className="bg-card border border-border rounded-2xl p-5 shadow-sm">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${tm.cls}`}><tm.Icon size={18} /></div>
            <div className="min-w-0">
              <h3 className="text-sm font-black text-text-primary truncate">{e.title}</h3>
              <p className="text-[11px] text-text-secondary font-bold mt-0.5">{fmt(e.eventDate)}</p>
            </div>
          </div>
          <span className={`shrink-0 px-2.5 py-1 rounded-lg text-[9px] font-black uppercase ${tm.cls}`}>{isAR ? tm.ar : tm.en}</span>
        </div>
        {e.description && <p className="text-xs text-text-secondary mt-3 whitespace-pre-wrap">{e.description}</p>}
        {e.pdfUrl && (
          <div className="flex gap-2 mt-3">
            <a href={e.pdfUrl} target="_blank" rel="noopener noreferrer" className="px-4 py-2 bg-surface border border-border rounded-xl text-[10px] font-black uppercase tracking-widest text-text-primary flex items-center gap-1.5 hover:border-primary">
              <FileText size={14} />{isAR ? 'عرض الملف' : 'View'}
            </a>
            <a href={e.pdfUrl} download className="px-4 py-2 bg-surface border border-border rounded-xl text-[10px] font-black uppercase tracking-widest text-text-primary flex items-center gap-1.5 hover:border-primary">
              <Download size={14} />{isAR ? 'تنزيل' : 'Download'}
            </a>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6 animate-in fade-in duration-500 pb-24">
      <div>
        <h1 className="text-3xl font-black tracking-tight text-text-primary">{isAR ? 'التقويم الأكاديمي' : 'Academic Calendar'}</h1>
        <p className="font-medium mt-1 text-text-secondary">{isAR ? 'مواعيد التسجيل والاختبارات والأحداث العامة' : 'Registration, exams and general events'}</p>
      </div>

      {loading ? (
        <div className="flex justify-center py-20 text-text-secondary"><Loader2 className="animate-spin" /></div>
      ) : events.length === 0 ? (
        <div className="text-center py-20 text-text-secondary">
          <CalIcon size={40} className="mx-auto mb-3 opacity-40" />
          <p className="font-bold text-sm">{isAR ? 'لا توجد أحداث' : 'No events'}</p>
        </div>
      ) : (
        <>
          {upcoming.length > 0 && (
            <div className="space-y-3">
              <h2 className="text-xs font-black uppercase tracking-widest text-text-secondary">{isAR ? 'القادمة' : 'Upcoming'}</h2>
              {upcoming.map(EventCard)}
            </div>
          )}
          {past.length > 0 && (
            <div className="space-y-3 opacity-70">
              <h2 className="text-xs font-black uppercase tracking-widest text-text-secondary">{isAR ? 'السابقة' : 'Past'}</h2>
              {past.map(EventCard)}
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default StudentCalendar;
