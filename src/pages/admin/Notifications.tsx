import React, { useState, useEffect } from 'react';
import { useApp } from '@/App';
import { storage } from '@/lib/storage';
import { supabaseService } from '@/lib/supabaseService';
import { NotificationAudience, NotificationTemplate } from '@/types';
import { Send, Loader2, Plus, Trash2, Edit2, Save, X, LayoutTemplate, BellRing } from 'lucide-react';

const AUD: { value: NotificationAudience; ar: string; en: string }[] = [
  { value: 'all', ar: 'كل الطلاب', en: 'All students' },
  { value: 'course', ar: 'طلاب مادة', en: 'Course students' },
  { value: 'user', ar: 'طالب محدد', en: 'Specific student' },
  { value: 'supervisors', ar: 'المشرفين', en: 'Supervisors' },
  { value: 'admins', ar: 'الأدمن', en: 'Admins' },
];

const AdminNotifications: React.FC = () => {
  const { user, lang } = useApp();
  const isAR = lang === 'AR';
  const [tab, setTab] = useState<'send' | 'templates'>('send');
  const [toast, setToast] = useState('');
  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(''), 2500); };

  const courses = storage.getCourses();
  const students = storage.getUsers().filter(u => u.role === 'student');

  // إرسال
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [audience, setAudience] = useState<NotificationAudience>('all');
  const [audienceId, setAudienceId] = useState('');
  const [link, setLink] = useState('');
  const [sending, setSending] = useState(false);

  // قوالب
  const [templates, setTemplates] = useState<NotificationTemplate[]>([]);
  const [tplOpen, setTplOpen] = useState(false);
  const [tplEditId, setTplEditId] = useState<string | null>(null);
  const [tplForm, setTplForm] = useState({ name: '', title: '', body: '', type: '' });

  const loadTemplates = async () => {
    try { setTemplates(await supabaseService.getNotificationTemplates()); } catch (e) { console.error(e); }
  };
  useEffect(() => { loadTemplates(); }, []);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending) return;
    if (!title.trim() || !body.trim()) { flash(isAR ? 'أكمل العنوان والنص' : 'Fill title and body'); return; }
    if ((audience === 'course' || audience === 'user') && !audienceId) { flash(isAR ? 'اختر الوجهة' : 'Select target'); return; }
    setSending(true);
    try {
      // ✅ استبدال المتغيرات المدعومة فعليًا: {date} دائمًا، {studentName} لطالب محدد فقط
      const today = new Date().toLocaleDateString(isAR ? 'ar' : 'en', { dateStyle: 'medium' } as any);
      const studentName = audience === 'user' ? (students.find(s => s.id === audienceId)?.fullName || '') : '';
      const subst = (txt: string) => txt
        .replace(/\{date\}/g, today)
        .replace(/\{studentName\}/g, studentName);

      await supabaseService.createNotification({
        title: subst(title.trim()), body: subst(body.trim()), audienceType: audience,
        audienceId: (audience === 'course' || audience === 'user') ? audienceId : null,
        link: link.trim() || null, createdBy: user?.id || null,
      });
      setTitle(''); setBody(''); setLink(''); setAudienceId('');
      flash(isAR ? 'تم إرسال الإشعار' : 'Notification sent');
    } catch (err) { console.error('Send notification failed:', err); flash(isAR ? 'فشل الإرسال' : 'Failed to send'); }
    finally { setSending(false); }
  };

  const applyTemplate = (id: string) => {
    const t = templates.find(t => t.id === id);
    if (t) { setTitle(t.title); setBody(t.body); }
  };

  const openTplAdd = () => { setTplEditId(null); setTplForm({ name: '', title: '', body: '', type: '' }); setTplOpen(true); };
  const openTplEdit = (t: NotificationTemplate) => { setTplEditId(t.id); setTplForm({ name: t.name, title: t.title, body: t.body, type: t.type || '' }); setTplOpen(true); };
  const saveTpl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tplForm.name.trim() || !tplForm.title.trim() || !tplForm.body.trim()) { flash(isAR ? 'أكمل الحقول' : 'Fill fields'); return; }
    try {
      await supabaseService.saveNotificationTemplate({ id: tplEditId || undefined, name: tplForm.name.trim(), title: tplForm.title.trim(), body: tplForm.body.trim(), type: tplForm.type.trim() || null });
      setTplOpen(false); await loadTemplates(); flash(isAR ? 'تم الحفظ' : 'Saved');
    } catch (err) { console.error(err); flash(isAR ? 'فشل الحفظ' : 'Save failed'); }
  };
  const delTpl = async (id: string) => { if (!confirm(isAR ? 'حذف القالب؟' : 'Delete template?')) return; try { await supabaseService.deleteNotificationTemplate(id); await loadTemplates(); } catch (e) { console.error(e); } };

  const inputCls = 'w-full px-4 py-3 bg-surface border border-border rounded-xl outline-none font-bold text-sm text-text-primary';

  return (
    <div className="max-w-2xl mx-auto space-y-6 animate-in fade-in duration-500">
      {toast && <div className="fixed top-24 left-1/2 -translate-x-1/2 z-[220] bg-success text-white px-4 py-2 rounded-xl shadow-lg text-xs font-black">{toast}</div>}
      <div>
        <h1 className="text-3xl font-black tracking-tight text-text-primary">{isAR ? 'الإشعارات' : 'Notifications'}</h1>
        <p className="font-medium mt-1 text-text-secondary">{isAR ? 'إرسال إشعارات للطلاب والمشرفين' : 'Send notifications to users'}</p>
      </div>

      <div className="flex gap-2 bg-surface p-1 rounded-2xl border border-border w-fit">
        {(['send', 'templates'] as const).map(tk => (
          <button key={tk} onClick={() => setTab(tk)}
            className={`px-5 py-2 rounded-xl text-xs font-black transition-all flex items-center gap-1.5 ${tab === tk ? 'bg-card shadow-sm text-text-primary' : 'text-text-secondary'}`}>
            {tk === 'send' ? <BellRing size={14} /> : <LayoutTemplate size={14} />}
            {tk === 'send' ? (isAR ? 'إرسال إشعار' : 'Send') : (isAR ? 'القوالب' : 'Templates')}
          </button>
        ))}
      </div>

      {tab === 'send' ? (
        <form onSubmit={send} className="bg-card border border-border rounded-2xl p-6 space-y-4">
          {templates.length > 0 && (
            <select onChange={e => e.target.value && applyTemplate(e.target.value)} defaultValue="" className={inputCls}>
              <option value="">{isAR ? 'اختر قالبًا جاهزًا (اختياري)' : 'Use a template (optional)'}</option>
              {templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          )}
          <input value={title} onChange={e => setTitle(e.target.value)} placeholder={isAR ? 'العنوان' : 'Title'} className={inputCls} />
          <textarea value={body} onChange={e => setBody(e.target.value)} placeholder={isAR ? 'نص الإشعار' : 'Message body'} className={`${inputCls} min-h-[110px]`} />

          <select value={audience} onChange={e => { setAudience(e.target.value as NotificationAudience); setAudienceId(''); }} className={inputCls}>
            {AUD.map(a => <option key={a.value} value={a.value}>{isAR ? a.ar : a.en}</option>)}
          </select>

          {audience === 'course' && (
            <select value={audienceId} onChange={e => setAudienceId(e.target.value)} className={inputCls}>
              <option value="">{isAR ? 'اختر المادة' : 'Select course'}</option>
              {courses.map(c => <option key={c.id} value={c.id}>{isAR ? (c.title_ar || c.title) : c.title}</option>)}
            </select>
          )}
          {audience === 'user' && (
            <select value={audienceId} onChange={e => setAudienceId(e.target.value)} className={inputCls}>
              <option value="">{isAR ? 'اختر الطالب' : 'Select student'}</option>
              {students.map(s => <option key={s.id} value={s.id}>{s.fullName} · {s.universityId}</option>)}
            </select>
          )}

          <input value={link} onChange={e => setLink(e.target.value)} placeholder={isAR ? 'رابط داخلي اختياري مثل /student/exams' : 'Optional link e.g. /student/exams'} className={inputCls} />

          <button type="submit" disabled={sending} className="w-full py-3 bg-gold-gradient text-white font-black rounded-xl uppercase text-[10px] tracking-widest shadow-lg flex items-center justify-center gap-2 disabled:opacity-50">
            {sending ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}{isAR ? 'إرسال' : 'Send'}
          </button>
        </form>
      ) : (
        <div className="space-y-3">
          <button onClick={openTplAdd} className="px-5 py-2.5 bg-gold-gradient text-white font-black rounded-2xl text-[10px] uppercase tracking-widest shadow-lg flex items-center gap-2">
            <Plus size={14} /> {isAR ? 'قالب جديد' : 'New Template'}
          </button>
          <p className="text-[11px] text-text-secondary">{isAR ? 'المتغيرات المدعومة عند الإرسال: {date} — و {studentName} عند اختيار طالب محدد' : 'Supported at send time: {date} — and {studentName} when targeting a specific student'}</p>
          {templates.map(t => (
            <div key={t.id} className="bg-card border border-border rounded-2xl p-4 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-black text-text-primary">{t.name}</h3>
                <p className="text-xs text-text-secondary mt-1 line-clamp-2"><span className="font-bold">{t.title}</span> — {t.body}</p>
              </div>
              <div className="flex gap-1 shrink-0">
                <button onClick={() => openTplEdit(t)} className="p-2 text-text-secondary hover:text-[var(--primary)]"><Edit2 size={16} /></button>
                <button onClick={() => delTpl(t.id)} className="p-2 text-text-secondary hover:text-red-500"><Trash2 size={16} /></button>
              </div>
            </div>
          ))}
          {templates.length === 0 && <p className="text-center text-xs text-text-secondary py-10">{isAR ? 'لا توجد قوالب' : 'No templates'}</p>}
        </div>
      )}

      {tplOpen && (
        <div className="fixed inset-0 z-[210] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="bg-card w-full max-w-md rounded-[2rem] border border-border shadow-2xl overflow-hidden">
            <div className="p-5 border-b border-border flex justify-between items-center bg-surface">
              <h2 className="text-base font-black text-text-primary">{tplEditId ? (isAR ? 'تعديل القالب' : 'Edit Template') : (isAR ? 'قالب جديد' : 'New Template')}</h2>
              <button onClick={() => setTplOpen(false)} className="text-text-secondary hover:text-red-500"><X size={20} /></button>
            </div>
            <form onSubmit={saveTpl} className="p-5 space-y-3">
              <input value={tplForm.name} onChange={e => setTplForm({ ...tplForm, name: e.target.value })} placeholder={isAR ? 'اسم القالب' : 'Template name'} className={inputCls} />
              <input value={tplForm.title} onChange={e => setTplForm({ ...tplForm, title: e.target.value })} placeholder={isAR ? 'العنوان' : 'Title'} className={inputCls} />
              <textarea value={tplForm.body} onChange={e => setTplForm({ ...tplForm, body: e.target.value })} placeholder={isAR ? 'النص' : 'Body'} className={`${inputCls} min-h-[90px]`} />
              <button type="submit" className="w-full py-3 bg-gold-gradient text-white font-black rounded-xl uppercase text-[10px] tracking-widest shadow-lg flex items-center justify-center gap-2">
                <Save size={14} />{isAR ? 'حفظ' : 'Save'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminNotifications;
