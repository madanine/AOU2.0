import React, { useState, useEffect, useMemo } from 'react';
import { useApp } from '@/App';
import { storage } from '@/lib/storage';
import { supabaseService } from '@/lib/supabaseService';
import { Ticket, TicketMessage, TicketStatus, TicketKind, User } from '@/types';
import { Search, X, Send, Inbox, Loader2, Filter, MessageCircle } from 'lucide-react';

const STATUS_META: Record<TicketStatus, { ar: string; en: string; cls: string }> = {
  new: { ar: 'جديد', en: 'New', cls: 'bg-blue-500/10 text-blue-500' },
  in_review: { ar: 'قيد المراجعة', en: 'In Review', cls: 'bg-amber-500/10 text-amber-500' },
  needs_info: { ar: 'يحتاج توضيح', en: 'Needs Info', cls: 'bg-purple-500/10 text-purple-500' },
  accepted: { ar: 'مقبول', en: 'Accepted', cls: 'bg-success/10 text-success' },
  rejected: { ar: 'مرفوض', en: 'Rejected', cls: 'bg-red-500/10 text-red-500' },
};
const ALL_STATUSES: TicketStatus[] = ['new', 'in_review', 'needs_info', 'accepted', 'rejected'];

const TicketsAdmin: React.FC<{ kind: TicketKind }> = ({ kind }) => {
  const { lang } = useApp();
  const isAR = lang === 'AR';
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<'all' | TicketStatus>('all');
  const [subtypeFilter, setSubtypeFilter] = useState<'all' | string>('all');
  const [search, setSearch] = useState('');
  const [sortDesc, setSortDesc] = useState(true);
  const [active, setActive] = useState<Ticket | null>(null);

  const users = storage.getUsers();
  const userMap = useMemo(() => {
    const m: Record<string, User> = {};
    users.forEach(u => { m[u.id] = u; });
    return m;
  }, [users.length]);
  const courses = storage.getCourses();

  const load = async () => {
    setLoading(true);
    try {
      const data = await supabaseService.getTicketsForAdmin(kind);
      setTickets(data.map(t => {
        const u = userMap[t.studentId];
        return { ...t, studentName: u?.fullName, studentUniversityId: u?.universityId };
      }));
    } catch (e) {
      console.error('Load tickets failed:', e);
    }
    setLoading(false);
  };

  useEffect(() => { load(); /* eslint-disable-next-line */ }, [kind]);

  const subtypes = useMemo(() => Array.from(new Set(tickets.map(t => t.subtype))), [tickets]);

  const filtered = tickets
    .filter(t => statusFilter === 'all' || t.status === statusFilter)
    .filter(t => subtypeFilter === 'all' || t.subtype === subtypeFilter)
    .filter(t => {
      if (!search.trim()) return true;
      const u = userMap[t.studentId];
      const q = search.toLowerCase();
      return (u?.fullName || '').toLowerCase().includes(q) || (u?.universityId || '').toLowerCase().includes(q);
    })
    .sort((a, b) => sortDesc
      ? new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
      : new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime());

  const courseName = (id?: string | null) => {
    if (!id) return '';
    const c = courses.find(c => c.id === id);
    return c ? (isAR ? (c.title_ar || c.title) : c.title) : '';
  };

  const title = kind === 'appeal'
    ? (isAR ? 'اعتراضات الدرجات' : 'Grade Appeals')
    : kind === 'message'
      ? (isAR ? 'الرسائل الواردة' : 'Messages')
      : (isAR ? 'طلبات الطلاب' : 'Student Requests');

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <div>
        <h1 className="text-3xl font-black tracking-tight text-text-primary">{title}</h1>
        <p className="font-medium mt-1 text-text-secondary">{isAR ? 'مراجعة الطلبات والرد عليها وتحديد حالتها' : 'Review, respond and set status'}</p>
      </div>

      {/* الفلاتر */}
      <div className="bg-card border border-border rounded-2xl p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary" size={16} />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder={isAR ? 'بحث بالاسم أو الرقم الجامعي' : 'Search name / university ID'}
            className="w-full pl-9 pr-3 py-2.5 bg-surface border border-border rounded-xl outline-none text-sm font-bold text-text-primary" />
        </div>
        <select value={statusFilter} onChange={e => setStatusFilter(e.target.value as any)}
          className="px-3 py-2.5 bg-surface border border-border rounded-xl outline-none text-xs font-bold text-text-primary">
          <option value="all">{isAR ? 'كل الحالات' : 'All statuses'}</option>
          {ALL_STATUSES.map(s => <option key={s} value={s}>{isAR ? STATUS_META[s].ar : STATUS_META[s].en}</option>)}
        </select>
        {subtypes.length > 1 && (
          <select value={subtypeFilter} onChange={e => setSubtypeFilter(e.target.value)}
            className="px-3 py-2.5 bg-surface border border-border rounded-xl outline-none text-xs font-bold text-text-primary">
            <option value="all">{isAR ? 'كل الأنواع' : 'All types'}</option>
            {subtypes.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        )}
        <button onClick={() => setSortDesc(!sortDesc)} className="px-3 py-2.5 bg-surface border border-border rounded-xl text-xs font-bold text-text-secondary flex items-center gap-1">
          <Filter size={14} />{sortDesc ? (isAR ? 'الأحدث' : 'Newest') : (isAR ? 'الأقدم' : 'Oldest')}
        </button>
      </div>

      {loading ? (
        <div className="flex justify-center py-20 text-text-secondary"><Loader2 className="animate-spin" /></div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-20 text-text-secondary">
          <Inbox size={40} className="mx-auto mb-3 opacity-40" />
          <p className="font-bold text-sm">{isAR ? 'لا توجد عناصر' : 'No items'}</p>
        </div>
      ) : (
        <div className="grid gap-3">
          {filtered.map(tk => {
            const sm = STATUS_META[tk.status];
            return (
              <button key={tk.id} onClick={() => setActive(tk)} className="text-right bg-card border border-border rounded-2xl p-4 shadow-sm hover:shadow-md transition-all">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-sm font-black text-text-primary truncate">{tk.title}</h3>
                      <span className="text-[10px] font-bold text-text-secondary">{tk.studentName} · {tk.studentUniversityId}</span>
                    </div>
                    {tk.courseId && <p className="text-[11px] text-text-secondary mt-0.5 font-bold">{courseName(tk.courseId)}</p>}
                    <p className="text-xs text-text-secondary mt-1.5 line-clamp-1">{tk.body}</p>
                  </div>
                  <span className={`shrink-0 px-2.5 py-1 rounded-lg text-[9px] font-black uppercase ${sm.cls}`}>{isAR ? sm.ar : sm.en}</span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {active && <RespondModal ticket={active} courseName={courseName(active.courseId)} onClose={() => setActive(null)} onUpdated={load} />}
    </div>
  );
};

const RespondModal: React.FC<{ ticket: Ticket; courseName: string; onClose: () => void; onUpdated: () => void }> = ({ ticket, courseName, onClose, onUpdated }) => {
  const { user, lang } = useApp();
  const isAR = lang === 'AR';
  const [status, setStatus] = useState<TicketStatus>(ticket.status === 'new' ? 'in_review' : ticket.status);
  const [response, setResponse] = useState(ticket.adminResponse || '');
  const [saving, setSaving] = useState(false);
  const [messages, setMessages] = useState<TicketMessage[]>([]);
  const [reply, setReply] = useState('');

  useEffect(() => {
    supabaseService.getTicketMessages(ticket.id).then(setMessages).catch(() => {});
  }, [ticket.id]);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await supabaseService.updateTicket(ticket.id, { status, adminResponse: response.trim() || null });
      if (reply.trim() && user?.id) {
        await supabaseService.addTicketMessage(ticket.id, user.id, 'admin', reply.trim());
      }
      onUpdated();
      onClose();
    } catch (e) {
      console.error('Update ticket failed:', e);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[210] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
      <div className="bg-card w-full max-w-lg rounded-[2rem] border border-border shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
        <div className="p-5 border-b border-border flex justify-between items-center bg-surface">
          <h2 className="text-base font-black text-text-primary truncate">{ticket.title}</h2>
          <button onClick={onClose} className="text-text-secondary hover:text-red-500"><X size={20} /></button>
        </div>
        <div className="p-5 space-y-4 overflow-y-auto flex-1 custom-scrollbar">
          <div className="text-xs space-y-1">
            <p className="font-bold text-text-primary">{ticket.studentName} · {ticket.studentUniversityId}</p>
            {courseName && <p className="text-text-secondary">{courseName}</p>}
          </div>
          <div className="p-3 bg-surface rounded-xl border border-border">
            <p className="text-[9px] font-black uppercase tracking-widest text-text-secondary mb-1">{isAR ? 'تفاصيل الطلب' : 'Details'}</p>
            <p className="text-sm text-text-primary whitespace-pre-wrap">{ticket.body}</p>
          </div>

          {messages.length > 0 && (
            <div className="space-y-2">
              <p className="text-[9px] font-black uppercase tracking-widest text-text-secondary flex items-center gap-1"><MessageCircle size={12} />{isAR ? 'المحادثة' : 'Conversation'}</p>
              {messages.map(m => (
                <div key={m.id} className={`p-2.5 rounded-xl text-xs ${m.senderRole === 'admin' ? 'bg-primary/10' : 'bg-surface border border-border'}`}>
                  <span className="text-[9px] font-black uppercase text-text-secondary block mb-0.5">{m.senderRole === 'admin' ? (isAR ? 'الإدارة' : 'Admin') : (isAR ? 'الطالب' : 'Student')}</span>
                  {m.body}
                </div>
              ))}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase tracking-widest text-text-secondary ml-1">{isAR ? 'الحالة' : 'Status'}</label>
            <select value={status} onChange={e => setStatus(e.target.value as TicketStatus)}
              className="w-full px-4 py-3 bg-surface border border-border rounded-xl outline-none font-bold text-sm text-text-primary">
              {ALL_STATUSES.map(s => <option key={s} value={s}>{isAR ? STATUS_META[s].ar : STATUS_META[s].en}</option>)}
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase tracking-widest text-text-secondary ml-1">{isAR ? 'رد الإدارة (يظهر للطالب)' : 'Admin Response (visible to student)'}</label>
            <textarea value={response} onChange={e => setResponse(e.target.value)}
              className="w-full px-4 py-3 bg-surface border border-border rounded-xl outline-none text-sm font-bold text-text-primary min-h-[90px]"
              placeholder={isAR ? 'اكتب ردك...' : 'Write your response...'} />
          </div>

          {status === 'needs_info' && (
            <div className="space-y-1.5">
              <label className="text-[10px] font-black uppercase tracking-widest text-text-secondary ml-1">{isAR ? 'رسالة للطالب (اختياري)' : 'Message to student (optional)'}</label>
              <input value={reply} onChange={e => setReply(e.target.value)}
                className="w-full px-4 py-2.5 bg-surface border border-border rounded-xl outline-none text-sm font-bold text-text-primary"
                placeholder={isAR ? 'ما التوضيح المطلوب؟' : 'What clarification is needed?'} />
            </div>
          )}
        </div>
        <div className="p-4 border-t border-border flex gap-3">
          <button onClick={onClose} className="flex-1 py-3 bg-surface text-text-secondary font-black rounded-xl uppercase text-[10px] tracking-widest border border-border">{isAR ? 'إلغاء' : 'Cancel'}</button>
          <button onClick={save} disabled={saving} className="flex-1 py-3 bg-gold-gradient text-white font-black rounded-xl uppercase text-[10px] tracking-widest shadow-lg flex items-center justify-center gap-2 disabled:opacity-50">
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}{isAR ? 'حفظ' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
};

export const AdminRequests: React.FC = () => <TicketsAdmin kind="request" />;
export const AdminAppeals: React.FC = () => <TicketsAdmin kind="appeal" />;
export const AdminMessages: React.FC = () => <TicketsAdmin kind="message" />;
