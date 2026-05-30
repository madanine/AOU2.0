import React, { useState, useEffect } from 'react';
import { useApp } from '@/App';
import { supabaseService } from '@/lib/supabaseService';
import { Ticket, TicketMessage, MessageCategory } from '@/types';
import { Plus, X, Send, Inbox, Loader2, MessageCircle } from 'lucide-react';

const CATEGORIES: { value: MessageCategory; ar: string; en: string }[] = [
  { value: 'registration', ar: 'التسجيل', en: 'Registration' },
  { value: 'grades', ar: 'الدرجات', en: 'Grades' },
  { value: 'technical', ar: 'تقنية', en: 'Technical' },
  { value: 'general', ar: 'عام', en: 'General' },
];

const statusLabel = (s: string, isAR: boolean) => {
  if (s === 'accepted' || s === 'rejected') return isAR ? 'مغلق' : 'Closed';
  if (s === 'needs_info') return isAR ? 'يحتاج رد' : 'Needs reply';
  if (s === 'in_review') return isAR ? 'مفتوح' : 'Open';
  return isAR ? 'جديد' : 'New';
};
const statusCls = (s: string) => (s === 'accepted' || s === 'rejected') ? 'bg-text-secondary/10 text-text-secondary' : (s === 'needs_info' ? 'bg-purple-500/10 text-purple-500' : 'bg-blue-500/10 text-blue-500');

const StudentMessages: React.FC = () => {
  const { user, lang } = useApp();
  const isAR = lang === 'AR';
  const [items, setItems] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [composeOpen, setComposeOpen] = useState(false);
  const [active, setActive] = useState<Ticket | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [form, setForm] = useState<{ category: MessageCategory; title: string; body: string }>({ category: 'general', title: '', body: '' });

  const flash = (text: string, type: 'success' | 'error') => { setMsg({ text, type }); setTimeout(() => setMsg(null), 3000); };

  const load = async () => {
    setLoading(true);
    try { const all = await supabaseService.getMyTickets(); setItems(all.filter(t => t.kind === 'message')); }
    catch (e) { console.error('Load messages failed:', e); }
    setLoading(false);
  };
  useEffect(() => { load(); }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user?.id || submitting) return;
    if (!form.title.trim() || !form.body.trim()) { flash(isAR ? 'أكمل العنوان والرسالة' : 'Fill subject and message', 'error'); return; }
    setSubmitting(true);
    try {
      await supabaseService.createTicket({
        studentId: user.id, kind: 'message', subtype: form.category,
        title: form.title.trim(), body: form.body.trim(),
      });
      setComposeOpen(false); setForm({ category: 'general', title: '', body: '' });
      flash(isAR ? 'تم إرسال الرسالة' : 'Message sent', 'success');
      await load();
    } catch (err) { console.error(err); flash(isAR ? 'فشل الإرسال' : 'Failed to send', 'error'); }
    finally { setSubmitting(false); }
  };

  const catLabel = (v: string) => { const c = CATEGORIES.find(c => c.value === v); return c ? (isAR ? c.ar : c.en) : v; };

  return (
    <div className="max-w-3xl mx-auto space-y-6 animate-in fade-in duration-500 pb-24">
      {msg && (
        <div className={`fixed top-24 left-1/2 -translate-x-1/2 z-[200] p-4 rounded-2xl border font-black text-xs shadow-2xl ${msg.type === 'success' ? 'bg-green-50 text-green-600 border-green-100' : 'bg-red-500/10 text-red-500 border-red-500/20'}`}>{msg.text}</div>
      )}
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black tracking-tight text-text-primary">{isAR ? 'الرسائل' : 'Messages'}</h1>
          <p className="font-medium mt-1 text-text-secondary">{isAR ? 'تواصل مع الإدارة' : 'Contact administration'}</p>
        </div>
        <button onClick={() => setComposeOpen(true)} className="px-6 py-3 bg-gold-gradient text-white font-black rounded-2xl text-xs uppercase tracking-widest shadow-lg flex items-center gap-2">
          <Plus size={16} /> {isAR ? 'رسالة جديدة' : 'New Message'}
        </button>
      </div>

      {loading ? (
        <div className="flex justify-center py-20 text-text-secondary"><Loader2 className="animate-spin" /></div>
      ) : items.length === 0 ? (
        <div className="text-center py-20 text-text-secondary"><Inbox size={40} className="mx-auto mb-3 opacity-40" /><p className="font-bold text-sm">{isAR ? 'لا توجد رسائل' : 'No messages'}</p></div>
      ) : (
        <div className="grid gap-3">
          {items.map(m => (
            <button key={m.id} onClick={() => setActive(m)} className="text-right bg-card border border-border rounded-2xl p-4 shadow-sm hover:shadow-md transition-all">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded-lg text-[9px] font-black uppercase bg-primary/10 text-[var(--primary)]">{catLabel(m.subtype)}</span>
                    <h3 className="text-sm font-black text-text-primary truncate">{m.title}</h3>
                  </div>
                  <p className="text-xs text-text-secondary mt-1.5 line-clamp-1">{m.body}</p>
                </div>
                <span className={`shrink-0 px-2.5 py-1 rounded-lg text-[9px] font-black uppercase ${statusCls(m.status)}`}>{statusLabel(m.status, isAR)}</span>
              </div>
            </button>
          ))}
        </div>
      )}

      {composeOpen && (
        <div className="fixed inset-0 z-[210] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="bg-card w-full max-w-md rounded-[2rem] border border-border shadow-2xl overflow-hidden">
            <div className="p-5 border-b border-border flex justify-between items-center bg-surface">
              <h2 className="text-base font-black text-text-primary">{isAR ? 'رسالة جديدة' : 'New Message'}</h2>
              <button onClick={() => setComposeOpen(false)} className="text-text-secondary hover:text-red-500"><X size={20} /></button>
            </div>
            <form onSubmit={submit} className="p-5 space-y-3">
              <select value={form.category} onChange={e => setForm({ ...form, category: e.target.value as MessageCategory })}
                className="w-full px-4 py-3 bg-surface border border-border rounded-xl outline-none font-bold text-sm text-text-primary">
                {CATEGORIES.map(c => <option key={c.value} value={c.value}>{isAR ? c.ar : c.en}</option>)}
              </select>
              <input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder={isAR ? 'العنوان' : 'Subject'}
                className="w-full px-4 py-3 bg-surface border border-border rounded-xl outline-none font-bold text-sm text-text-primary" />
              <textarea value={form.body} onChange={e => setForm({ ...form, body: e.target.value })} placeholder={isAR ? 'نص الرسالة' : 'Message'}
                className="w-full px-4 py-3 bg-surface border border-border rounded-xl outline-none text-sm font-bold text-text-primary min-h-[110px]" />
              <button type="submit" disabled={submitting} className="w-full py-3 bg-gold-gradient text-white font-black rounded-xl uppercase text-[10px] tracking-widest shadow-lg flex items-center justify-center gap-2 disabled:opacity-50">
                {submitting ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}{isAR ? 'إرسال' : 'Send'}
              </button>
            </form>
          </div>
        </div>
      )}

      {active && <Thread ticket={active} onClose={() => setActive(null)} />}
    </div>
  );
};

