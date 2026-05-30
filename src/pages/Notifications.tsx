import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '@/App';
import { supabaseService } from '@/lib/supabaseService';
import { AppNotification } from '@/types';
import { Bell, Loader2, CheckCheck, ExternalLink } from 'lucide-react';

const NotificationsInbox: React.FC = () => {
  const { user, lang } = useApp();
  const isAR = lang === 'AR';
  const navigate = useNavigate();
  const [items, setItems] = useState<AppNotification[]>([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    if (!user?.id) return;
    setLoading(true);
    try { setItems(await supabaseService.getMyNotifications(user.id)); }
    catch (e) { console.error('Load notifications failed:', e); }
    setLoading(false);
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [user?.id]);

  const open = async (n: AppNotification) => {
    if (!user?.id) return;
    if (!n.read) {
      try { await supabaseService.markNotificationRead(n.id, user.id); setItems(prev => prev.map(x => x.id === n.id ? { ...x, read: true } : x)); window.dispatchEvent(new Event('notifications-read')); } catch {}
    }
    if (n.link) {
      if (n.link.startsWith('/')) navigate(n.link);
      else window.open(n.link, '_blank');
    }
  };

  const markAll = async () => {
    if (!user?.id) return;
    const unreadIds = items.filter(i => !i.read).map(i => i.id);
    if (unreadIds.length === 0) return;
    try { await supabaseService.markAllNotificationsRead(user.id, unreadIds); setItems(prev => prev.map(x => ({ ...x, read: true }))); window.dispatchEvent(new Event('notifications-read')); } catch (e) { console.error(e); }
  };

  const fmt = (d: string) => new Date(d).toLocaleString(isAR ? 'ar' : 'en', { dateStyle: 'medium', timeStyle: 'short' });
  const unread = items.filter(i => !i.read).length;

  return (
    <div className="max-w-3xl mx-auto space-y-6 animate-in fade-in duration-500 pb-24">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black tracking-tight text-text-primary">{isAR ? 'الإشعارات' : 'Notifications'}</h1>
          <p className="font-medium mt-1 text-text-secondary">{unread > 0 ? (isAR ? `${unread} غير مقروء` : `${unread} unread`) : (isAR ? 'لا جديد' : 'All caught up')}</p>
        </div>
        {unread > 0 && (
          <button onClick={markAll} className="px-4 py-2.5 bg-surface border border-border rounded-2xl text-[10px] font-black uppercase tracking-widest text-text-primary flex items-center gap-1.5 hover:border-primary">
            <CheckCheck size={14} />{isAR ? 'تعليم الكل كمقروء' : 'Mark all read'}
          </button>
        )}
      </div>

      {loading ? (
        <div className="flex justify-center py-20 text-text-secondary"><Loader2 className="animate-spin" /></div>
      ) : items.length === 0 ? (
        <div className="text-center py-20 text-text-secondary"><Bell size={40} className="mx-auto mb-3 opacity-40" /><p className="font-bold text-sm">{isAR ? 'لا توجد إشعارات' : 'No notifications'}</p></div>
      ) : (
        <div className="grid gap-2">
          {items.map(n => (
            <button key={n.id} onClick={() => open(n)}
              className={`text-right p-4 rounded-2xl border transition-all ${n.read ? 'bg-card border-border' : 'bg-primary/5 border-primary/30'}`}>
              <div className="flex items-start gap-3">
                {!n.read && <span className="w-2 h-2 rounded-full bg-[var(--primary)] mt-1.5 shrink-0" />}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-black text-text-primary truncate">{n.title}</h3>
                    {n.link && <ExternalLink size={12} className="text-text-secondary shrink-0" />}
                  </div>
                  <p className="text-xs text-text-secondary mt-1 whitespace-pre-wrap">{n.body}</p>
                  <p className="text-[10px] text-text-secondary font-bold mt-1.5">{fmt(n.createdAt)}</p>
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export default NotificationsInbox;
