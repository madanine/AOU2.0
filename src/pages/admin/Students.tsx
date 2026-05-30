import React, { useState } from 'react';
import { useApp } from '@/App';
import { storage } from '@/lib/storage';
import { supabaseService } from '@/lib/supabaseService';
import { User, Major } from '@/types';
import { Plus, Edit2, Trash2, X, Users, Save, Search, UserMinus, UserCheck, ShieldAlert, Key, Globe, Calendar, KeyRound } from 'lucide-react';
import { COUNTRIES, getCountryName } from '@/lib/countries';
import PasswordResetModal from '@/components/PasswordResetModal';
import { compareArabicNames } from '@/lib/sortUtils';
import { logAudit } from '@/lib/auditLog';

const AdminStudents: React.FC = () => {
  const { t, lang, isDarkMode, user } = useApp();
  const isMasterAdmin = user?.universityId === 'aouadmin';
  // ✅ admin مع full_access أو permissions.passwords يقدر يغير passwords الطلاب
  // (دون رؤية القديم — PasswordResetModal لا يعرضه أبداً)
  const canResetPasswords = isMasterAdmin
    || user?.fullAccess === true
    || user?.permissions?.passwords === true;

  const [resetModalState, setResetModalState] = useState<{ user: User } | null>(null);
  const [users, setUsers] = useState<User[]>(storage.getUsers());
  const [searchTerm, setSearchTerm] = useState('');
  const [sortOrder, setSortOrder] = useState<'default' | 'A-Z' | 'newest'>('default');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 20;

  const [formData, setFormData] = useState<Partial<User>>({
    fullName: '',
    universityId: '',
    email: '',
    phone: '',
    major: '',
    nationality: '',
    passportNumber: '',
    dateOfBirth: '',
    gender: '' as 'male' | 'female' | '',
    password: ''
  });

  const [nationalitySearch, setNationalitySearch] = useState('');
  const [showNationalityDropdown, setShowNationalityDropdown] = useState(false);

  const students = users.filter(u => u.role === 'student');
  const filteredStudentsUnsorted = students.filter(s =>
    s.fullName.toLowerCase().includes(searchTerm.toLowerCase()) ||
    s.universityId.toLowerCase().includes(searchTerm.toLowerCase()) ||
    s.email.toLowerCase().includes(searchTerm.toLowerCase())
  );

  // ✅ AOU 2.0: الترتيب الأبجدي default (أ-ي / A-Z) في كل مكان فيه أسماء طلاب
  const filteredStudents = [...filteredStudentsUnsorted].sort((a, b) => {
    if (sortOrder === 'newest') return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    // default = A-Z (أ-ي): يستخدم Intl Collator العربي
    return compareArabicNames(a.fullName, b.fullName);
  });

  const totalPages = Math.ceil(filteredStudents.length / itemsPerPage);
  const paginatedStudents = filteredStudents.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  const handleToggleStatus = async (id: string) => {
    const targetUser = users.find(u => u.id === id);
    if (!targetUser) return;
    
    const updatedUser = { ...targetUser, isDisabled: !targetUser.isDisabled };
    
    try {
      await storage.saveUser(updatedUser);
      setUsers(prev => prev.map(u => u.id === id ? updatedUser : u));
    } catch (err: any) {
      console.error('Toggle status failed:', err);
      setActionError(lang === 'AR' ? 'فشل تغيير حالة الطالب' : 'Failed to toggle status');
    }
  };

  const handleOpenAdd = () => {
    setEditingUser(null);
    setFormData({ fullName: '', universityId: '', email: '', phone: '', major: '', nationality: '', dateOfBirth: '', gender: '', password: '' });
    setNationalitySearch('');
    setIsModalOpen(true);
  };

  const handleOpenEdit = (user: User) => {
    setEditingUser(user);
    setFormData({ ...user });
    setNationalitySearch(user.nationality ? getCountryName(user.nationality, lang) : '');
    setIsModalOpen(true);
  };

  const handleDelete = async (id: string) => {
    const confirmMsg = lang === 'AR' ? 'هل أنت متأكد من حذف هذا الطالب نهائياً؟' : 'Are you sure you want to permanently delete this student?';
    if (confirm(confirmMsg)) {
      try {
        setActionError('');
        const target = users.find(u => u.id === id);
        const updated = await storage.deleteUser(id);
        setUsers(updated);
        if (user) logAudit({ adminId: user.id, adminName: user.fullName, action: 'delete_student', targetType: 'student', targetId: id, details: { studentName: target?.fullName } });
      } catch (err: any) {
        setActionError(err?.message || (lang === 'AR' ? 'فشل حذف الطالب' : 'Failed to delete student'));
      }
    }
  };

  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState<string>('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setActionError('');
    try {
      const email = formData.email || `${formData.universityId}@aou.edu`;

      if (!editingUser) {
        // ============================================================
        // ✅ AOU 2.0: إنشاء طالب جديد عبر Edge Function admin-create-user
        //    يُنشئ Auth user + profile + profile_passwords في عملية واحدة
        //    الطالب يقدر يدخل مباشرة بالـ email + password المُدخل
        // ============================================================
        if (!formData.password) {
          setActionError(lang === 'AR' ? 'كلمة المرور مطلوبة عند إنشاء طالب جديد' : 'Password is required when creating a new student');
          setIsSaving(false);
          return;
        }

        const result = await supabaseService.adminCreateUser({
          email,
          password: formData.password,
          userData: {
            full_name: formData.fullName!,
            university_id: formData.universityId!,
            role: 'student',
            phone: formData.phone,
            major: formData.major as any,
            nationality: formData.nationality,
            date_of_birth: formData.dateOfBirth,
            passport_number: formData.passportNumber,
            gender: (formData.gender || undefined) as any
          }
        });

        // أضف الطالب الجديد للـ state محلياً
        const newUser: User = {
          id: result.user.id,
          email,
          fullName: formData.fullName!,
          universityId: formData.universityId!,
          role: 'student',
          phone: formData.phone || '',
          major: (formData.major || '') as any,
          nationality: formData.nationality,
          dateOfBirth: formData.dateOfBirth,
          passportNumber: formData.passportNumber,
          gender: (formData.gender || undefined) as any,
          password: isMasterAdmin ? formData.password : undefined,
          isDisabled: false,
          createdAt: new Date().toISOString()
        };
        setUsers(prev => [...prev, newUser]);
        setIsModalOpen(false);
        return;
      }

      // ============================================================
      // ✅ تعديل طالب موجود
      // ============================================================
      const userToSave: User = { ...editingUser, ...formData, email } as User;

      // إذا تُركت فارغة عند التعديل، احتفظ بالقديمة
      const newPasswordEntered = !!formData.password;
      if (!newPasswordEntered) {
        userToSave.password = editingUser.password;
      }

      // 1. احفظ بيانات profile (بدون password — له مسار منفصل)
      await storage.saveUser(userToSave);

      // 2. لو أُدخلت كلمة مرور جديدة، حدّث Supabase Auth + profile_passwords
      if (newPasswordEntered && userToSave.id) {
        try {
          await supabaseService.adminResetUserPassword(userToSave.id, formData.password!);
          if (user) logAudit({ adminId: user.id, adminName: user.fullName, action: 'reset_password', targetType: 'student', targetId: userToSave.id, details: { studentName: userToSave.fullName } });
        } catch (authErr: any) {
          console.warn('Auth password update failed:', authErr.message);
          setActionError(lang === 'AR' ? 'فشل تحديث كلمة المرور' : 'Password update failed');
        }
      }

      // تحديث الـ state محلياً
      setUsers(prev => prev.map(u => u.id === userToSave.id ? userToSave : u));
      setIsModalOpen(false);
    } catch (err: any) {
      console.error('Save failed:', err);
      const msg = err?.message || '';
      if (msg.includes('already exists') || msg.includes('Email already') || msg.includes('University ID')) {
        setActionError(lang === 'AR' ? 'الإيميل أو الرقم الجامعي مستخدم مسبقاً' : 'Email or University ID already in use');
      } else {
        setActionError(lang === 'AR' ? 'فشل حفظ البيانات' : 'Failed to save');
      }
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <h1 className="text-title tracking-tight">{t.students}</h1>
          <p className="font-medium text-text-secondary mt-1">
            {lang === 'AR' ? 'إدارة سجلات الطلاب والتحكم في صلاحيات الدخول' : 'Manage student records and access control'}
          </p>
        </div>
        <button
          onClick={handleOpenAdd}
          className="px-6 py-3 rounded-2xl font-black bg-gold-gradient shadow-premium hover:shadow-premium-hover active:scale-95 transition-all flex items-center gap-2 uppercase text-xs tracking-widest text-white"
        >
          <Plus size={20} />
          {lang === 'AR' ? 'إضافة طالب' : 'Add Student'}
        </button>
      </div>

      {actionError && (
        <div className="p-4 rounded-2xl border border-red-500/20 bg-red-500/10 text-red-500 font-bold text-sm flex items-center justify-between gap-4">
          <span className="flex items-center gap-2">
            <ShieldAlert size={18} className="shrink-0" />
            {actionError}
          </span>
          <button
            type="button"
            onClick={() => setActionError('')}
            className="text-red-400 hover:text-red-600 font-black text-lg leading-none"
          >
            ×
          </button>
        </div>
      )}

      <div className="flex flex-col md:flex-row gap-4 mb-4">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-text-secondary" size={18} />
          <input
            type="text"
            placeholder={t.search}
            value={searchTerm}
            onChange={(e) => {
              setSearchTerm(e.target.value);
              setCurrentPage(1);
            }}
            className="w-full pl-12 pr-4 py-3 bg-card border border-border rounded-2xl outline-none font-bold text-xs transition-all text-text-primary focus:ring-2 focus:ring-primary focus:bg-surface"
          />
        </div>
        
        <div className="flex items-center gap-2 bg-card px-4 py-3 rounded-2xl border border-border w-fit">
          <span className="text-[10px] font-black text-text-secondary uppercase">{lang === 'AR' ? 'فرزبـ:' : 'Sort By:'}</span>
          <select
            className="bg-transparent outline-none font-bold text-xs text-text-primary"
            value={sortOrder}
            onChange={e => setSortOrder(e.target.value as 'default' | 'A-Z' | 'newest')}
          >
            <option value="default">{lang === 'AR' ? 'الافتراضي' : 'Default'}</option>
            <option value="A-Z">{lang === 'AR' ? 'أبجدياً (أ-ي)' : 'A-Z'}</option>
            <option value="newest">{lang === 'AR' ? 'الأحدث' : 'Newest'}</option>
          </select>
        </div>
      </div>

      <div className="rounded-[2.5rem] bg-card border border-border overflow-hidden overflow-x-auto shadow-sm">
        <table className="w-full text-left" dir={lang === 'AR' ? 'rtl' : 'ltr'}>
          <thead>
            <tr className="border-b border-border bg-surface">
              <th className="px-6 py-5 text-[10px] font-black uppercase tracking-widest text-text-secondary">{t.fullName}</th>
              <th className="px-6 py-5 text-[10px] font-black uppercase tracking-widest text-text-secondary">{t.universityId}</th>
              <th className="px-6 py-5 text-[10px] font-black uppercase tracking-widest text-text-secondary">{t.nationality}</th>
              <th className="px-6 py-5 text-[10px] font-black uppercase tracking-widest text-text-secondary">{(t as any).gender}</th>
              <th className="px-6 py-5 text-[10px] font-black uppercase tracking-widest text-text-secondary">{t.dateOfBirth}</th>
              <th className="px-6 py-5 text-[10px] font-black uppercase tracking-widest text-text-secondary">{lang === 'AR' ? 'الحالة' : 'Status'}</th>
              <th className="px-6 py-5"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {paginatedStudents.map(student => (
              <tr
                key={student.id}
                className={`transition-colors ${student.isDisabled ? 'opacity-50 grayscale bg-surface' : 'hover:bg-surface'}`}
              >
                <td className="px-6 py-4">
                  <div className="flex flex-col">
                    <span className="font-bold text-text-primary">{student.fullName}</span>
                    <span className="text-[10px] font-medium text-text-secondary">{student.email}</span>
                  </div>
                </td>
                <td className="px-6 py-4">
                  <span className="font-mono text-xs font-bold text-text-secondary">{student.universityId}</span>
                </td>
                <td className="px-6 py-4">
                  <span className="text-[10px] font-bold text-text-secondary">
                    {student.nationality ? getCountryName(student.nationality, lang) : '—'}
                  </span>
                </td>
                <td className="px-6 py-4">
                  <span className="text-[10px] font-bold text-text-secondary">
                    {student.gender ? ((t as any)[student.gender] || student.gender) : '—'}
                  </span>
                </td>
                <td className="px-6 py-4">
                  <span className="text-[10px] font-mono font-bold text-text-secondary">
                    {student.dateOfBirth || '—'}
                  </span>
                </td>
                <td className="px-6 py-4">
                  <span className={`px-3 py-1 rounded-lg text-[9px] font-black uppercase tracking-widest ${student.isDisabled ? 'bg-red-500/10 text-red-500' : 'bg-success/10 text-success'}`}>
                    {student.isDisabled ? (lang === 'AR' ? 'معطل' : 'Disabled') : (lang === 'AR' ? 'نشط' : 'Active')}
                  </span>
                </td>
                <td className="px-6 py-4">
                  <div className="flex items-center justify-end gap-2">
                    <button
                      onClick={() => handleToggleStatus(student.id)}
                      className={`p-2 rounded-xl transition-all border ${student.isDisabled ? 'text-success bg-success/10 border-success/20 hover:bg-success/20' : 'text-amber-500 bg-amber-500/10 border-amber-500/20 hover:bg-amber-500/20'}`}
                      title={student.isDisabled ? t.enable : t.disable}
                    >
                      {student.isDisabled ? <UserCheck size={18} /> : <UserMinus size={18} />}
                    </button>
                    {/* ✅ Reset Password: للـ aouadmin و admin مع صلاحية passwords */}
                    {canResetPasswords && !isMasterAdmin && (
                      <button
                        onClick={() => setResetModalState({ user: student })}
                        className="p-2 transition-all border border-amber-500/20 text-amber-500 rounded-xl hover:bg-amber-500/10"
                        title={lang === 'AR' ? 'تغيير كلمة المرور' : 'Reset Password'}
                      >
                        <KeyRound size={18} />
                      </button>
                    )}
                    <button
                      onClick={() => handleOpenEdit(student)}
                      className="p-2 transition-all border border-border text-text-secondary rounded-xl hover:bg-primary/5 hover:text-primary hover:border-primary/20"
                    >
                      <Edit2 size={18} />
                    </button>
                    <button
                      onClick={() => handleDelete(student.id)}
                      className="p-2 transition-all border border-red-500/10 rounded-xl text-red-500 hover:bg-red-500/10"
                    >
                      <Trash2 size={18} />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {filteredStudents.length === 0 && (
          <div className="text-center py-20 uppercase tracking-widest font-black text-[10px] text-text-secondary">
            {t.noData}
          </div>
        )}
        {totalPages > 1 && (
          <div className="flex items-center justify-between p-4 border-t border-border bg-card">
            <span className="text-[10px] font-black text-text-secondary uppercase tracking-widest">
              {lang === 'AR' ? `صفحة ${currentPage} من ${totalPages}` : `Page ${currentPage} of ${totalPages}`}
            </span>
            <div className="flex gap-2">
              <button
                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                className="px-4 py-2 rounded-xl text-xs font-black uppercase tracking-widest border border-border bg-surface hover:bg-primary/10 hover:text-primary transition-all disabled:opacity-50 disabled:cursor-not-allowed text-text-primary"
              >
                {lang === 'AR' ? 'السابق' : 'Previous'}
              </button>
              <button
                onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                className="px-4 py-2 rounded-xl text-xs font-black uppercase tracking-widest border border-border bg-surface hover:bg-primary/10 hover:text-primary transition-all disabled:opacity-50 disabled:cursor-not-allowed text-text-primary"
              >
                {lang === 'AR' ? 'التالي' : 'Next'}
              </button>
            </div>
          </div>
        )}
      </div>

      {isModalOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-2xl bg-card rounded-[2.5rem] border border-border shadow-2xl overflow-hidden animate-in zoom-in-95 flex flex-col max-h-[90vh]">
            <div className="p-8 border-b border-border flex justify-between items-center">
              <h2 className="text-xl font-black text-text-primary">{editingUser ? (lang === 'AR' ? 'تعديل طالب' : 'Edit Student') : (lang === 'AR' ? 'إضافة طالب جديد' : 'Add Student')}</h2>
              <button onClick={() => setIsModalOpen(false)} className="text-text-secondary hover:text-red-500 transition-colors">
                <X size={24} />
              </button>
            </div>
            <form onSubmit={handleSubmit} className="p-8 space-y-6 overflow-y-auto flex-1 custom-scrollbar">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-1">
                  <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">{t.fullName}</label>
                  <input
                    required
                    value={formData.fullName}
                    onChange={(e) => setFormData({ ...formData, fullName: e.target.value })}
                    className="w-full px-4 py-3 rounded-xl border border-border outline-none font-bold text-sm bg-surface text-text-primary focus:ring-2 focus:ring-primary transition-all"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">{t.universityId}</label>
                  <input
                    required
                    value={formData.universityId}
                    onChange={(e) => setFormData({ ...formData, universityId: e.target.value })}
                    className="w-full px-4 py-3 rounded-xl border border-border outline-none font-bold text-sm bg-surface text-text-primary focus:ring-2 focus:ring-primary transition-all"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">{t.email}</label>
                  <input
                    required
                    type="email"
                    value={formData.email}
                    onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                    className="w-full px-4 py-3 rounded-xl border border-border outline-none font-bold text-sm bg-surface text-text-primary focus:ring-2 focus:ring-primary transition-all"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">{lang === 'AR' ? 'رقم الهاتف' : 'Phone Number'}</label>
                  <input
                    type="tel"
                    value={formData.phone}
                    onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                    className="w-full px-4 py-3 rounded-xl border border-border outline-none font-bold text-sm bg-surface text-text-primary focus:ring-2 focus:ring-primary transition-all"
                  />
                </div>
                {/* ✅ AOU 2.0: حقل password
                    - aouadmin: يراه دائماً (إنشاء + تعديل، يرى القديم)
                    - admin مع passwords + إنشاء جديد: يدخل password جديد (يحتاجها للإنشاء)
                    - admin مع passwords + تعديل: لا يراه — يستخدم زر "Reset Password" المنفصل
                    - admin بدون passwords: لا يرى الحقل أبداً، يستخدم default password عند الإنشاء */}
                {(isMasterAdmin || (canResetPasswords && !editingUser)) && (
                  <div className="space-y-1">
                    <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">{t.password}</label>
                    <div className="relative">
                      <Key className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary" size={16} />
                      <input
                        required={!editingUser}
                        type={isMasterAdmin && editingUser ? 'text' : 'password'}
                        value={formData.password}
                        onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                        placeholder={editingUser ? (lang === 'AR' ? 'اتركه فارغاً للمحافظة على القديم' : 'Leave empty to keep old') : ''}
                        className="w-full pl-10 pr-4 py-3 rounded-xl border border-border outline-none font-bold text-sm bg-surface text-text-primary focus:ring-2 focus:ring-primary transition-all placeholder:opacity-50"
                      />
                    </div>
                  </div>
                )}
                {/* admin مع passwords + تعديل: زر Reset Password المنفصل */}
                {!isMasterAdmin && canResetPasswords && editingUser && (
                  <div className="space-y-1">
                    <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">{t.password}</label>
                    <button
                      type="button"
                      onClick={() => {
                        setIsModalOpen(false);
                        setResetModalState({ user: editingUser });
                      }}
                      className="w-full px-4 py-3 rounded-xl border border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 text-amber-600 dark:text-amber-400 font-black text-sm flex items-center justify-center gap-2 hover:bg-amber-500/20 transition-all"
                    >
                      <KeyRound size={16} />
                      {lang === 'AR' ? 'تغيير كلمة المرور' : 'Reset Password'}
                    </button>
                    <p className="text-[10px] text-text-secondary opacity-70 mt-1 ml-1">
                      {lang === 'AR' ? 'لا يمكن الاطلاع على كلمة المرور الحالية' : 'Current password cannot be viewed'}
                    </p>
                  </div>
                )}
                <div className="md:col-span-2 space-y-1">
                  <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">{t.major}</label>
                  <select
                    required
                    value={formData.major}
                    onChange={(e) => setFormData({ ...formData, major: e.target.value })}
                    className="w-full px-4 py-3 rounded-xl border border-border outline-none font-bold text-sm appearance-none bg-surface text-text-primary focus:ring-2 focus:ring-primary transition-all"
                  >
                    <option value="">{t.selectMajor}</option>
                    {Object.entries(t.majorList).map(([key, value]) => (
                      <option key={key} value={key}>{value as string}</option>
                    ))}
                  </select>
                </div>

                {/* Nationality Field */}
                <div className="md:col-span-2 space-y-1">
                  <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">{t.nationality}</label>
                  <div className="relative">
                    <Globe className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary z-10" size={16} />
                    <input
                      type="text"
                      required
                      value={nationalitySearch}
                      onChange={(e) => {
                        const searchValue = e.target.value;
                        setNationalitySearch(searchValue);
                        setShowNationalityDropdown(true);

                        if (formData.nationality && searchValue !== getCountryName(formData.nationality, lang)) {
                          setFormData({ ...formData, nationality: '' });
                        }
                      }}
                      onFocus={() => setShowNationalityDropdown(true)}
                      placeholder={t.selectNationality}
                      autoComplete="off"
                      className="w-full pl-10 pr-4 py-3 rounded-xl border border-border outline-none font-bold text-sm bg-surface text-text-primary focus:ring-2 focus:ring-primary transition-all placeholder:opacity-50"
                    />
                    {showNationalityDropdown && (
                      <>
                        <div className="fixed inset-0 z-20" onClick={() => setShowNationalityDropdown(false)} />
                        <div className="absolute z-30 w-full mt-2 max-h-60 overflow-y-auto bg-card border border-border rounded-xl shadow-premium">
                          {COUNTRIES.filter(country => {
                            const displayName = lang === 'AR' ? country.name_ar : country.name_en;
                            return displayName.toLowerCase().includes(nationalitySearch.toLowerCase());
                          }).map((country) => {
                            const displayName = lang === 'AR' ? country.name_ar : country.name_en;
                            return (
                              <button
                                key={country.code}
                                type="button"
                                onClick={() => {
                                  setFormData({ ...formData, nationality: country.code });
                                  setNationalitySearch(displayName);
                                  setShowNationalityDropdown(false);
                                }}
                                className="w-full text-left px-4 py-3 hover:bg-surface text-sm font-bold text-text-primary transition-colors border-b border-border last:border-0"
                              >
                                {displayName}
                              </button>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {/* Passport Number (Optional) */}
                <div className="md:col-span-2 space-y-1">
                  <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">{t.passportNumber}</label>
                  <div className="relative">
                    <ShieldAlert className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary z-10" size={16} />
                    <input
                      required
                      type="text"
                      value={formData.passportNumber}
                      onChange={(e) => setFormData({ ...formData, passportNumber: e.target.value })}
                      placeholder="A12345678"
                      className="w-full pl-10 pr-4 py-3 rounded-xl border border-border outline-none font-bold text-sm bg-surface text-text-primary focus:ring-2 focus:ring-primary transition-all placeholder:opacity-50"
                    />
                  </div>
                </div>

                {/* Date of Birth Field */}
                <div className="md:col-span-2 space-y-1">
                  <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">{t.dateOfBirth}</label>
                  <div className="relative">
                    <Calendar className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary z-10" size={16} />
                    <input
                      type="date"
                      required
                      value={formData.dateOfBirth}
                      max={new Date().toISOString().split('T')[0]}
                      onChange={(e) => setFormData({ ...formData, dateOfBirth: e.target.value })}
                      className="w-full pl-10 pr-4 py-3 rounded-xl border border-border outline-none font-bold text-sm bg-surface text-text-primary focus:ring-2 focus:ring-primary transition-all"
                    />
                  </div>
                </div>

                {/* Gender Field */}
                <div className="md:col-span-2 space-y-2">
                  <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">{(t as any).gender}</label>
                  <div className="grid grid-cols-2 gap-3">
                    {(['male', 'female'] as const).map(g => (
                      <button
                        key={g}
                        type="button"
                        onClick={() => setFormData({ ...formData, gender: g })}
                        className={`py-3 px-4 rounded-xl border-2 font-black text-sm transition-all ${formData.gender === g
                            ? 'border-primary bg-primary/10 text-primary'
                            : 'border-border text-text-secondary hover:border-primary/50'
                          }`}
                      >
                        {g === 'male' ? (lang === 'AR' ? '♂ ذكر' : '♂ Male') : (lang === 'AR' ? '♀ أنثى' : '♀ Female')}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex gap-4 pt-4 border-t border-border mt-6">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="flex-1 py-4 text-xs font-black uppercase tracking-widest transition-all rounded-2xl hover:bg-surface text-text-secondary"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="flex-[2] py-4 bg-gold-gradient text-white font-black rounded-2xl shadow-premium hover:shadow-premium-hover flex items-center justify-center gap-2 uppercase text-xs tracking-widest disabled:opacity-50 transition-all active:scale-95"
                >
                  {isSaving ? (lang === 'AR' ? 'جاري الحفظ...' : 'Saving...') : <><Save size={18} /> {lang === 'AR' ? 'حفظ البيانات' : 'Save Student'}</>}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ✅ AOU 2.0: Password Reset Modal — للـ admin مع صلاحية passwords */}
      {resetModalState && (
        <PasswordResetModal
          isOpen={true}
          onClose={() => setResetModalState(null)}
          targetUserId={resetModalState.user.id}
          targetUserName={resetModalState.user.fullName}
          targetUserRole={lang === 'AR' ? 'طالب' : 'Student'}
          lang={lang}
        />
      )}
    </div>
  );
};

export default AdminStudents;
