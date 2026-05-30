import React, { useState, useEffect } from 'react';
import { useApp } from '@/App';
import { storage } from '@/lib/storage';
import { supabaseService } from '@/lib/supabaseService';
import { CalendarEvent, CalendarEventType, CalendarAudience } from '@/types';
import { Plus, X, Trash2, Edit2, Loader2, FileText, Calendar as CalIcon, Inbox, Upload } from 'lucide-react';

const TYPE_LABEL: Record<CalendarEventType, { ar: string; en: string }> = {
  registration: { ar: 'تسجيل', en: 'Registration' },
  exam: { ar: 'اختبار', en: 'Exam' },
  general: { ar: 'عام', en: 'General' },
};
const AUD_LABEL: Record<CalendarAudience, { ar: string; en: string }> = {
  all: { ar: 'كل الطلاب', en: 'All students' },
  course: { ar: 'طلاب مادة', en: 'Course students' },
  admins: { ar: 'الأدمن فقط', en: 'Admins only' },
};

type FormState = {
  title: string; type: CalendarEventType; eventDate: string;
  description: string; audience: CalendarAudience; courseId: string; pdfUrl: string | null;
};
const emptyForm = (): FormState => ({ title: '', type: 'general', eventDate: '', description: '', audience: 'all', courseId: '', pdfUrl: null });

