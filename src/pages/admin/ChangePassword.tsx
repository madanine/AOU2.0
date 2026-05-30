
import React, { useState } from 'react';
import { useApp } from '@/App';
import { storage } from '@/lib/storage';
import { supabase } from '@/lib/supabase';
import { supabaseService } from '@/lib/supabaseService';
import { Lock, KeyRound, CheckCircle, AlertCircle, Save } from 'lucide-react';

const ChangePassword: React.FC = () => {
  const { user, setUser, lang, t } = useApp();
  const [passwordData, setPasswordData] = useState({
    currentPassword: '',
    newPassword: '',
    confirmNewPassword: ''
  });
  const [message, setMessage] = useState<{ text: string, type: 'success' | 'error' } | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  // Authorization check: Only for sub-admins or admins
  const isAuthorized = user?.role === 'admin';
  if (!isAuthorized) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center">
        <Lock className="text-text-secondary opacity-40 mb-4" size={64} />
        <p className="text-text-secondary font-black uppercase tracking-widest">{lang === 'AR' ? 'غير مصرح' : 'Not Authorized'}</p>
      </div>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);

    // 1. تحقق من تطابق الجديدة مع التأكيد
    if (passwordData.newPassword !== passwordData.confirmNewPassword) {
      setMessage({ text: lang === 'AR' ? 'كلمات المرور غير متطابقة' : 'Passwords do not match', type: 'error' });
      setIsLoading(false);
      return;
    }

    // 2. تحقق من الحد الأدنى للطول
    if (passwordData.newPassword.length < 6) {
      setMessage({ text: lang === 'AR' ? 'كلمة المرور يجب أن تكون 6 أحرف على الأقل' : 'Password must be at least 6 characters', type: 'error' });
      setIsLoading(false);
      return;
    }

    try {
      // ✅ AOU 2.0+: نتحقق من الباسوورد الحالي عبر RPC verify_my_password
      //    قبل: signInWithPassword كان يُطلق SIGNED_IN event ثاني → race condition
      //    بعد: RPC يقرأ profile_passwords مباشرة بدون لمس الـ session
      try {
        const valid = await supabaseService.verifyMyPassword(passwordData.currentPassword);
        if (!valid) {
          setMessage({ text: lang === 'AR' ? 'كلمة المرور الحالية غير صحيحة' : 'Current password is incorrect', type: 'error' });
          setIsLoading(false);
          setTimeout(() => setMessage(null), 3000);
          return;
        }
      } catch (verifyErr: any) {
        // Fallback: لو RPC غير موجودة (قبل migration 15) — استخدم signInWithPassword
        const isMissingRpc = verifyErr?.code === 'PGRST202' ||
          (typeof verifyErr?.message === 'string' && verifyErr.message.toLowerCase().includes('not exist'));
        if (!isMissingRpc) throw verifyErr;

        if (user?.email) {
          const { error: verifyErr2 } = await supabase.auth.signInWithPassword({
            email: user.email,
            password: passwordData.currentPassword
          });
          if (verifyErr2) {
            setMessage({ text: lang === 'AR' ? 'كلمة المرور الحالية غير صحيحة' : 'Current password is incorrect', type: 'error' });
            setIsLoading(false);
            setTimeout(() => setMessage(null), 3000);
            return;
          }
        }
      }

      // 3. حدّث Supabase Auth (المصدر الرسمي للـ password)
      const { error } = await supabase.auth.updateUser({ password: passwordData.newPassword });
      if (error) throw error;

      // 4. حدّث profile_passwords (لـ aouadmin view) — اعتبر فشلها تحذيراً لا فشلاً للعملية
      //    Auth هو المصدر الرسمي، لذلك تسجيل الدخول سيعمل. aouadmin قد يرى قيمة قديمة.
      let profilePasswordsSynced = true;
      if (user?.id) {
        try {
          const { error: rpcErr } = await supabase.rpc('update_user_password', {
            p_target_user_id: user.id,
            p_new_password: passwordData.newPassword
          });
          if (rpcErr) throw rpcErr;
        } catch (e) {
          console.warn('Failed to update profile_passwords:', e);
          profilePasswordsSynced = false;
        }
      }

      // ✅ ألغِ جلسات هذا المستخدم على الأجهزة الأخرى، واحمِ الجهاز الحالي من الإخراج
      if (user?.id) {
        try {
          await supabaseService.revokeUserSessions(user.id);
          localStorage.setItem('aou_session_start', String(Date.now()));
        } catch (e) {
          console.warn('Failed to revoke other sessions:', e);
        }
      }

      // 5. حدّث الجلسة المحلية — بدون تخزين password نصاً
      const { password: _removed, ...safeUser } = user!;
      setUser(safeUser as any);
      storage.setAuthUser(safeUser as any);

      setPasswordData({ currentPassword: '', newPassword: '', confirmNewPassword: '' });
      setMessage({
        text: profilePasswordsSynced
          ? (lang === 'AR' ? 'تم تحديث كلمة المرور بنجاح' : 'Password updated successfully')
          : (lang === 'AR' ? 'تم تحديث كلمة المرور (تحذير: تأخر مزامنة السجل)' : 'Password updated (warning: registry sync delayed)'),
        type: profilePasswordsSynced ? 'success' : 'error'
      });
    } catch (err: any) {
      console.error('Password update failed:', err);
      setMessage({ text: err.message || (lang === 'AR' ? 'فشل التحديث' : 'Update failed'), type: 'error' });
    } finally {
      setIsLoading(false);
      setTimeout(() => setMessage(null), 3000);
    }
  };

  return (
    <div className="max-w-xl mx-auto space-y-8 animate-in fade-in duration-500 pb-20">
      <div className="text-center">
        <h1 className="text-3xl font-black tracking-tight" style={{ color: 'var(--text-primary)' }}>{lang === 'AR' ? 'تغيير كلمة المرور' : 'Change My Password'}</h1>
        <p className="font-medium mt-1" style={{ color: 'var(--text-secondary)' }}>{lang === 'AR' ? 'تحديث بيانات الدخول الخاصة بك' : 'Update your personal access credentials'}</p>
      </div>

      {message && (
        <div className={`p-4 rounded-2xl border font-black uppercase tracking-widest text-xs flex items-center justify-center gap-3 animate-in slide-in-from-top-4 ${message.type === 'success' ? 'bg-green-50 text-green-600 border-green-100' : 'bg-red-50 text-red-600 border-red-100'}`}>
          {message.type === 'success' ? <CheckCircle size={18} /> : <AlertCircle size={18} />}
          {message.text}
        </div>
      )}

      <div className="bg-card rounded-[2.5rem] shadow-xl border p-10 space-y-6" style={{ borderColor: 'var(--border-color)' }}>
        <div className="flex items-center gap-4 mb-4">
          <div className="w-12 h-12 rounded-2xl bg-primary/10 text-primary flex items-center justify-center">
            <KeyRound size={24} />
          </div>
          <div>
            <p className="text-[10px] font-black uppercase tracking-widest leading-none" style={{ color: 'var(--text-secondary)' }}>{lang === 'AR' ? 'حساب المسؤول' : 'Admin Account'}</p>
            <h3 className="font-black mt-1" style={{ color: 'var(--text-primary)' }}>{user?.fullName}</h3>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="space-y-1">
            <label className="text-[10px] font-black uppercase ms-1" style={{ color: 'var(--text-secondary)' }}>{lang === 'AR' ? 'كلمة المرور الحالية' : 'Current Password'}</label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary opacity-50" size={18} />
              <input
                type="password"
                required
                value={passwordData.currentPassword}
                onChange={(e) => setPasswordData({ ...passwordData, currentPassword: e.target.value })}
                className="w-full pl-10 pr-4 py-4 bg-surface border border-border rounded-2xl focus:ring-2 focus:ring-[var(--primary)] outline-none text-sm font-bold text-text-primary"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-[10px] font-black uppercase ms-1" style={{ color: 'var(--text-secondary)' }}>{lang === 'AR' ? 'كلمة المرور الجديدة' : 'New Password'}</label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary opacity-50" size={18} />
              <input
                type="password"
                required
                value={passwordData.newPassword}
                onChange={(e) => setPasswordData({ ...passwordData, newPassword: e.target.value })}
                className="w-full pl-10 pr-4 py-4 bg-surface border border-border rounded-2xl focus:ring-2 focus:ring-[var(--primary)] outline-none text-sm font-bold text-text-primary"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-[10px] font-black uppercase ms-1" style={{ color: 'var(--text-secondary)' }}>{lang === 'AR' ? 'تأكيد كلمة المرور الجديدة' : 'Confirm New Password'}</label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary opacity-50" size={18} />
              <input
                type="password"
                required
                value={passwordData.confirmNewPassword}
                onChange={(e) => setPasswordData({ ...passwordData, confirmNewPassword: e.target.value })}
                className="w-full pl-10 pr-4 py-4 bg-surface border border-border rounded-2xl focus:ring-2 focus:ring-[var(--primary)] outline-none text-sm font-bold text-text-primary"
              />
            </div>
          </div>

          <button
            type="submit"
            className="w-full py-5 bg-gold-gradient text-white font-black rounded-2xl shadow-2xl hover:brightness-110 active:scale-[0.98] transition-all text-xs uppercase tracking-widest mt-4 flex items-center justify-center gap-3"
          >
            <Save size={18} />
            {lang === 'AR' ? 'تحديث كلمة المرور' : 'Update Password'}
          </button>
        </form>
      </div>
    </div>
  );
};

export default ChangePassword;
