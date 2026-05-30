
import React, { useState } from 'react';
import { useApp } from '@/App';
import { storage } from '@/lib/storage';
import { Star, Calendar, ChevronDown, Plus, X, Save, CheckCircle, Edit2, Copy, ArrowRight, AlertTriangle, Settings } from 'lucide-react';
import { Semester, Course, GradingScheme, DEFAULT_GRADING_SCHEME, DEFAULT_LECTURE_COUNT, DEFAULT_TOTAL_GRADE, DEFAULT_MAX_COURSES } from '@/types';

const SemesterControls: React.FC = () => {
  const { settings, updateSettings, lang, t, user } = useApp();
  const [semesters, setSemesters] = useState<Semester[]>(storage.getSemesters());
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isCopyModalOpen, setIsCopyModalOpen] = useState(false);
  const [isDefaultConfirmOpen, setIsDefaultConfirmOpen] = useState<boolean>(false);
  const [newSemesterName, setNewSemesterName] = useState('');
  const [editSemesterId, setEditSemesterId] = useState('');
  const [editSemesterName, setEditSemesterName] = useState('');
  const [copySourceId, setCopySourceId] = useState('');
  const [copyTargetId, setCopyTargetId] = useState('');
  const [showToast, setShowToast] = useState<{ show: boolean; msg: string }>({ show: false, msg: '' });

  // ✅ AOU 2.0: إعدادات الفصل القابلة للتعديل
  const [semForm, setSemForm] = useState<{
    lectureCount: number;
    totalGrade: number;
    scheme: GradingScheme;
    maxCourses: number;
  }>({
    lectureCount: DEFAULT_LECTURE_COUNT,
    totalGrade: DEFAULT_TOTAL_GRADE,
    scheme: { ...DEFAULT_GRADING_SCHEME },
    maxCourses: DEFAULT_MAX_COURSES,
  });
  const semFormTotal = semForm.scheme.attendance + semForm.scheme.participation + semForm.scheme.assignments + semForm.scheme.final;
  const semFormValid = semFormTotal === semForm.totalGrade;

  const activeSemester = semesters.find(s => s.id === settings.activeSemesterId);
  const isDefault = settings.activeSemesterId === settings.defaultSemesterId && !!settings.activeSemesterId;

  const triggerToast = (msg: string) => {
    setShowToast({ show: true, msg });
    setTimeout(() => setShowToast({ show: false, msg: '' }), 3000);
  };

  const handleSetDefault = () => {
    if (!settings.activeSemesterId) {
      triggerToast(lang === 'AR' ? 'اختر فصلاً أولاً' : 'Select a semester first');
      return;
    }
    setIsDefaultConfirmOpen(true);
  };

  const confirmSetDefault = () => {
    updateSettings({ ...settings, defaultSemesterId: settings.activeSemesterId });
    setIsDefaultConfirmOpen(false);
    triggerToast(lang === 'AR' ? 'تم تعيين الفصل الافتراضي' : 'Default Semester Set');
  };

  const handleSelectSemester = (e: React.ChangeEvent<HTMLSelectElement>) => {
    updateSettings({ ...settings, activeSemesterId: e.target.value });
  };

  const handleAddSemester = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSemesterName.trim()) return;
    if (semesters.find(s => s.name.toLowerCase() === newSemesterName.trim().toLowerCase())) {
      alert(lang === 'AR' ? 'هذا الفصل موجود بالفعل' : 'Semester already exists');
      return;
    }
    if (!semFormValid) {
      alert(lang === 'AR' ? `مجموع توزيع الدرجات (${semFormTotal}) يجب أن يساوي الدرجة الكلية (${semForm.totalGrade})` : `Grading scheme total must equal total grade`);
      return;
    }
    const newSem: Semester = {
      id: crypto.randomUUID(),
      name: newSemesterName.trim(),
      createdAt: new Date().toISOString(),
      // ✅ AOU 2.0
      lectureCount: semForm.lectureCount,
      totalGrade: semForm.totalGrade,
      gradingScheme: semForm.scheme,
      maxCourses: semForm.maxCourses,
    };
    const updatedSemesters = [...semesters, newSem];
    setSemesters(updatedSemesters);
    storage.setSemesters(updatedSemesters);
    setIsAddModalOpen(false);
    setNewSemesterName('');
    // Reset form للمرة القادمة
    setSemForm({
      lectureCount: DEFAULT_LECTURE_COUNT,
      totalGrade: DEFAULT_TOTAL_GRADE,
      scheme: { ...DEFAULT_GRADING_SCHEME },
      maxCourses: DEFAULT_MAX_COURSES,
    });
    triggerToast(lang === 'AR' ? 'تمت إضافة الفصل بنجاح' : 'Semester added successfully');
  };

  const openAddModal = () => {
    setNewSemesterName('');
    setSemForm({
      lectureCount: DEFAULT_LECTURE_COUNT,
      totalGrade: DEFAULT_TOTAL_GRADE,
      scheme: { ...DEFAULT_GRADING_SCHEME },
      maxCourses: DEFAULT_MAX_COURSES,
    });
    setIsAddModalOpen(true);
  };

  const openEditModal = () => {
    if (!activeSemester) return;
    setEditSemesterId(activeSemester.id);
    setEditSemesterName(activeSemester.name);
    // حمّل إعدادات الفصل الحالية
    setSemForm({
      lectureCount: activeSemester.lectureCount ?? DEFAULT_LECTURE_COUNT,
      totalGrade: activeSemester.totalGrade ?? DEFAULT_TOTAL_GRADE,
      scheme: activeSemester.gradingScheme ?? { ...DEFAULT_GRADING_SCHEME },
      maxCourses: activeSemester.maxCourses ?? DEFAULT_MAX_COURSES,
    });
    setIsEditModalOpen(true);
  };

  const handleRenameSemester = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editSemesterName.trim()) return;
    if (!semFormValid) {
      alert(lang === 'AR' ? `مجموع توزيع الدرجات (${semFormTotal}) يجب أن يساوي الدرجة الكلية (${semForm.totalGrade})` : `Grading scheme total must equal total grade`);
      return;
    }
    const nextSemesters = semesters.map(s => s.id === editSemesterId ? {
      ...s,
      name: editSemesterName.trim(),
      // ✅ AOU 2.0: تحديث الإعدادات
      lectureCount: semForm.lectureCount,
      totalGrade: semForm.totalGrade,
      gradingScheme: semForm.scheme,
      maxCourses: semForm.maxCourses,
    } : s);
    setSemesters(nextSemesters);
    storage.setSemesters(nextSemesters);
    setIsEditModalOpen(false);
    triggerToast(lang === 'AR' ? 'تم تحديث الفصل بنجاح' : 'Semester updated');
  };

  const handleCopyCourses = (e: React.FormEvent) => {
    e.preventDefault();
    if (!copySourceId || !copyTargetId || copySourceId === copyTargetId) return;

    const allCourses = storage.getCourses();
    const sourceCourses = allCourses.filter(c => c.semesterId === copySourceId);
    const targetCourses = allCourses.filter(c => c.semesterId === copyTargetId);

    let copiedCount = 0;
    let skippedCount = 0;
    const newCourses: Course[] = [];

    const norm = (s: string) => (s || '').trim().toLowerCase();
    sourceCourses.forEach(sc => {
      const exists = targetCourses.find(tc => norm(tc.title) === norm(sc.title));
      if (!exists) {
        newCourses.push({
          ...sc,
          // ✅ يجب أن يكون UUID صالحاً — courses.id من نوع uuid في Supabase.
          //    القديم (Math.random) كان يفشل الـ upsert صامتاً فتختفي المواد بعد المزامنة.
          id: crypto.randomUUID(),
          semesterId: copyTargetId
        });
        copiedCount++;
      } else {
        skippedCount++;
      }
    });

    if (newCourses.length > 0) {
      storage.setCourses([...allCourses, ...newCourses]);
    }

    setIsCopyModalOpen(false);
    triggerToast(lang === 'AR'
      ? `تم نسخ ${copiedCount} مادة (تخطي ${skippedCount} مكررة)`
      : `Copied ${copiedCount} courses (${skippedCount} skipped)`);
  };

  // ============================================================================
  // Render
  // ============================================================================
  return (
    <div className="flex items-center gap-2 bg-white p-1 rounded-2xl border border-gray-100 shadow-sm">
      {showToast.show && (
        <div className="fixed top-24 left-1/2 -translate-x-1/2 z-[999] animate-in slide-in-from-top-4">
          <div className="bg-success text-white px-4 py-2 rounded-xl shadow-lg text-[10px] font-black uppercase flex items-center gap-2">
            <CheckCircle size={14} />
            {showToast.msg}
          </div>
        </div>
      )}

      <button
        onClick={handleSetDefault}
        className={`p-2.5 rounded-xl transition-all ${isDefault ? 'bg-amber-50 text-amber-500 border border-amber-100 shadow-inner' : 'text-gray-300 hover:text-gray-400'}`}
        title={lang === 'AR' ? 'تعيين كافتراضي' : 'Set as default'}
      >
        <Star size={18} fill={isDefault ? 'currentColor' : 'none'} />
      </button>

      <div className="relative flex items-center gap-1 px-3 py-1 bg-surface border border-border rounded-xl">
        <Calendar size={14} className="text-text-secondary" />
        <select
          value={settings.activeSemesterId || ''}
          onChange={handleSelectSemester}
          className="bg-transparent outline-none font-black text-[10px] uppercase tracking-wider text-text-primary appearance-none pr-6 cursor-pointer py-1"
        >
          {semesters.map(s => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
        <ChevronDown size={14} className="absolute right-2 text-text-secondary pointer-events-none" />
      </div>

      <div className="flex gap-1">
        <button
          onClick={openEditModal}
          className="p-2 text-gray-400 hover:text-[var(--primary)] hover:bg-gray-50 rounded-xl transition-all"
          title={lang === 'AR' ? 'تعديل إعدادات الفصل' : 'Semester Settings'}
        >
          <Settings size={16} />
        </button>
        <button
          onClick={() => {
            setCopySourceId(settings.activeSemesterId || '');
            setIsCopyModalOpen(true);
          }}
          className="p-2 text-gray-400 hover:text-success hover:bg-gray-50 rounded-xl transition-all"
          title={lang === 'AR' ? 'نسخ المواد' : 'Copy Courses'}
        >
          <Copy size={16} />
        </button>
        <button
          onClick={openAddModal}
          className="p-2 bg-[var(--primary)] text-white rounded-xl shadow-sm hover:brightness-110 transition-all"
          title={lang === 'AR' ? 'إضافة فصل' : 'Add Semester'}
        >
          <Plus size={16} />
        </button>
      </div>

      {/* ============================================================ */}
      {/* ✅ AOU 2.0: Semester Settings Form (مستخدم في Add و Edit) */}
      {/* ============================================================ */}
      {(isAddModalOpen || isEditModalOpen) && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in">
          <div className="bg-card w-full max-w-2xl rounded-[2rem] border border-border shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
            <div className="p-6 border-b border-border flex justify-between items-center bg-surface shrink-0">
              <h2 className="text-lg font-black text-text-primary">
                {isEditModalOpen
                  ? (lang === 'AR' ? 'إعدادات الفصل الدراسي' : 'Semester Settings')
                  : (lang === 'AR' ? 'إضافة فصل دراسي جديد' : 'Add New Semester')}
              </h2>
              <button onClick={() => { setIsAddModalOpen(false); setIsEditModalOpen(false); }} className="text-text-secondary hover:text-red-500"><X size={20} /></button>
            </div>
            <form onSubmit={isEditModalOpen ? handleRenameSemester : handleAddSemester} className="p-6 space-y-6 overflow-y-auto flex-1 custom-scrollbar">
              {/* اسم الفصل */}
              <div className="space-y-2">
                <label className="text-[10px] font-black uppercase tracking-widest text-text-secondary ml-1">{lang === 'AR' ? 'اسم الفصل الدراسي' : 'Semester Name'}</label>
                <input
                  autoFocus
                  required
                  placeholder="FALL 2024"
                  value={isEditModalOpen ? editSemesterName : newSemesterName}
                  onChange={e => isEditModalOpen ? setEditSemesterName(e.target.value) : setNewSemesterName(e.target.value)}
                  className="w-full px-4 py-3 bg-surface border border-border rounded-xl outline-none font-bold text-text-primary focus:ring-2 focus:ring-primary"
                />
              </div>
              {/* عدد المحاضرات */}
              <div className="space-y-2">
                <label className="text-[10px] font-black uppercase tracking-widest text-text-secondary ml-1">{lang === 'AR' ? 'عدد المحاضرات' : 'Lecture Count'}</label>
                <div className="grid grid-cols-3 gap-2">
                  {[12, 6].map(count => (
                    <button
                      key={count}
                      type="button"
                      onClick={() => setSemForm({ ...semForm, lectureCount: count })}
                      className={`py-3 rounded-xl border-2 font-black text-sm transition-all ${semForm.lectureCount === count ? 'border-primary bg-primary/10 text-primary' : 'border-border text-text-secondary hover:border-primary/50'}`}
                    >
                      {count} {lang === 'AR' ? (count === 12 ? '(عادي)' : '(صيفي)') : (count === 12 ? '(Regular)' : '(Summer)')}
                    </button>
                  ))}
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={semForm.lectureCount}
                    onChange={e => setSemForm({ ...semForm, lectureCount: Math.max(1, parseInt(e.target.value) || 1) })}
                    placeholder={lang === 'AR' ? 'مخصص' : 'Custom'}
                    className="py-3 px-4 rounded-xl border-2 border-border bg-surface font-black text-sm text-center text-text-primary focus:border-primary focus:outline-none"
                  />
                </div>
              </div>
              {/* الدرجة الكلية */}
              <div className="space-y-2">
                <label className="text-[10px] font-black uppercase tracking-widest text-text-secondary ml-1">{lang === 'AR' ? 'الدرجة الكلية' : 'Total Grade'}</label>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  required
                  value={semForm.totalGrade}
                  onChange={e => setSemForm({ ...semForm, totalGrade: Math.max(1, parseInt(e.target.value) || 1) })}
                  className="w-full px-4 py-3 bg-surface border border-border rounded-xl outline-none font-bold text-center text-text-primary focus:ring-2 focus:ring-primary"
                />
              </div>
              {/* أقصى عدد مواد للطالب */}
              <div className="space-y-2">
                <label className="text-[10px] font-black uppercase tracking-widest text-text-secondary ml-1">{lang === 'AR' ? 'أقصى عدد مواد للطالب' : 'Max Courses per Student'}</label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  required
                  value={semForm.maxCourses}
                  onChange={e => setSemForm({ ...semForm, maxCourses: Math.max(1, parseInt(e.target.value) || 1) })}
                  className="w-full px-4 py-3 bg-surface border border-border rounded-xl outline-none font-bold text-center text-text-primary focus:ring-2 focus:ring-primary"
                />
                <p className="text-[10px] text-text-secondary italic ml-1">
                  {lang === 'AR' ? `عدد المواد المسموح للطالب تسجيلها في هذا الفصل (الافتراضي ${DEFAULT_MAX_COURSES}).` : `Number of courses a student may register this semester (default ${DEFAULT_MAX_COURSES}).`}
                </p>
              </div>
              {/* توزيع الدرجات */}
              <div className="space-y-3 p-4 bg-surface rounded-2xl border border-border">
                <div className="flex items-center justify-between">
                  <label className="text-[10px] font-black uppercase tracking-widest text-text-secondary">{lang === 'AR' ? 'توزيع الدرجات' : 'Grading Scheme'}</label>
                  <div className={`text-[10px] font-black px-2 py-1 rounded-lg ${semFormValid ? 'bg-success/10 text-success' : 'bg-red-500/10 text-red-500'}`}>
                    {lang === 'AR' ? 'المجموع:' : 'Total:'} {semFormTotal} / {semForm.totalGrade}
                    {semFormValid && ' ✓'}
                  </div>
                </div>
                {([
                  { key: 'attendance' as const, labelAR: 'الحضور', labelEN: 'Attendance', hint: lang === 'AR' ? '(خصم درجتين لكل غياب)' : '(-2 per absence)' },
                  { key: 'participation' as const, labelAR: 'المشاركة', labelEN: 'Participation', hint: '' },
                  { key: 'assignments' as const, labelAR: 'التكاليف', labelEN: 'Assignments', hint: '' },
                  { key: 'final' as const, labelAR: 'الاختبار النهائي', labelEN: 'Final Exam', hint: '' },
                ]).map(comp => (
                  <div key={comp.key} className="flex items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-bold text-text-primary">{lang === 'AR' ? comp.labelAR : comp.labelEN}</div>
                      {comp.hint && <div className="text-[9px] text-text-secondary mt-0.5">{comp.hint}</div>}
                    </div>
                    <input
                      type="number"
                      min={0}
                      max={semForm.totalGrade}
                      value={semForm.scheme[comp.key]}
                      onChange={e => setSemForm({
                        ...semForm,
                        scheme: { ...semForm.scheme, [comp.key]: Math.max(0, parseInt(e.target.value) || 0) }
                      })}
                      className="w-20 px-3 py-2 bg-card border border-border rounded-lg outline-none font-black text-center text-text-primary focus:ring-2 focus:ring-primary"
                    />
                  </div>
                ))}
                {!semFormValid && (
                  <div className="text-[10px] text-red-500 font-bold flex items-start gap-1 mt-2">
                    <AlertTriangle size={12} className="shrink-0 mt-0.5" />
                    <span>{lang === 'AR'
                      ? `المجموع لازم يطابق الدرجة الكلية (${semForm.totalGrade}). الفرق: ${semFormTotal - semForm.totalGrade}`
                      : `Total must equal Total Grade (${semForm.totalGrade}). Diff: ${semFormTotal - semForm.totalGrade}`}</span>
                  </div>
                )}
                <p className="text-[10px] text-text-secondary mt-2 italic">
                  {lang === 'AR' ? '💡 يمكن للأدمن تخصيص توزيع مختلف لكل مادة من صفحة المواد لاحقاً.' : '💡 Admin can override per-course from Courses page.'}
                </p>
              </div>
              <div className="flex gap-3 pt-4 border-t border-border">
                <button type="button" onClick={() => { setIsAddModalOpen(false); setIsEditModalOpen(false); }} className="flex-1 py-3 bg-surface text-text-secondary font-black rounded-xl uppercase text-[10px] tracking-widest border border-border">{t.cancel}</button>
                <button type="submit" disabled={!semFormValid} className="flex-1 py-3 bg-gold-gradient text-white font-black rounded-xl uppercase text-[10px] tracking-widest shadow-lg flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed">
                  <Save size={14} />{isEditModalOpen ? (lang === 'AR' ? 'حفظ التعديلات' : 'Save Changes') : (lang === 'AR' ? 'إنشاء الفصل' : 'Create Semester')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Copy Modal */}
      {isCopyModalOpen && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm animate-in fade-in">
          <div className="bg-white w-full max-w-sm rounded-[2rem] shadow-2xl overflow-hidden">
            <div className="p-6 border-b flex justify-between items-center">
              <h2 className="text-lg font-black text-gray-900">{lang === 'AR' ? 'نسخ المواد بين الفصول' : 'Copy Courses'}</h2>
              <button onClick={() => setIsCopyModalOpen(false)} className="text-gray-400 hover:text-gray-600"><X size={20} /></button>
            </div>
            <form onSubmit={handleCopyCourses} className="p-6 space-y-6">
              <div className="space-y-4">
                <div className="space-y-1">
                  <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">{lang === 'AR' ? 'من فصل' : 'From Semester'}</label>
                  <select value={copySourceId} onChange={e => setCopySourceId(e.target.value)} className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl outline-none font-bold text-xs">
                    {semesters.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
                <div className="flex justify-center text-gray-300"><ArrowRight className={lang === 'AR' ? 'rotate-180' : ''} /></div>
                <div className="space-y-1">
                  <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">{lang === 'AR' ? 'إلى فصل' : 'To Semester'}</label>
                  <select value={copyTargetId} onChange={e => setCopyTargetId(e.target.value)} className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl outline-none font-bold text-xs" required>
                    <option value="">{lang === 'AR' ? 'اختر الفصل المستهدف' : 'Select Target'}</option>
                    {semesters.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
              </div>
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setIsCopyModalOpen(false)} className="flex-1 py-3 bg-gray-50 text-gray-400 font-black rounded-xl uppercase text-[10px] tracking-widest">{t.cancel}</button>
                <button type="submit" disabled={!copyTargetId || copySourceId === copyTargetId} className="flex-1 py-3 bg-success text-white font-black rounded-xl uppercase text-[10px] tracking-widest shadow-lg flex items-center justify-center gap-2 disabled:opacity-50"><Copy size={14} />{lang === 'AR' ? 'نسخ' : 'Copy'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirm Default Modal */}
      {
        isDefaultConfirmOpen && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm animate-in fade-in">
            <div className="bg-white w-full max-w-sm rounded-[2rem] shadow-2xl overflow-hidden p-8 text-center space-y-6">
              <div className="w-16 h-16 bg-amber-50 text-amber-500 rounded-2xl mx-auto flex items-center justify-center"><AlertTriangle size={32} /></div>
              <div>
                <h3 className="text-lg font-black" style={{ color: 'var(--text-primary)' }}>{lang === 'AR' ? 'تأكيد الفصل الافتراضي' : 'Confirm Default Semester'}</h3>
                <p className="text-sm mt-2 font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {lang === 'AR' ? 'هل أنت متأكد من تعيين هذا الفصل كفصل افتراضي للنظام؟' : 'Are you sure you want to set this as the default semester?'}
                </p>
              </div>
              <div className="flex gap-3">
                <button onClick={() => setIsDefaultConfirmOpen(false)} className="flex-1 py-3 bg-gray-50 text-gray-400 font-black rounded-xl uppercase text-[10px] tracking-widest">{t.cancel}</button>
                <button onClick={confirmSetDefault} className="flex-1 py-3 bg-[var(--primary)] text-white font-black rounded-xl uppercase text-[10px] tracking-widest shadow-lg">{lang === 'AR' ? 'نعم، تأكيد' : 'Yes, Confirm'}</button>
              </div>
            </div>
          </div>
        )
      }
    </div>
  );
};

export default SemesterControls;
