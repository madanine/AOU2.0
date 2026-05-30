import React, { useState, useMemo } from 'react';
import { useApp } from '@/App';
import { storage } from '@/lib/storage';
import { Filter, Calendar, BookOpen, User as UserIcon, Download, Plus, X, Save, AlertCircle, Trash2, CheckCircle, Search, Check } from 'lucide-react';
import { Enrollment, User, Course } from '@/types';
import SemesterControls from '@/components/admin/SemesterControls';
import { compareArabicNames } from '@/lib/sortUtils';
import { logAudit } from '@/lib/auditLog';

const AdminEnrollments: React.FC = () => {
  const { user, t, lang, settings, translate } = useApp();
  const [enrollments, setEnrollments] = useState<Enrollment[]>(storage.getEnrollments());
  // ✅ AOU 2.0: الترتيب الأبجدي default لكل قوائم الطلاب
  const students = useMemo(
    () => storage.getUsers()
      .filter(u => u.role === 'student')
      .sort((a, b) => compareArabicNames(a.fullName, b.fullName)),
    []
  );
  const courses = storage.getCourses();

  // ✅ AOU 2.0: بحث الطلاب في Modal الإضافة
  const [studentSearch, setStudentSearch] = useState('');
  const [showStudentDropdown, setShowStudentDropdown] = useState(false);
  const [courseSearch, setCourseSearch] = useState('');
  const [showCourseDropdown, setShowCourseDropdown] = useState(false);

  const [filterMode, setFilterMode] = useState<'all' | 'course' | 'student'>('all');
  const [courseFilter, setCourseFilter] = useState('');
  const [studentFilter, setStudentFilter] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 20;

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [newEnrollment, setNewEnrollment] = useState({ studentId: '', courseId: '' });
  const [error, setError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string>('');
  const [showToast, setShowToast] = useState(false);

  React.useEffect(() => {
    const handleUpdate = () => {
      setEnrollments(storage.getEnrollments());
    };
    return storage.subscribe(handleUpdate);
  }, []);

  const activeSemId = settings.activeSemesterId || 'sem-default';

  const filtered = enrollments.filter(e => {
    const eSemId = e.semesterId || 'sem-default';
    const isSameSem = eSemId === activeSemId;
    if (!isSameSem) return false;

    if (filterMode === 'all') return true;
    if (filterMode === 'course') return courseFilter === '' || e.courseId === courseFilter;
    if (filterMode === 'student') {
      if (!studentFilter) return true;
      const student = students.find(s => s.id === e.studentId);
      if (!student) return false;
      const term = studentFilter.toLowerCase();
      return student.fullName.toLowerCase().includes(term) || student.universityId.toLowerCase().includes(term);
    }
    return true;
  });

  const totalPages = Math.ceil(filtered.length / itemsPerPage);
  const paginated = filtered.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  const handleAddEnrollment = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const { studentId, courseId } = newEnrollment;
    if (!studentId || !courseId) return;

    // RULE 1: Max 6 per semester
    const studentSems = enrollments.filter(e => e.studentId === studentId && (e.semesterId || 'sem-default') === activeSemId);
    if (studentSems.length >= 6) {
      setError(lang === 'AR' ? 'الحد الأقصى هو 6 مواد لكل فصل' : 'Maximum 6 courses per semester reached for this student');
      return;
    }

    // Duplicate in same sem check
    if (studentSems.some(e => e.courseId === courseId)) {
      setError(lang === 'AR' ? 'المادة مسجلة بالفعل لهذا الفصل' : 'Already enrolled in this course for this semester');
      return;
    }

    // RULE 2: Previous semesters check
    const targetCourse = courses.find(c => c.id === courseId);
    const normTitle = (s?: string) => (s || '').trim().toLowerCase();
    const alreadyTaken = enrollments.some(e =>
      e.studentId === studentId &&
      (e.semesterId || 'sem-default') !== activeSemId &&
      normTitle(courses.find(c => c.id === e.courseId)?.title) === normTitle(targetCourse?.title)
    );

    if (alreadyTaken) {
      setError(lang === 'AR' ? 'لا يمكن تسجيل هذه المادة لأنها مسجلة في فصل سابق' : 'This student already took this course in a previous semester');
      return;
    }

    const enrollment: Enrollment = {
      id: crypto.randomUUID(),
      studentId,
      courseId,
      enrolledAt: new Date().toISOString(),
      semesterId: activeSemId
    };

    const next = [...enrollments, enrollment];
    // ✅ saveEnrollment يُرسل صفّاً واحداً فقط؛ setEnrollments كان يعيد upsert لكل التسجيلات في كل إضافة.
    storage.saveEnrollment(enrollment).catch(err => console.error('Save enrollment failed:', err));
    setEnrollments(next);
    setIsModalOpen(false);
    setNewEnrollment({ studentId: '', courseId: '' });
    setStudentSearch('');
    setCourseSearch('');
    const student = students.find(s => s.id === studentId);
    const course = courses.find(c => c.id === courseId);
    if (user) logAudit({ adminId: user.id, adminName: user.fullName, action: 'enroll_student', targetType: 'enrollment', targetId: enrollment.id, details: { studentName: student?.fullName, courseName: course?.title } });

    setShowToast(true);
    setTimeout(() => setShowToast(false), 3000);
  };

  const handleDelete = async (id: string) => {
    if (confirm(lang === 'AR' ? 'هل أنت متأكد من حذف هذا التسجيل؟' : 'Are you sure you want to delete this enrollment?')) {
      try {
        const enrollment = enrollments.find(e => e.id === id);
        const student = students.find(s => s.id === enrollment?.studentId);
        const course = courses.find(c => c.id === enrollment?.courseId);
        const remaining = await storage.deleteEnrollment(id);
        setEnrollments(remaining);
        if (user) logAudit({ adminId: user.id, adminName: user.fullName, action: 'unenroll_student', targetType: 'enrollment', targetId: id, details: { studentName: student?.fullName, courseName: course?.title } });
      } catch (err) {
        console.error('Delete failed:', err);
        setDeleteError(lang === 'AR' ? 'فشل حذف التسجيل' : 'Failed to delete enrollment');
      }
    }
  };

  const getMajorLabel = (major: string) => {
    return t.majorList[major as keyof typeof t.majorList] || major;
  };

  const exportEnrollments = async () => {
    const XLSX = await import('xlsx');
    const isAR = lang === 'AR';
    const data = filtered.map(e => {
      const s = students.find(stu => stu.id === e.studentId);
      const c = courses.find(cou => cou.id === e.courseId);
      return {
        [isAR ? 'الرقم الجامعي' : 'University ID']: s?.universityId || '',
        [isAR ? 'اسم الطالب' : 'Student Name']: s?.fullName || '',
        [isAR ? 'التخصص' : 'Major']: s?.major ? getMajorLabel(s.major) : '',
        [isAR ? 'اسم المادة' : 'Course Title']: c ? translate(c, 'title') : '',
        [isAR ? 'تاريخ التسجيل' : 'Enrolled Date']: new Date(e.enrolledAt).toLocaleDateString()
      };
    });
    const worksheet = XLSX.utils.json_to_sheet(data);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, isAR ? 'التسجيلات' : 'Enrollments');
    XLSX.writeFile(workbook, `Enrollments_${activeSemId}.xlsx`);
  };

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      {showToast && (
        <div className="fixed top-24 left-1/2 -translate-x-1/2 z-[300] bg-success text-white px-6 py-3 rounded-2xl shadow-premium flex items-center gap-2 animate-in slide-in-from-top-4">
          <CheckCircle size={18} />
          <span className="font-black text-xs uppercase tracking-widest">{lang === 'AR' ? 'تمت الإضافة بنجاح' : 'Added Successfully'}</span>
        </div>
      )}
      {deleteError && (
        <div className="fixed top-24 left-1/2 -translate-x-1/2 z-[300] bg-red-500 text-white px-6 py-3 rounded-2xl shadow-lg flex items-center gap-2 animate-in slide-in-from-top-4">
          <AlertCircle size={18} />
          <span className="font-black text-xs">{deleteError}</span>
          <button onClick={() => setDeleteError('')} className="ml-2 opacity-70 hover:opacity-100"><X size={14} /></button>
        </div>
      )}

      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <h1 className="text-title tracking-tight">{t.enrollments}</h1>
          <p className="font-medium text-text-secondary mt-1">{lang === 'AR' ? 'إدارة تسجيلات الطلاب في المواد' : 'Manage student course registrations'}</p>
        </div>
        <div className="flex flex-wrap items-center gap-4 w-full md:w-auto">
          <SemesterControls />
          <button onClick={() => setIsModalOpen(true)} className="bg-gold-gradient text-white px-6 py-3 rounded-2xl font-black shadow-premium hover:shadow-premium-hover active:scale-95 transition-all flex items-center gap-2 text-sm uppercase tracking-widest">
            <Plus size={18} /> {lang === 'AR' ? 'إضافة تسجيل' : 'Add Enrollment'}
          </button>
        </div>
      </div>

      <div className="bg-card p-4 md:p-6 rounded-[2.5rem] border border-border shadow-sm flex flex-col md:flex-row gap-4 items-center">
        <div className="flex flex-wrap items-center gap-2 bg-surface p-1.5 rounded-xl border border-border w-full md:w-auto">
          <button onClick={() => { setFilterMode('all'); setCurrentPage(1); }} className={`px-4 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all ${filterMode === 'all' ? 'bg-card text-primary shadow-sm border border-border' : 'text-text-secondary hover:text-text-primary border border-transparent hover:bg-card/50'}`}>{t.filterAll}</button>
          <button onClick={() => { setFilterMode('course'); setCurrentPage(1); }} className={`px-4 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all ${filterMode === 'course' ? 'bg-card text-primary shadow-sm border border-border' : 'text-text-secondary hover:text-text-primary border border-transparent hover:bg-card/50'}`}>{t.filterByCourse}</button>
          <button onClick={() => { setFilterMode('student'); setCurrentPage(1); }} className={`px-4 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all ${filterMode === 'student' ? 'bg-card text-primary shadow-sm border border-border' : 'text-text-secondary hover:text-text-primary border border-transparent hover:bg-card/50'}`}>{t.filterByStudent}</button>
        </div>

        <div className="relative flex-1 w-full min-w-[200px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary" size={16} />
          <input
            type="text"
            placeholder={lang === 'AR' ? 'بحث باسم الطالب أو الرقم الجامعي...' : 'Search student...'}
            value={studentFilter}
            onChange={e => { setStudentFilter(e.target.value); setFilterMode('student'); setCurrentPage(1); }}
            className="w-full pl-10 pr-4 py-2.5 bg-surface border border-border rounded-xl outline-none font-bold text-xs text-text-primary focus:ring-2 focus:ring-primary transition-all"
          />
        </div>

        {filterMode === 'course' && (
          <select value={courseFilter} onChange={e => { setCourseFilter(e.target.value); setCurrentPage(1); }} className="w-full md:w-auto md:flex-1 px-4 py-2.5 bg-surface border border-border rounded-xl outline-none font-bold text-xs uppercase tracking-widest text-text-primary focus:ring-2 focus:ring-primary transition-all appearance-none cursor-pointer">
            <option value="">{lang === 'AR' ? 'جميع المواد' : 'All Courses'}</option>
            {courses.filter(c => !settings.activeSemesterId || c.semesterId === settings.activeSemesterId).map(c => <option key={c.id} value={c.id}>{translate(c, 'title')}</option>)}
          </select>
        )}

        <button onClick={exportEnrollments} className="w-full md:w-auto md:ml-auto px-6 py-2.5 border border-border text-text-secondary hover:text-text-primary bg-surface hover:bg-card rounded-xl font-black text-[10px] uppercase tracking-widest transition-all flex items-center justify-center gap-2">
          <Download size={14} /> {t.exportExcel}
        </button>
      </div>

      <div className="bg-card rounded-[2.5rem] shadow-sm border border-border overflow-hidden overflow-x-auto">
        <table className="w-full text-left">
          <thead>
            <tr className="bg-surface border-b border-border">
              <th className="px-6 py-5 text-[10px] font-black uppercase tracking-widest text-text-secondary">{t.fullName}</th>
              <th className="px-6 py-5 text-[10px] font-black uppercase tracking-widest text-text-secondary">{t.courseTitle}</th>
              <th className="px-6 py-5 text-[10px] font-black uppercase tracking-widest text-text-secondary">{lang === 'AR' ? 'التاريخ' : 'Date'}</th>
              <th className="px-6 py-5 w-10"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {paginated.map(e => {
              const student = students.find(s => s.id === e.studentId);
              const course = courses.find(c => c.id === e.courseId);
              return (
                <tr key={e.id} className="hover:bg-surface transition-colors group">
                  <td className="px-6 py-4">
                    <div className="flex flex-col">
                      <span className="font-bold text-text-primary">{student?.fullName}</span>
                      <span className="text-[10px] font-mono text-text-secondary mt-0.5">{student?.universityId}</span>
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <div className="flex flex-col">
                      <span className="font-bold text-text-primary">{translate(course, 'title')}</span>
                    </div>
                  </td>
                  <td className="px-6 py-4 text-xs font-bold text-text-secondary">
                    {new Date(e.enrolledAt).toLocaleDateString()}
                  </td>
                  <td className="px-6 py-4 text-right">
                    <button onClick={() => handleDelete(e.id)} className="text-text-secondary hover:text-red-500 hover:bg-red-500/10 transition-colors p-2 rounded-lg border border-transparent hover:border-red-500/20 opacity-0 group-hover:opacity-100">
                      <Trash2 size={16} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {filtered.length === 0 && (
          <div className="text-center py-20 text-text-secondary text-xs font-black uppercase tracking-widest">{t.noData}</div>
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
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-card w-full max-w-md rounded-[2.5rem] border border-border shadow-2xl overflow-hidden flex flex-col max-h-[90vh] animate-in zoom-in-95 duration-200">
            <div className="p-6 md:p-8 border-b border-border flex justify-between items-center bg-surface">
              <h2 className="text-xl font-black text-text-primary">{lang === 'AR' ? 'إضافة تسجيل جديد' : 'Add New Enrollment'}</h2>
              <button onClick={() => { setIsModalOpen(false); setStudentSearch(''); setCourseSearch(''); setNewEnrollment({ studentId: '', courseId: '' }); }} className="text-text-secondary hover:text-red-500 transition-colors"><X size={24} /></button>
            </div>

            <form onSubmit={handleAddEnrollment} className="p-6 md:p-8 space-y-6 overflow-y-auto custom-scrollbar flex-1">
              {error && (
                <div className="p-4 bg-red-500/10 border border-red-500/20 rounded-2xl flex items-center gap-3 text-red-500 animate-in shake">
                  <AlertCircle size={20} className="shrink-0" />
                  <p className="text-xs font-black uppercase tracking-wider">{error}</p>
                </div>
              )}

              <div className="space-y-5">
                {/* ✅ AOU 2.0: Searchable student dropdown */}
                <div className="space-y-1.5 relative">
                  <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">{t.students}</label>
                  <div className="relative">
                    {(() => {
                      const selectedStudent = students.find(s => s.id === newEnrollment.studentId);
                      // عند اختيار طالب، اعرض اسمه. عند البحث، اعرض الـ search term.
                      const inputValue = showStudentDropdown
                        ? studentSearch
                        : (selectedStudent ? `${selectedStudent.universityId} - ${selectedStudent.fullName}` : '');
                      return (
                        <>
                          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary pointer-events-none" size={16} />
                          <input
                            type="text"
                            placeholder={lang === 'AR' ? 'ابحث باسم الطالب أو الرقم الجامعي...' : 'Search by name or university ID...'}
                            value={inputValue}
                            onChange={(e) => {
                              setStudentSearch(e.target.value);
                              setShowStudentDropdown(true);
                              if (!e.target.value) setNewEnrollment({ ...newEnrollment, studentId: '' });
                            }}
                            onFocus={() => setShowStudentDropdown(true)}
                            onBlur={() => setTimeout(() => setShowStudentDropdown(false), 200)}
                            className="w-full pl-10 pr-10 py-3 bg-surface border border-border rounded-xl outline-none font-bold text-xs text-text-primary focus:ring-2 focus:ring-primary transition-all"
                          />
                          {newEnrollment.studentId && (
                            <button
                              type="button"
                              onClick={() => {
                                setNewEnrollment({ ...newEnrollment, studentId: '' });
                                setStudentSearch('');
                              }}
                              className="absolute right-3 top-1/2 -translate-y-1/2 text-text-secondary hover:text-red-500 transition-colors"
                            >
                              <X size={14} />
                            </button>
                          )}
                        </>
                      );
                    })()}
                  </div>
                  {showStudentDropdown && (() => {
                    const term = studentSearch.toLowerCase().trim();
                    const matches = term
                      ? students.filter(s =>
                          s.fullName.toLowerCase().includes(term) ||
                          s.universityId.toLowerCase().includes(term) ||
                          (s.email || '').toLowerCase().includes(term))
                      : students;
                    return (
                      <div className="absolute z-50 mt-1 w-full max-h-64 overflow-y-auto bg-card border border-border rounded-xl shadow-lg custom-scrollbar">
                        {matches.length === 0 ? (
                          <div className="px-4 py-3 text-xs text-text-secondary text-center font-bold">
                            {lang === 'AR' ? 'لا توجد نتائج' : 'No results'}
                          </div>
                        ) : (
                          matches.slice(0, 50).map(s => (
                            <button
                              key={s.id}
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                setNewEnrollment({ ...newEnrollment, studentId: s.id });
                                setStudentSearch('');
                                setShowStudentDropdown(false);
                              }}
                              className={`w-full px-4 py-2.5 text-left flex items-center justify-between gap-2 hover:bg-primary/5 transition-colors border-b border-border/50 last:border-b-0 ${
                                newEnrollment.studentId === s.id ? 'bg-primary/10' : ''
                              }`}
                            >
                              <div className="flex flex-col min-w-0 flex-1">
                                <span className="font-bold text-text-primary text-xs truncate">{s.fullName}</span>
                                <span className="text-[10px] font-mono text-text-secondary">{s.universityId}</span>
                              </div>
                              {newEnrollment.studentId === s.id && <Check size={14} className="text-primary shrink-0" />}
                            </button>
                          ))
                        )}
                        {matches.length > 50 && (
                          <div className="px-4 py-2 text-[10px] text-text-secondary text-center font-bold bg-surface border-t border-border">
                            {lang === 'AR' ? `${matches.length - 50} نتيجة إضافية — ابحث للتضييق` : `${matches.length - 50} more results — refine search`}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>

                {/* ✅ AOU 2.0: Searchable course dropdown */}
                <div className="space-y-1.5 relative">
                  <label className="text-[10px] font-black uppercase tracking-widest ml-1 text-text-secondary">{t.courses}</label>
                  <div className="relative">
                    {(() => {
                      const availableCourses = courses.filter(c => !settings.activeSemesterId || c.semesterId === settings.activeSemesterId);
                      const selectedCourse = availableCourses.find(c => c.id === newEnrollment.courseId);
                      const inputValue = showCourseDropdown
                        ? courseSearch
                        : (selectedCourse ? translate(selectedCourse, 'title') : '');
                      return (
                        <>
                          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary pointer-events-none" size={16} />
                          <input
                            type="text"
                            placeholder={lang === 'AR' ? 'ابحث باسم المادة...' : 'Search by course name...'}
                            value={inputValue}
                            onChange={(e) => {
                              setCourseSearch(e.target.value);
                              setShowCourseDropdown(true);
                              if (!e.target.value) setNewEnrollment({ ...newEnrollment, courseId: '' });
                            }}
                            onFocus={() => setShowCourseDropdown(true)}
                            onBlur={() => setTimeout(() => setShowCourseDropdown(false), 200)}
                            className="w-full pl-10 pr-10 py-3 bg-surface border border-border rounded-xl outline-none font-bold text-xs text-text-primary focus:ring-2 focus:ring-primary transition-all"
                          />
                          {newEnrollment.courseId && (
                            <button
                              type="button"
                              onClick={() => {
                                setNewEnrollment({ ...newEnrollment, courseId: '' });
                                setCourseSearch('');
                              }}
                              className="absolute right-3 top-1/2 -translate-y-1/2 text-text-secondary hover:text-red-500 transition-colors"
                            >
                              <X size={14} />
                            </button>
                          )}
                        </>
                      );
                    })()}
                  </div>
                  {showCourseDropdown && (() => {
                    const availableCourses = courses.filter(c => !settings.activeSemesterId || c.semesterId === settings.activeSemesterId);
                    const term = courseSearch.toLowerCase().trim();
                    const matches = term
                      ? availableCourses.filter(c =>
                          translate(c, 'title').toLowerCase().includes(term))
                      : availableCourses;
                    return (
                      <div className="absolute z-50 mt-1 w-full max-h-64 overflow-y-auto bg-card border border-border rounded-xl shadow-lg custom-scrollbar">
                        {matches.length === 0 ? (
                          <div className="px-4 py-3 text-xs text-text-secondary text-center font-bold">
                            {lang === 'AR' ? 'لا توجد نتائج' : 'No results'}
                          </div>
                        ) : (
                          matches.map(c => (
                            <button
                              key={c.id}
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                setNewEnrollment({ ...newEnrollment, courseId: c.id });
                                setCourseSearch('');
                                setShowCourseDropdown(false);
                              }}
                              className={`w-full px-4 py-2.5 text-left flex items-center justify-between gap-2 hover:bg-primary/5 transition-colors border-b border-border/50 last:border-b-0 ${
                                newEnrollment.courseId === c.id ? 'bg-primary/10' : ''
                              }`}
                            >
                              <div className="flex flex-col min-w-0 flex-1">
                                <span className="font-bold text-text-primary text-xs truncate">{translate(c, 'title')}</span>
                              </div>
                              {newEnrollment.courseId === c.id && <Check size={14} className="text-primary shrink-0" />}
                            </button>
                          ))
                        )}
                      </div>
                    );
                  })()}
                </div>
              </div>

              <div className="pt-4 border-t border-border mt-6">
                <button type="submit" className="w-full py-4 bg-gold-gradient text-white font-black rounded-2xl shadow-premium hover:shadow-premium-hover active:scale-[0.98] transition-all flex items-center justify-center gap-2 uppercase text-[10px] tracking-widest">
                  <Save size={18} /> {lang === 'AR' ? 'تأكيد التسجيل' : 'Confirm Enrollment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminEnrollments;
