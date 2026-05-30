import React, { useState, useEffect } from 'react';
import { useApp } from '@/App';
import { supabaseService } from '@/lib/supabaseService';
import { storage } from '@/lib/storage';
import { Course, GradingScheme, DEFAULT_GRADING_SCHEME, DEFAULT_LECTURE_COUNT } from '@/types';
import { Plus, Edit2, Trash2, X, BookOpen, Save, ToggleLeft, ToggleRight, Clock, User as DocIcon, MessageCircle, Video, Link, Award, AlertTriangle } from 'lucide-react';
import SemesterControls from '@/components/admin/SemesterControls';
import { logAudit } from '@/lib/auditLog';

const AdminCourses: React.FC = () => {
  const { user, t, translate, settings, lang } = useApp();
  const [allCourses, setAllCourses] = useState<Course[]>([]);
  const [editingCourse, setEditingCourse] = useState<Course | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [formData, setFormData] = useState<Partial<Course>>({
    title: '',
    title_ar: '',
    description: '',
    description_ar: '',
    doctor: '',
    doctor_ar: '',
    day: 'Sunday',
    time: '10:00 - 12:00',
    isRegistrationEnabled: true
  });

  const courses = allCourses.filter(c => c.semesterId === settings.activeSemesterId);

  const [isLoading, setIsLoading] = useState(true);

  const loadCourses = async () => {
    setIsLoading(true);
    try {
      const dbCourses = await supabaseService.getCourses();
      setAllCourses(dbCourses);
    } catch (e) {
      console.error(e);
    }
    setIsLoading(false);
  };

  useEffect(() => {
    loadCourses();
  }, [settings.activeSemesterId]);

  const handleOpenAdd = () => {
    setEditingCourse(null);
    setFormData({
      title: '', title_ar: '', description: '', description_ar: '',
      doctor: '', doctor_ar: '', day: 'Sunday', time: '10:00 - 12:00', isRegistrationEnabled: true,
      lectureLink: '', whatsappLink: '', telegramLink: '', notes: '',
      // ✅ افتراضيًا مشتركة للجميع حتى لا تكون المادة غير ظاهرة لأي تخصص بالخطأ
      isShared: true, availableMajors: []
    });
    setIsModalOpen(true);
  };

  const handleOpenEdit = (course: Course) => {
    setEditingCourse(course);
    setFormData({ ...course });
    setIsModalOpen(true);
  };

  const handleDelete = async (id: string) => {
    if (confirm(t.deleteConfirm || (lang === 'AR' ? 'هل أنت متأكد من الحذف؟ لن تتمكن من التراجع.' : 'Are you sure? This cannot be undone.'))) {
      const course = allCourses.find(c => c.id === id);
      await supabaseService.deleteCourse(id);
      setAllCourses(prev => prev.filter(c => c.id !== id));
      if (user) logAudit({ adminId: user.id, adminName: user.fullName, action: 'delete_course', targetType: 'course', targetId: id, details: { targetName: course?.title || id } });
    }
  };

  const [saveError, setSaveError] = useState('');

  const toggleCourseRegistration = async (course: Course) => {
    const updated = { ...course, isRegistrationEnabled: !course.isRegistrationEnabled };
    try {
      await supabaseService.upsertCourse(updated);
      setAllCourses(prev => prev.map(c => c.id === course.id ? updated : c));
      if (user) logAudit({ adminId: user.id, adminName: user.fullName, action: 'toggle_registration', targetType: 'course', targetId: course.id, details: { targetName: course.title, enabled: !course.isRegistrationEnabled } });
    } catch (e: any) {
      setSaveError(lang === 'AR' ? 'فشل تحديث حالة التسجيل' : 'Failed to toggle registration');
      setTimeout(() => setSaveError(''), 3000);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // ✅ تحقق: مادة غير مشتركة يجب أن تُسند لتخصص واحد على الأقل، وإلا لن تظهر لأحد
    if (!formData.isShared && (!formData.availableMajors || formData.availableMajors.length === 0)) {
      setSaveError(lang === 'AR' ? 'اختر تخصصًا واحدًا على الأقل أو فعّل "مشتركة للجميع"' : 'Select at least one major or enable "Shared for all"');
      setTimeout(() => setSaveError(''), 4000);
      return;
    }
    setIsLoading(true);
    setSaveError('');
    try {
      const courseToSave: Course = {
        id: editingCourse?.id || crypto.randomUUID(),
        ...(formData as Course),
        // ✅ المادة المشتركة لا تحتفظ بقائمة تخصصات
        availableMajors: formData.isShared ? [] : (formData.availableMajors || []),
        semesterId: settings.activeSemesterId || '00000000-0000-0000-0000-000000000010'
      };

      await supabaseService.upsertCourse(courseToSave);
      if (user) logAudit({ adminId: user.id, adminName: user.fullName, action: editingCourse ? 'edit_course' : 'create_course', targetType: 'course', targetId: courseToSave.id, details: { targetName: courseToSave.title } });
      await loadCourses();
      setIsModalOpen(false);
    } catch (e: any) {
      console.error('Course save failed:', e);
      setSaveError(lang === 'AR' ? 'فشل حفظ المادة' : 'Failed to save course');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      {saveError && (
        <div className="p-4 rounded-2xl border border-red-500/20 bg-red-500/10 text-red-500 font-bold text-sm text-center">
          {saveError}
        </div>
      )}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <h1 className="text-title tracking-tight">{t.courses}</h1>
          <p className="font-medium text-text-secondary mt-1">{t.manageCurriculum}</p>
        </div>
        <div className="flex flex-wrap items-center gap-4 w-full md:w-auto">
          <SemesterControls />
          <button
            onClick={handleOpenAdd}
            className="bg-gold-gradient text-white px-6 py-3 rounded-2xl font-black shadow-premium hover:shadow-premium-hover flex items-center gap-2 transition-all uppercase text-xs tracking-widest active:scale-95"
          >
            <Plus size={20} />
            {t.addCourse}
          </button>
        </div>
      </div>

      {courses.length === 0 ? (
        <div className="bg-card p-20 rounded-[3rem] text-center border-2 border-dashed border-border flex flex-col items-center justify-center">
          <BookOpen size={48} className="text-text-secondary opacity-50 mb-4" />
          <p className="text-text-secondary font-black uppercase tracking-widest text-xs">{lang === 'AR' ? 'لا توجد مواد لهذا الفصل' : 'No courses for this semester'}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
          {courses.map(course => (
            <div key={course.id} className="bg-card p-6 rounded-3xl border border-border shadow-sm group hover:shadow-premium transition-all relative overflow-hidden flex flex-col">
              <div className="flex justify-between items-start mb-4">
                <span className="bg-primary/10 text-primary text-[10px] font-black px-3 py-1 rounded-lg uppercase tracking-wider">
                  {course.isShared
                    ? (lang === 'AR' ? 'مشتركة' : 'Shared')
                    : `${(course.availableMajors || []).length} ${lang === 'AR' ? 'تخصص' : 'majors'}`}
                </span>
                <div className="flex gap-2">
                  <button
                    onClick={() => toggleCourseRegistration(course)}
                    className={`p-1.5 rounded-lg transition-colors ${course.isRegistrationEnabled ? 'text-success bg-success/10 hover:bg-success/20' : 'text-red-500 bg-red-50 hover:bg-red-100'}`}
                    title={course.isRegistrationEnabled ? t.regEnabled : t.regDisabled}
                  >
                    {course.isRegistrationEnabled ? <ToggleRight size={20} /> : <ToggleLeft size={20} />}
                  </button>
                  <button onClick={() => handleOpenEdit(course)} className="p-1.5 text-text-secondary hover:text-primary transition-colors bg-surface hover:bg-primary/5 rounded-lg border border-border">
                    <Edit2 size={16} />
                  </button>
                  <button onClick={() => handleDelete(course.id)} className="p-1.5 text-text-secondary hover:text-red-500 transition-colors bg-surface hover:bg-red-50 rounded-lg border border-border">
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>

              <h3 className="text-text-primary font-black text-lg leading-snug mb-3 flex-1">{translate(course, 'title')}</h3>

              <div className="space-y-2 mb-4 bg-surface rounded-2xl p-4 border border-border">
                <div className="flex items-center gap-3 text-[10px] font-black text-text-secondary uppercase tracking-widest">
                  <div className="w-6 h-6 rounded-lg bg-card border border-border flex items-center justify-center">
                    <DocIcon size={12} className="text-primary" />
                  </div>
                  <span className="truncate">{translate(course, 'doctor')}</span>
                </div>
                <div className="flex items-center gap-3 text-[10px] font-black text-text-secondary uppercase tracking-widest">
                  <div className="w-6 h-6 rounded-lg bg-card border border-border flex items-center justify-center">
                    <Clock size={12} className="text-primary" />
                  </div>
                  <span className="truncate">{t.days[course.day]} @ {course.time}</span>
                </div>
              </div>

              <p className="text-xs text-text-secondary line-clamp-2 font-medium leading-relaxed">{translate(course, 'description')}</p>
            </div>
          ))}
        </div>
      )}

      {isModalOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-card w-full max-w-2xl rounded-[2.5rem] border border-border shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200 flex flex-col max-h-[90vh]">
            <div className="p-6 md:p-8 border-b border-border flex justify-between items-center bg-surface">
              <h2 className="text-xl font-black text-text-primary">{editingCourse ? t.editCourse : t.addCourse}</h2>
              <button onClick={() => setIsModalOpen(false)} className="text-text-secondary hover:text-red-500 transition-colors">
                <X size={24} />
              </button>
            </div>
            <form onSubmit={handleSubmit} className="p-6 md:p-8 space-y-6 overflow-y-auto custom-scrollbar flex-1">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-1.5 md:col-span-2">
                  <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">{lang === 'AR' ? 'اسم المادة' : 'Course Name'}</label>
                  <input
                    required
                    value={formData.title}
                    onChange={(e) => setFormData({ ...formData, title: e.target.value, title_ar: e.target.value })}
                    className="w-full px-4 py-3 bg-surface border border-border rounded-xl focus:ring-2 focus:ring-primary outline-none text-sm font-bold text-text-primary transition-all"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">{lang === 'AR' ? 'اسم الدكتور' : 'Doctor Name'}</label>
                  <input
                    required
                    value={formData.doctor}
                    onChange={(e) => setFormData({ ...formData, doctor: e.target.value, doctor_ar: e.target.value })}
                    className="w-full px-4 py-3 bg-surface border border-border rounded-xl focus:ring-2 focus:ring-primary outline-none text-sm font-bold text-text-primary transition-all"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">{t.time}</label>
                  <input
                    required
                    value={formData.time}
                    onChange={(e) => setFormData({ ...formData, time: e.target.value })}
                    className="w-full px-4 py-3 bg-surface border border-border rounded-xl focus:ring-2 focus:ring-primary outline-none text-sm font-bold text-text-primary transition-all"
                    placeholder="10:00 - 12:00"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">{t.day}</label>
                <select
                  value={formData.day}
                  onChange={(e) => setFormData({ ...formData, day: e.target.value })}
                  className="w-full px-4 py-3 bg-surface border border-border rounded-xl focus:ring-2 focus:ring-primary outline-none text-sm font-bold text-text-primary appearance-none transition-all"
                >
                  {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map(d => (
                    <option key={d} value={d}>
                      {lang === 'AR' ? t.days[d] : d}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-4 pt-6 border-t border-border">
                <h3 className="text-xs font-black uppercase tracking-widest text-text-primary flex items-center gap-2">
                  <div className="w-6 h-6 rounded-md bg-primary/10 flex items-center justify-center text-primary">
                    <Link size={12} />
                  </div>
                  {lang === 'AR' ? 'روابط التواصل' : 'Communication Links'}
                </h3>

                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase tracking-widest ml-1 flex items-center gap-2 text-text-secondary">
                    <MessageCircle size={14} className="text-success" />
                    {lang === 'AR' ? 'رابط مجموعة الواتس اب' : 'WhatsApp Group Link'}
                  </label>
                  <input
                    value={formData.whatsappLink || ''}
                    onChange={(e) => setFormData({ ...formData, whatsappLink: e.target.value })}
                    className="w-full px-4 py-3 bg-surface border border-border rounded-xl focus:ring-2 focus:ring-primary outline-none text-sm font-bold text-text-primary transition-all"
                    placeholder="https://chat.whatsapp.com/..."
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase tracking-widest ml-1 flex items-center gap-2 text-text-secondary">
                    <MessageCircle size={14} className="text-primary" />
                    {lang === 'AR' ? 'رابط مجموعة التيليجرام' : 'Telegram Group Link'}
                  </label>
                  <input
                    value={formData.telegramLink || ''}
                    onChange={(e) => setFormData({ ...formData, telegramLink: e.target.value })}
                    className="w-full px-4 py-3 bg-surface border border-border rounded-xl focus:ring-2 focus:ring-primary outline-none text-sm font-bold text-text-primary transition-all"
                    placeholder="https://t.me/..."
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase tracking-widest ml-1 flex items-center gap-2 text-text-secondary">
                    <Video size={14} className="text-red-500" />
                    {lang === 'AR' ? 'رابط المحاضرة (Zoom/Meet)' : 'Lecture Link (Zoom/Meet)'}
                  </label>
                  <input
                    value={formData.lectureLink || ''}
                    onChange={(e) => setFormData({ ...formData, lectureLink: e.target.value })}
                    className="w-full px-4 py-3 bg-surface border border-border rounded-xl focus:ring-2 focus:ring-primary outline-none text-sm font-bold text-text-primary transition-all"
                    placeholder="https://zoom.us/..."
                  />
                </div>
              </div>

              <div className="space-y-1.5 pt-6 border-t border-border">
                <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">{lang === 'AR' ? 'ملاحظات' : 'Notes'}</label>
                <textarea
                  value={formData.notes || ''}
                  onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                  className="w-full px-4 py-3 bg-surface border border-border rounded-xl focus:ring-2 focus:ring-primary outline-none text-sm font-bold text-text-primary min-h-[100px] transition-all"
                  placeholder={lang === 'AR' ? 'أي تفاصيل إضافية...' : 'Any extra details...'}
                />
              </div>

              {/* ✅ سعة المقاعد */}
              <div className="space-y-1.5 pt-6 border-t border-border">
                <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">{lang === 'AR' ? 'سعة المقاعد' : 'Seat Capacity'}</label>
                <input
                  type="number"
                  min={1}
                  value={formData.capacity ?? ''}
                  onChange={(e) => {
                    const v = e.target.value.trim();
                    setFormData({ ...formData, capacity: v === '' ? null : Math.max(1, parseInt(v) || 1) });
                  }}
                  placeholder={lang === 'AR' ? 'اتركه فارغًا = بدون حد' : 'Empty = unlimited'}
                  className="w-full px-4 py-3 bg-surface border border-border rounded-xl focus:ring-2 focus:ring-primary outline-none text-sm font-bold text-text-primary"
                />
              </div>

              {/* ✅ ربط المادة بالتخصصات */}
              <div className="space-y-3 pt-6 border-t border-border">
                <div className="flex items-center justify-between">
                  <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">
                    {lang === 'AR' ? 'التخصصات المتاحة لها المادة' : 'Available to Majors'}
                  </label>
                  {/* toggle مشتركة للجميع */}
                  <button
                    type="button"
                    onClick={() => setFormData({ ...formData, isShared: !formData.isShared })}
                    className={`px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all ${formData.isShared
                      ? 'bg-success/10 text-success border border-success/20'
                      : 'bg-surface text-text-secondary border border-border hover:border-primary'}`}
                  >
                    {formData.isShared
                      ? (lang === 'AR' ? '✓ مشتركة للجميع' : '✓ Shared for all')
                      : (lang === 'AR' ? 'تحديد تخصصات' : 'Specific majors')}
                  </button>
                </div>

                {formData.isShared ? (
                  <p className="text-[10px] text-text-secondary italic pl-1">
                    {lang === 'AR' ? 'هذه المادة تظهر لجميع التخصصات.' : 'This course is visible to all majors.'}
                  </p>
                ) : (
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                    {Object.entries(t.majorList).map(([key, label]) => {
                      const selected = (formData.availableMajors || []).includes(key);
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => {
                            const cur = new Set(formData.availableMajors || []);
                            if (cur.has(key)) cur.delete(key); else cur.add(key);
                            setFormData({ ...formData, availableMajors: Array.from(cur) });
                          }}
                          className={`px-3 py-2 rounded-xl border-2 text-[10px] font-bold transition-all text-right ${selected
                            ? 'border-primary bg-primary/10 text-primary'
                            : 'border-border text-text-secondary hover:border-primary/50'}`}
                        >
                          {label as string}
                        </button>
                      );
                    })}
                  </div>
                )}
                {!formData.isShared && (formData.availableMajors || []).length === 0 && (
                  <div className="text-[10px] text-red-500 font-bold flex items-start gap-1">
                    <AlertTriangle size={11} className="shrink-0 mt-0.5" />
                    <span>{lang === 'AR' ? 'اختر تخصصًا واحدًا على الأقل أو فعّل "مشتركة للجميع".' : 'Select at least one major or enable "Shared for all".'}</span>
                  </div>
                )}
              </div>

              {/* ✅ AOU 2.0: Override توزيع الدرجات للمادة */}
              {(() => {
                const activeSem = storage.getSemesters().find(s => s.id === settings.activeSemesterId);
                const semScheme = activeSem?.gradingScheme ?? DEFAULT_GRADING_SCHEME;
                const semLectures = activeSem?.lectureCount ?? DEFAULT_LECTURE_COUNT;
                const semTotal = activeSem?.totalGrade ?? 100;

                const hasOverride = formData.gradingScheme != null || formData.lectureCount != null;
                const currentScheme: GradingScheme = formData.gradingScheme ?? { ...semScheme };
                const currentLectures = formData.lectureCount ?? semLectures;
                const schemeTotal = currentScheme.attendance + currentScheme.participation + currentScheme.assignments + currentScheme.final;
                const isValid = !hasOverride || schemeTotal === semTotal;

                return (
                  <div className="space-y-4 pt-6 border-t border-border">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <div className="w-6 h-6 rounded-md bg-amber-500/10 text-amber-500 flex items-center justify-center">
                          <Award size={12} />
                        </div>
                        <h3 className="text-xs font-black uppercase tracking-widest text-text-primary">
                          {lang === 'AR' ? 'تخصيص الدرجات لهذه المادة' : 'Custom Grading for this Course'}
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          if (hasOverride) {
                            setFormData({ ...formData, gradingScheme: undefined, lectureCount: undefined });
                          } else {
                            setFormData({
                              ...formData,
                              gradingScheme: { ...semScheme },
                              lectureCount: semLectures,
                            });
                          }
                        }}
                        className={`px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all ${
                          hasOverride
                            ? 'bg-amber-500/10 text-amber-500 border border-amber-500/20'
                            : 'bg-surface text-text-secondary border border-border hover:border-primary'
                        }`}
                      >
                        {hasOverride
                          ? (lang === 'AR' ? '✓ مخصص' : '✓ Custom')
                          : (lang === 'AR' ? 'تفعيل' : 'Enable')}
                      </button>
                    </div>

                    {!hasOverride && (
                      <p className="text-[10px] text-text-secondary italic pl-1">
                        {lang === 'AR'
                          ? `هذه المادة تستخدم توزيع الفصل: ${semScheme.attendance}/${semScheme.participation}/${semScheme.assignments}/${semScheme.final}، ${semLectures} محاضرة`
                          : `Using semester default: ${semScheme.attendance}/${semScheme.participation}/${semScheme.assignments}/${semScheme.final}, ${semLectures} lectures`}
                      </p>
                    )}

                    {hasOverride && (
                      <>
                        {/* عدد المحاضرات */}
                        <div className="space-y-1.5">
                          <label className="text-[9px] font-black uppercase tracking-widest ml-1 text-text-secondary">{lang === 'AR' ? 'عدد المحاضرات' : 'Lecture Count'}</label>
                          <input
                            type="number"
                            min={1}
                            max={30}
                            value={currentLectures}
                            onChange={e => setFormData({ ...formData, lectureCount: Math.max(1, parseInt(e.target.value) || 1) })}
                            className="w-full px-3 py-2 bg-surface border border-border rounded-lg outline-none font-black text-center text-text-primary"
                          />
                        </div>

                        {/* توزيع الدرجات */}
                        <div className="p-3 bg-surface rounded-xl border border-border space-y-2">
                          <div className="flex items-center justify-between mb-2">
                            <span className="text-[10px] font-black uppercase tracking-widest text-text-secondary">{lang === 'AR' ? 'التوزيع' : 'Scheme'}</span>
                            <span className={`text-[10px] font-black px-2 py-1 rounded-lg ${isValid ? 'bg-success/10 text-success' : 'bg-red-500/10 text-red-500'}`}>
                              {schemeTotal} / {semTotal} {isValid && '✓'}
                            </span>
                          </div>

                          {([
                            { key: 'attendance' as const, labelAR: 'الحضور', labelEN: 'Attendance' },
                            { key: 'participation' as const, labelAR: 'المشاركة', labelEN: 'Participation' },
                            { key: 'assignments' as const, labelAR: 'التكاليف', labelEN: 'Assignments' },
                            { key: 'final' as const, labelAR: 'النهائي', labelEN: 'Final' },
                          ]).map(comp => (
                            <div key={comp.key} className="flex items-center gap-3">
                              <span className="flex-1 text-xs font-bold text-text-primary">{lang === 'AR' ? comp.labelAR : comp.labelEN}</span>
                              <input
                                type="number"
                                min={0}
                                max={semTotal}
                                value={currentScheme[comp.key]}
                                onChange={e => setFormData({
                                  ...formData,
                                  gradingScheme: { ...currentScheme, [comp.key]: Math.max(0, parseInt(e.target.value) || 0) }
                                })}
                                className="w-20 px-2 py-1 bg-card border border-border rounded-md outline-none font-black text-center text-sm text-text-primary"
                              />
                            </div>
                          ))}

                          {!isValid && (
                            <div className="text-[10px] text-red-500 font-bold flex items-start gap-1 mt-2">
                              <AlertTriangle size={11} className="shrink-0 mt-0.5" />
                              <span>{lang === 'AR'
                                ? `المجموع لازم يطابق ${semTotal} (الفرق: ${schemeTotal - semTotal})`
                                : `Total must equal ${semTotal} (diff: ${schemeTotal - semTotal})`}</span>
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })()}

              <div className="flex gap-4 pt-6 border-t border-border mt-8">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="flex-1 py-4 text-xs font-black text-text-secondary hover:text-text-primary uppercase tracking-widest hover:bg-surface rounded-2xl transition-all border border-transparent hover:border-border"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  className="flex-[2] py-4 bg-gold-gradient text-white font-black rounded-2xl shadow-premium hover:shadow-premium-hover transition-all flex items-center justify-center gap-2 uppercase text-xs tracking-widest active:scale-95"
                >
                  <Save size={18} />
                  {t.save}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminCourses;
