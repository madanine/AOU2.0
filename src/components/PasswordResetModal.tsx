import React, { useState } from 'react';
import { X, Key, Eye, EyeOff, AlertCircle, CheckCircle, Save } from 'lucide-react';
import { supabaseService } from '@/lib/supabaseService';
import { useApp } from '@/App';
import { logAudit } from '@/lib/auditLog';

/**
 * ✅ AOU 2.0: PasswordResetModal
 *
 * Modal آمن لتغيير password مستخدم آخر بدون عرض الباسوورد القديم.
 * يستخدمه:
 *   - aouadmin (يقدر يفتح modal للجميع، ويقدر يرى القديم في صفحة Students)
 *   - admin مع permissions.passwords (يقدر يفتح فقط للطلاب، لا يرى القديم أبداً)
 *
 * الـ Edge Function `update-user-password` يتحقق من الصلاحيات على السيرفر.
 */

interface PasswordResetModalProps {
  isOpen: boolean;
  onClose: () => void;
  targetUserId: string;
  targetUserName: string;
  targetUserRole: string;  // للعرض فقط
  lang: 'AR' | 'EN';
  onSuccess?: () => void;
}

const PasswordResetModal: React.FC<PasswordResetModalProps> = ({
  isOpen,
  onClose,
  targetUserId,
  targetUserName,
  targetUserRole,
  lang,
  onSuccess
}) => {
  const { user: currentUser } = useApp();
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [message, setMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);

    if (newPassword.length < 6) {
      setMessage({ text: lang === 'AR' ? 'كلمة المرور يجب 6 أحرف على الأقل' : 'Password must be at least 6 characters', type: 'error' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setMessage({ text: lang === 'AR' ? 'كلمات المرور غير متطابقة' : 'Passwords do not match', type: 'error' });
      return;
    }

    setIsLoading(true);
    try {
      await supabaseService.adminResetUserPassword(targetUserId, newPassword);
      if (currentUser) logAudit({ adminId: currentUser.id, adminName: currentUser.fullName, action: 'reset_password', targetType: targetUserRole, targetId: targetUserId, details: { targetName: targetUserName } });
      setMessage({ text: lang === 'AR' ? 'تم تغيير كلمة المرور بنجاح' : 'Password reset successfully', type: 'success' });
      setNewPassword('');
      setConfirmPassword('');
      if (onSuccess) onSuccess();
      setTimeout(() => {
        setMessage(null);
        onClose();
      }, 1500);
    } catch (err: any) {
      const msg = err?.message || (lang === 'AR' ? 'فشل تغيير كلمة المرور' : 'Failed to reset password');
      // ترجمة بعض رسائل السيرفر للعربية
      let displayMsg = msg;
      if (msg.includes('Forbidden') || msg.includes('permission')) {
        displayMsg = lang === 'AR' ? 'ليس لديك صلاحية تغيير هذه الكلمة' : 'You do not have permission to change this password';
      } else if (msg.includes('not found')) {
        displayMsg = lang === 'AR' ? 'المستخدم غير موجود' : 'User not found';
      }
      setMessage({ text: displayMsg, type: 'error' });
    } finally {
      setIsLoading(false);
    }
  };

  const handleClose = () => {
    setNewPassword('');
    setConfirmPassword('');
    setMessage(null);
    onClose();
  };

  const inputClasses = "w-full pl-10 pr-12 py-3 bg-surface border border-border rounded-2xl focus:ring-2 focus:ring-primary outline-none text-sm font-bold text-text-primary";

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in">
      <div className="w-full max-w-md bg-card rounded-[2rem] border border-border shadow-2xl overflow-hidden animate-in zoom-in-95">
        {/* Header */}
        <div className="p-6 border-b border-border flex justify-between items-center">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/10 text-amber-500 flex items-center justify-center">
              <Key size={20} />
            </div>
            <div>
              <h2 className="text-base font-black text-text-primary">
                {lang === 'AR' ? 'تغيير كلمة المرور' : 'Reset Password'}
              </h2>
              <p className="text-[10px] font-bold text-text-secondary mt-0.5">
                {targetUserName} · {targetUserRole}
              </p>
            </div>
          </div>
          <button
            onClick={handleClose}
            className="text-text-secondary hover:text-red-500 transition-colors p-2"
          >
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {/* Notice: لا يقدر يرى القديم */}
          <div className="p-3 bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/20 rounded-xl text-amber-700 dark:text-amber-400 text-[11px] font-bold flex items-start gap-2">
            <AlertCircle size={14} className="shrink-0 mt-0.5" />
            <span>
              {lang === 'AR'
                ? 'لا يمكنك الاطلاع على كلمة المرور السابقة. ستُستبدل بالقيمة الجديدة فقط.'
                : 'You cannot view the previous password. It will be replaced with the new value only.'}
            </span>
          </div>

          {message && (
            <div className={`p-3 rounded-xl border text-xs font-black flex items-center justify-center gap-2 ${
              message.type === 'success'
                ? 'bg-green-50 dark:bg-green-500/10 border-green-200 dark:border-green-500/20 text-green-600 dark:text-green-400'
                : 'bg-red-50 dark:bg-red-500/10 border-red-200 dark:border-red-500/20 text-red-600 dark:text-red-400'
            }`}>
              {message.type === 'success' ? <CheckCircle size={16} /> : <AlertCircle size={16} />}
              {message.text}
            </div>
          )}

          {/* New password */}
          <div className="space-y-1">
            <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">
              {lang === 'AR' ? 'كلمة المرور الجديدة' : 'New Password'}
            </label>
            <div className="relative">
              <Key className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary opacity-50" size={16} />
              <input
                type={showNew ? 'text' : 'password'}
                required
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className={inputClasses}
                dir="ltr"
              />
              <button
                type="button"
                onClick={() => setShowNew(!showNew)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-text-secondary opacity-50 hover:opacity-100"
              >
                {showNew ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          {/* Confirm */}
          <div className="space-y-1">
            <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">
              {lang === 'AR' ? 'تأكيد كلمة المرور' : 'Confirm Password'}
            </label>
            <div className="relative">
              <Key className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary opacity-50" size={16} />
              <input
                type={showConfirm ? 'text' : 'password'}
                required
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className={inputClasses}
                dir="ltr"
              />
              <button
                type="button"
                onClick={() => setShowConfirm(!showConfirm)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-text-secondary opacity-50 hover:opacity-100"
              >
                {showConfirm ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          {/* Submit */}
          <button
            type="submit"
            disabled={isLoading}
            className="w-full py-3 bg-gold-gradient text-white font-black rounded-2xl shadow-premium hover:shadow-premium-hover active:scale-95 transition-all flex items-center justify-center gap-2 disabled:opacity-50 text-xs uppercase tracking-widest mt-2"
          >
            <Save size={16} />
            {isLoading
              ? (lang === 'AR' ? 'جاري الحفظ...' : 'Saving...')
              : (lang === 'AR' ? 'تغيير كلمة المرور' : 'Reset Password')}
          </button>
        </form>
      </div>
    </div>
  );
};

export default PasswordResetModal;
