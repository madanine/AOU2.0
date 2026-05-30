import React, { useState, useEffect } from 'react';
import { useApp } from '@/App';
import { storage } from '@/lib/storage';
import { supabaseService } from '@/lib/supabaseService';
import { Ticket, TicketMessage, TicketStatus } from '@/types';
import { Plus, X, Send, Inbox, MessageSquarePlus, CheckCircle2, XCircle, HelpCircle, Loader2 } from 'lucide-react';

const STATUS_META: Record<TicketStatus, { ar: string; en: string; cls: string }> = {
  new: { ar: 'جديد', en: 'New', cls: 'bg-blue-500/10 text-blue-500' },
  in_review: { ar: 'قيد المراجعة', en: 'In Review', cls: 'bg-amber-500/10 text-amber-500' },
  needs_info: { ar: 'يحتاج توضيح', en: 'Needs Info', cls: 'bg-purple-500/10 text-purple-500' },
  accepted: { ar: 'تم القبول', en: 'Accepted', cls: 'bg-success/10 text-success' },
  rejected: { ar: 'تم الرفض', en: 'Rejected', cls: 'bg-red-500/10 text-red-500' },
};

const StudentRequests: React.FC = () => {
  const { user, lang } = useApp();
  const isAR = lang === 'AR';
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [openTicket, setOpenTicket] = useState<Ticket | null>(null);

  const courses = storage.getCourses();

  // نموذج الطلب الجديد
  const [form, setForm] = useState<{ kind: 'request' | 'appeal'; subtype: string; courseId: string; body: string }>(
    { kind: 'request', subtype: 'profile_edit', courseId: '', body: '' }
  );

  const load = async () => {
    setLoading(true);
    try {
      const all = await supabaseService.getMyTickets();
      setTickets(all.filter(t => t.kind !== 'message'));
    } catch (e) {
      console.error('Load tickets failed:', e);
    }
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const flash = (text: string, type: 'success' | 'error') => {
    setMessage({ text, type });
    setTimeout(() => setMessage(null), 3500);
  };

  const requestSubtypes: { value: string; ar: string; en: string; needsCourse?: boolean }[] = [
    { value: 'profile_edit', ar: 'تعديل البيانات', en: 'Edit Profile' },
    { value: 'registration_issue', ar: 'مشكلة في التسجيل', en: 'Registration Issue', needsCourse: true },
    { value: 'reopen_assignment', ar: 'إعادة فتح واجب', en: 'Reopen Assignment', needsCourse: true },
    { value: 'extend_exam', ar: 'تمديد اختبار', en: 'Extend Exam', needsCourse: true },
  ];
  const appealSubtypes = [
    { value: 'assignment', ar: 'اعتراض على واجب', en: 'Assignment Appeal' },
    { value: 'exam', ar: 'اعتراض على اختبار', en: 'Exam Appeal' },
  ];

  const activeSubtypes = form.kind === 'request' ? requestSubtypes : appealSubtypes;
  const needsCourse = form.kind === 'appeal' || !!requestSubtypes.find(s => s.value === form.subtype)?.needsCourse;

  const openModal = () => {
    setForm({ kind: 'request', subtype: 'profile_edit', courseId: '', body: '' });
    setIsModalOpen(true);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user?.id || submitting) return;
    if (!form.body.trim()) { flash(isAR ? 'اكتب تفاصيل الطلب' : 'Enter request details', 'error'); return; }
    if (needsCourse && !form.courseId) { flash(isAR ? 'اختر المادة' : 'Select a course', 'error'); return; }

    setSubmitting(true);
    try {
      const subtypeLabel = activeSubtypes.find(s => s.value === form.subtype);
      const title = isAR ? (subtypeLabel?.ar || form.subtype) : (subtypeLabel?.en || form.subtype);
      await supabaseService.createTicket({
        studentId: user.id,
        kind: form.kind,
        subtype: form.subtype,
        title,
        body: form.body.trim(),
        courseId: needsCourse ? form.courseId : null,
        targetId: needsCourse ? form.courseId : null,
      });
      setIsModalOpen(false);
      flash(isAR ? 'تم إرسال طلبك بنجاح' : 'Your request was sent', 'success');
      await load();
    } catch (err: any) {
      const code = err?.message;
      if (code === 'DUPLICATE_APPEAL') {
        flash(isAR ? 'لديك اعتراض سابق على هذه المادة' : 'You already have an appeal for this course', 'error');
      } else if (code === 'DUPLICATE_REQUEST') {
        flash(isAR ? 'لديك طلب مفتوح من نفس النوع' : 'You already have an open request of this type', 'error');
      } else {
        flash(isAR ? 'فشل إرسال الطلب' : 'Failed to send request', 'error');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const courseName = (id?: string | null) => {
    if (!id) return '';
    const c = courses.find(c => c.id === id);
    return c ? (isAR ? (c.title_ar || c.title) : c.title) : '';
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6 animate-in fade-in duration-500 pb-24">
      {message && (
        <div className={`fixed top-24 left-1/2 -translate-x-1/2 z-[200] p-4 rounded-2xl border font-black text-xs flex items-center gap-3 shadow-2xl ${message.type === 'success' ? 'bg-green-50 text-green-600 border-green-100' : 'bg-red-500/10 text-red-500 border-red-500/20'}`}>
          {message.type === 'success' ? <CheckCircle2 size={18} /> : <XCircle size={18} />}
          {message.text}
        </div>
      )}

      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-3xl font-black tracking-tight text-text-primary">{isAR ? 'طلباتي' : 'My Requests'}</h1>
          <p className="font-medium mt-1 text-text-secondary">{isAR ? 'الطلبات والاعتراضات وردود الإدارة' : 'Requests, appeals and admin responses'}</p>
        </div>
        <button onClick={openModal} className="px-6 py-3 bg-gold-gradient text-white font-black rounded-2xl text-xs uppercase tracking-widest shadow-lg flex items-center gap-2">
          <Plus size={16} /> {isAR ? 'طلب جديد' : 'New Request'}
        </button>
      </div>

      {loading ? (
        <div className="flex justify-center py-20 text-text-secondary"><Loader2 className="animate-spin" /></div>
      ) : tickets.length === 0 ? (
        <div className="text-center py-20 text-text-secondary">
          <Inbox size={40} className="mx-auto mb-3 opacity-40" />
          <p className="font-bold text-sm">{isAR ? 'لا توجد طلبات بعد' : 'No requests yet'}</p>
        </div>
      ) : (
        <div className="grid gap-3">
          {tickets.map(tk => {
            const sm = STATUS_META[tk.status];
            return (
              <div key={tk.id} className="bg-card border border-border rounded-2xl p-5 shadow-sm">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`px-2 py-0.5 rounded-lg text-[9px] font-black uppercase ${tk.kind === 'appeal' ? 'bg-amber-500/10 text-amber-600' : 'bg-primary/10 text-[var(--primary)]'}`}>
                        {tk.kind === 'appeal' ? (isAR ? 'اعتراض' : 'Appeal') : (isAR ? 'طلب' : 'Request')}
                      </span>
                      <h3 className="text-sm font-black text-text-primary truncate">{tk.title}</h3>
                    </div>
                    {tk.courseId && <p className="text-[11px] text-text-secondary mt-1 font-bold">{courseName(tk.courseId)}</p>}
                    <p className="text-xs text-text-secondary mt-2 line-clamp-2">{tk.body}</p>
                  </div>
                  <span className={`shrink-0 px-2.5 py-1 rounded-lg text-[9px] font-black uppercase ${sm.cls}`}>{isAR ? sm.ar : sm.en}</span>
                </div>

                {tk.adminResponse && (
                  <div className="mt-3 p-3 bg-surface rounded-xl border border-border">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-secondary mb-1">{isAR ? 'رد الإدارة' : 'Admin Response'}</p>
                    <p className="text-xs text-text-primary">{tk.adminResponse}</p>
                  </div>
                )}

                <div className="flex items-center justify-between mt-3">
                  <span className="text-[10px] text-text-secondary font-bold">{new Date(tk.createdAt).toLocaleDateString(isAR ? 'ar' : 'en')}</span>
                  {tk.status === 'needs_info' && (
                    <button onClick={() => setOpenTicket(tk)} className="text-[10px] font-black text-purple-500 flex items-center gap-1">
                      <MessageSquarePlus size={14} /> {isAR ? 'إضافة توضيح' : 'Add Clarification'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* مودال طلب جديد */}
      {isModalOpen && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="bg-card w-full max-w-lg rounded-[2rem] border border-border shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
            <div className="p-6 border-b border-border flex justify-between items-center bg-surface">
              <h2 className="text-lg font-black text-text-primary">{isAR ? 'طلب جديد' : 'New Request'}</h2>
              <button onClick={() => setIsModalOpen(false)} className="text-text-secondary hover:text-red-500"><X size={20} /></button>
            </div>
            <form onSubmit={submit} className="p-6 space-y-4 overflow-y-auto custom-scrollbar">
              <div className="grid grid-cols-2 gap-2">
                {(['request', 'appeal'] as const).map(k => (
                  <button key={k} type="button" onClick={() => setForm({ ...form, kind: k, subtype: k === 'request' ? 'profile_edit' : 'assignment', courseId: '' })}
                    className={`py-3 rounded-xl border-2 font-black text-xs transition-all ${form.kind === k ? 'border-primary bg-primary/10 text-primary' : 'border-border text-text-secondary'}`}>
                    {k === 'request' ? (isAR ? 'طلب' : 'Request') : (isAR ? 'اعتراض درجة' : 'Grade Appeal')}
                  </button>
                ))}
              </div>

              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase tracking-widest text-text-secondary ml-1">{isAR ? 'النوع' : 'Type'}</label>
                <select value={form.subtype} onChange={e => setForm({ ...form, subtype: e.target.value })}
                  className="w-full px-4 py-3 bg-surface border border-border rounded-xl outline-none font-bold text-sm text-text-primary">
                  {activeSubtypes.map(s => <option key={s.value} value={s.value}>{isAR ? s.ar : s.en}</option>)}
                </select>
              </div>

              {needsCourse && (
                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase tracking-widest text-text-secondary ml-1">{isAR ? 'المادة' : 'Course'}</label>
                  <select value={form.courseId} onChange={e => setForm({ ...form, courseId: e.target.value })}
                    className="w-full px-4 py-3 bg-surface border border-border rounded-xl outline-none font-bold text-sm text-text-primary">
                    <option value="">{isAR ? 'اختر المادة' : 'Select course'}</option>
                    {courses.map(c => <option key={c.id} value={c.id}>{isAR ? (c.title_ar || c.title) : c.title}</option>)}
                  </select>
                </div>
              )}

              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase tracking-widest text-text-secondary ml-1">{isAR ? 'التفاصيل' : 'Details'}</label>
                <textarea value={form.body} onChange={e => setForm({ ...form, body: e.target.value })} required
                  className="w-full px-4 py-3 bg-surface border border-border rounded-xl outline-none text-sm font-bold text-text-primary min-h-[120px]"
                  placeholder={isAR ? 'اكتب تفاصيل طلبك...' : 'Describe your request...'} />
              </div>

              <button type="submit" disabled={submitting}
                className="w-full py-3 bg-gold-gradient text-white font-black rounded-xl uppercase text-[10px] tracking-widest shadow-lg flex items-center justify-center gap-2 disabled:opacity-50">
                {submitting ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                {isAR ? 'إرسال الطلب' : 'Submit Request'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* مودال التوضيح */}
      {openTicket && <ClarifyModal ticket={openTicket} onClose={() => setOpenTicket(null)} onSent={load} />}
    </div>
  );
};

// مودال إضافة توضيح + عرض المحادثة
const ClarifyModal: React.FC<{ ticket: Ticket; onClose: () => void; onSent: () => void }> = ({ ticket, onClose, onSent }) => {
  const { user, lang } = useApp();
  const isAR = lang === 'AR';
  const [messages, setMessages] = useState<TicketMessage[]>([]);
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);

  useEffect(() => {
    supabaseService.getTicketMessages(ticket.id).then(setMessages).catch(() => {});
  }, [ticket.id]);

  const send = async () => {
    if (!body.trim() || !user?.id || sending) return;
    setSending(true);
    try {
      await supabaseService.addTicketMessage(ticket.id, user.id, 'student', body.trim());
      setBody('');
      setMessages(await supabaseService.getTicketMessages(ticket.id));
      onSent();
    } catch (e) {
      console.error('Send clarification failed:', e);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[210] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
      <div className="bg-card w-full max-w-md rounded-[2rem] border border-border shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="p-5 border-b border-border flex justify-between items-center bg-surface">
          <h2 className="text-base font-black text-text-primary flex items-center gap-2"><HelpCircle size={18} className="text-purple-500" />{isAR ? 'إضافة توضيح' : 'Clarification'}</h2>
          <button onClick={onClose} className="text-text-secondary hover:text-red-500"><X size={20} /></button>
        </div>
        <div className="p-5 space-y-3 overflow-y-auto flex-1 custom-scrollbar">
          {messages.map(m => (
            <div key={m.id} className={`p-3 rounded-xl text-xs ${m.senderRole === 'admin' ? 'bg-primary/10 text-text-primary' : 'bg-surface text-text-primary border border-border'}`}>
              <p className="text-[9px] font-black uppercase mb-1 text-text-secondary">{m.senderRole === 'admin' ? (isAR ? 'الإدارة' : 'Admin') : (isAR ? 'أنت' : 'You')}</p>
              {m.body}
            </div>
          ))}
          {messages.length === 0 && <p className="text-center text-xs text-text-secondary py-6">{isAR ? 'لا توجد رسائل' : 'No messages'}</p>}
        </div>
        <div className="p-4 border-t border-border flex gap-2">
          <input value={body} onChange={e => setBody(e.target.value)} placeholder={isAR ? 'اكتب توضيحك...' : 'Type clarification...'}
            className="flex-1 px-4 py-2.5 bg-surface border border-border rounded-xl outline-none text-sm font-bold text-text-primary" />
          <button onClick={send} disabled={sending || !body.trim()} className="px-4 bg-gold-gradient text-white rounded-xl disabled:opacity-50">
            {sending ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
          </button>
        </div>
      </div>
    </div>
  );
};

export default StudentRequests;