const AdminCalendar: React.FC = () => {
  const { user, lang } = useApp();
  const isAR = lang === 'AR';
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm());
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [toast, setToast] = useState('');

  const courses = storage.getCourses();

  const load = async () => {
    setLoading(true);
    try { setEvents(await supabaseService.getCalendarEvents()); }
    catch (e) { console.error('Load calendar failed:', e); }
    setLoading(false);
  };
  useEffect(() => { load(); }, []);

  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(''), 2500); };

  const openAdd = () => { setEditingId(null); setForm(emptyForm()); setIsModalOpen(true); };
  const openEdit = (e: CalendarEvent) => {
    setEditingId(e.id);
    setForm({
      title: e.title, type: e.type,
      eventDate: e.eventDate ? new Date(e.eventDate).toISOString().slice(0, 16) : '',
      description: e.description || '', audience: e.audience, courseId: e.courseId || '', pdfUrl: e.pdfUrl || null,
    });
    setIsModalOpen(true);
  };

  const onUpload = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    try { const url = await supabaseService.uploadCalendarPdf(file); setForm(f => ({ ...f, pdfUrl: url })); flash(isAR ? 'تم رفع الملف' : 'File uploaded'); }
    catch (e) { console.error('Upload failed:', e); flash(isAR ? 'فشل رفع الملف' : 'Upload failed'); }
    finally { setUploading(false); }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!form.title.trim() || !form.eventDate) { flash(isAR ? 'أكمل العنوان والتاريخ' : 'Fill title and date'); return; }
    if (form.audience === 'course' && !form.courseId) { flash(isAR ? 'اختر المادة' : 'Select course'); return; }
    setSaving(true);
    try {
      const payload = {
        title: form.title.trim(), type: form.type, eventDate: new Date(form.eventDate).toISOString(),
        description: form.description.trim() || null, pdfUrl: form.pdfUrl,
        audience: form.audience, courseId: form.audience === 'course' ? form.courseId : null,
      };
      if (editingId) await supabaseService.updateCalendarEvent(editingId, payload);
      else await supabaseService.createCalendarEvent({ ...payload, createdBy: user?.id || null });
      setIsModalOpen(false);
      flash(isAR ? 'تم الحفظ' : 'Saved');
      await load();
    } catch (err) { console.error('Save event failed:', err); flash(isAR ? 'فشل الحفظ' : 'Save failed'); }
    finally { setSaving(false); }
  };

  const del = async (id: string) => {
    if (!confirm(isAR ? 'حذف هذا الحدث؟' : 'Delete this event?')) return;
    try { await supabaseService.deleteCalendarEvent(id); await load(); } catch (e) { console.error(e); }
  };

  const courseName = (id?: string | null) => {
    if (!id) return '';
    const c = courses.find(c => c.id === id);
    return c ? (isAR ? (c.title_ar || c.title) : c.title) : '';
  };
  const fmt = (d: string) => new Date(d).toLocaleString(isAR ? 'ar' : 'en', { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      {toast && <div className="fixed top-24 left-1/2 -translate-x-1/2 z-[220] bg-success text-white px-4 py-2 rounded-xl shadow-lg text-xs font-black">{toast}</div>}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-3xl font-black tracking-tight text-text-primary">{isAR ? 'إدارة التقويم' : 'Calendar Management'}</h1>
          <p className="font-medium mt-1 text-text-secondary">{isAR ? 'أحداث التسجيل والاختبارات والإعلانات' : 'Registration, exams and announcements'}</p>
        </div>
        <button onClick={openAdd} className="px-6 py-3 bg-gold-gradient text-white font-black rounded-2xl text-xs uppercase tracking-widest shadow-lg flex items-center gap-2">
          <Plus size={16} /> {isAR ? 'إضافة حدث' : 'Add Event'}
        </button>
      </div>

      {loading ? (
        <div className="flex justify-center py-20 text-text-secondary"><Loader2 className="animate-spin" /></div>
      ) : events.length === 0 ? (
        <div className="text-center py-20 text-text-secondary"><Inbox size={40} className="mx-auto mb-3 opacity-40" /><p className="font-bold text-sm">{isAR ? 'لا توجد أحداث' : 'No events'}</p></div>
      ) : (
        <div className="grid gap-3">
          {events.map(e => (
            <div key={e.id} className="bg-card border border-border rounded-2xl p-4 shadow-sm flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="px-2 py-0.5 rounded-lg text-[9px] font-black uppercase bg-primary/10 text-[var(--primary)]">{isAR ? TYPE_LABEL[e.type].ar : TYPE_LABEL[e.type].en}</span>
                  <h3 className="text-sm font-black text-text-primary truncate">{e.title}</h3>
                  {e.pdfUrl && <FileText size={13} className="text-text-secondary" />}
                </div>
                <p className="text-[11px] text-text-secondary font-bold mt-1">{fmt(e.eventDate)} · {isAR ? AUD_LABEL[e.audience].ar : AUD_LABEL[e.audience].en}{e.audience === 'course' && ` (${courseName(e.courseId)})`}</p>
                {e.description && <p className="text-xs text-text-secondary mt-1 line-clamp-1">{e.description}</p>}
              </div>
              <div className="flex gap-1 shrink-0">
                <button onClick={() => openEdit(e)} className="p-2 text-text-secondary hover:text-[var(--primary)] rounded-lg"><Edit2 size={16} /></button>
                <button onClick={() => del(e.id)} className="p-2 text-text-secondary hover:text-red-500 rounded-lg"><Trash2 size={16} /></button>
              </div>
            </div>
          ))}
        </div>
      )}

      {isModalOpen && (
        <div className="fixed inset-0 z-[210] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="bg-card w-full max-w-lg rounded-[2rem] border border-border shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="p-5 border-b border-border flex justify-between items-center bg-surface">
              <h2 className="text-base font-black text-text-primary">{editingId ? (isAR ? 'تعديل الحدث' : 'Edit Event') : (isAR ? 'إضافة حدث' : 'Add Event')}</h2>
              <button onClick={() => setIsModalOpen(false)} className="text-text-secondary hover:text-red-500"><X size={20} /></button>
            </div>
            <form onSubmit={save} className="p-5 space-y-4 overflow-y-auto custom-scrollbar">
              <input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} required placeholder={isAR ? 'العنوان' : 'Title'}
                className="w-full px-4 py-3 bg-surface border border-border rounded-xl outline-none font-bold text-sm text-text-primary" />

              <div className="grid grid-cols-2 gap-3">
                <select value={form.type} onChange={e => setForm({ ...form, type: e.target.value as CalendarEventType })}
                  className="px-3 py-3 bg-surface border border-border rounded-xl outline-none font-bold text-sm text-text-primary">
                  {(Object.keys(TYPE_LABEL) as CalendarEventType[]).map(k => <option key={k} value={k}>{isAR ? TYPE_LABEL[k].ar : TYPE_LABEL[k].en}</option>)}
                </select>
                <input type="datetime-local" value={form.eventDate} onChange={e => setForm({ ...form, eventDate: e.target.value })} required
                  className="px-3 py-3 bg-surface border border-border rounded-xl outline-none font-bold text-sm text-text-primary" />
              </div>

              <select value={form.audience} onChange={e => setForm({ ...form, audience: e.target.value as CalendarAudience })}
                className="w-full px-4 py-3 bg-surface border border-border rounded-xl outline-none font-bold text-sm text-text-primary">
                {(Object.keys(AUD_LABEL) as CalendarAudience[]).map(k => <option key={k} value={k}>{isAR ? AUD_LABEL[k].ar : AUD_LABEL[k].en}</option>)}
              </select>

              {form.audience === 'course' && (
                <select value={form.courseId} onChange={e => setForm({ ...form, courseId: e.target.value })}
                  className="w-full px-4 py-3 bg-surface border border-border rounded-xl outline-none font-bold text-sm text-text-primary">
                  <option value="">{isAR ? 'اختر المادة' : 'Select course'}</option>
                  {courses.map(c => <option key={c.id} value={c.id}>{isAR ? (c.title_ar || c.title) : c.title}</option>)}
                </select>
              )}

              <textarea value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} placeholder={isAR ? 'الوصف (اختياري)' : 'Description (optional)'}
                className="w-full px-4 py-3 bg-surface border border-border rounded-xl outline-none text-sm font-bold text-text-primary min-h-[80px]" />

              <div className="space-y-2">
                <label className="text-[10px] font-black uppercase tracking-widest text-text-secondary ml-1">{isAR ? 'ملف PDF (اختياري)' : 'PDF (optional)'}</label>
                <div className="flex items-center gap-2">
                  <label className="px-4 py-2.5 bg-surface border border-border rounded-xl text-[10px] font-black uppercase tracking-widest text-text-primary flex items-center gap-1.5 cursor-pointer hover:border-primary">
                    {uploading ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}{isAR ? 'رفع ملف' : 'Upload'}
                    <input type="file" accept="application/pdf" className="hidden" onChange={e => onUpload(e.target.files?.[0])} />
                  </label>
                  {form.pdfUrl && (
                    <div className="flex items-center gap-2 text-xs text-success font-bold">
                      <FileText size={14} /> {isAR ? 'تم الإرفاق' : 'Attached'}
                      <button type="button" onClick={() => setForm({ ...form, pdfUrl: null })} className="text-red-500"><X size={14} /></button>
                    </div>
                  )}
                </div>
              </div>

              <button type="submit" disabled={saving || uploading} className="w-full py-3 bg-gold-gradient text-white font-black rounded-xl uppercase text-[10px] tracking-widest shadow-lg flex items-center justify-center gap-2 disabled:opacity-50">
                {saving ? <Loader2 size={14} className="animate-spin" /> : <CalIcon size={14} />}{isAR ? 'حفظ' : 'Save'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminCalendar;