const Thread: React.FC<{ ticket: Ticket; onClose: () => void }> = ({ ticket, onClose }) => {
  const { user, lang } = useApp();
  const isAR = lang === 'AR';
  const [messages, setMessages] = useState<TicketMessage[]>([]);
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const closed = ticket.status === 'accepted' || ticket.status === 'rejected';

  useEffect(() => { supabaseService.getTicketMessages(ticket.id).then(setMessages).catch(() => {}); }, [ticket.id]);

  const send = async () => {
    if (!body.trim() || !user?.id || sending) return;
    setSending(true);
    try {
      await supabaseService.addTicketMessage(ticket.id, user.id, 'student', body.trim());
      setBody(''); setMessages(await supabaseService.getTicketMessages(ticket.id));
    } catch (e) { console.error(e); } finally { setSending(false); }
  };

  return (
    <div className="fixed inset-0 z-[210] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
      <div className="bg-card w-full max-w-md rounded-[2rem] border border-border shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="p-5 border-b border-border flex justify-between items-center bg-surface">
          <h2 className="text-base font-black text-text-primary truncate flex items-center gap-2"><MessageCircle size={18} className="text-[var(--primary)]" />{ticket.title}</h2>
          <button onClick={onClose} className="text-text-secondary hover:text-red-500"><X size={20} /></button>
        </div>
        <div className="p-5 space-y-3 overflow-y-auto flex-1 custom-scrollbar">
          <div className="p-3 rounded-xl text-xs bg-surface border border-border text-text-primary">
            <p className="text-[9px] font-black uppercase mb-1 text-text-secondary">{isAR ? 'أنت' : 'You'}</p>{ticket.body}
          </div>
          {messages.map(m => (
            <div key={m.id} className={`p-3 rounded-xl text-xs ${m.senderRole === 'admin' ? 'bg-primary/10 text-text-primary' : 'bg-surface border border-border text-text-primary'}`}>
              <p className="text-[9px] font-black uppercase mb-1 text-text-secondary">{m.senderRole === 'admin' ? (isAR ? 'الإدارة' : 'Admin') : (isAR ? 'أنت' : 'You')}</p>{m.body}
            </div>
          ))}
        </div>
        {closed ? (
          <div className="p-4 border-t border-border text-center text-xs text-text-secondary font-bold">{isAR ? 'تم إغلاق هذه المحادثة' : 'This conversation is closed'}</div>
        ) : (
          <div className="p-4 border-t border-border flex gap-2">
            <input value={body} onChange={e => setBody(e.target.value)} placeholder={isAR ? 'اكتب رسالتك...' : 'Type a message...'}
              className="flex-1 px-4 py-2.5 bg-surface border border-border rounded-xl outline-none text-sm font-bold text-text-primary" />
            <button onClick={send} disabled={sending || !body.trim()} className="px-4 bg-gold-gradient text-white rounded-xl disabled:opacity-50">
              {sending ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default StudentMessages;
