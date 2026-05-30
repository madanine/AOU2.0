
import React, { useState, useEffect, useRef } from 'react';
import { useApp } from '@/App';
import { storage } from '@/lib/storage';
import { Course, User, Enrollment, AttendanceRecord, ParticipationRecord } from '@/types';
import { BookOpen, CheckCircle, XCircle, Save, Download, Undo2, AlertTriangle, Check, Minus, FileStack, User as UserIcon, Search, Star } from 'lucide-react';
import { compareArabicNames } from '@/lib/sortUtils';
import { logAudit } from '@/lib/auditLog';

// ✅ AOU 2.0: helper لجلب الطلاب مرتبين أبجدياً (أ-ي)
const getSortedStudents = () =>
  storage.getUsers()
    .filter(u => u.role === 'student')
    .sort((a, b) => compareArabicNames(a.fullName, b.fullName));

const AdminAttendance: React.FC = () => {
  const { user, t, translate, lang, settings, dataReady } = useApp();
  const [courses, setCourses] = useState<Course[]>(storage.getCourses());
  const [students, setStudents] = useState<User[]>(getSortedStudents());
  const [enrollments, setEnrollments] = useState<Enrollment[]>(storage.getEnrollments());
  
  const [viewMode, setViewMode] = useState<'course' | 'student'>('course');
  const [selectedCourseId, setSelectedCourseId] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  
  // Student-specific search/view state
  const [targetStudentId, setTargetStudentId] = useState('');
  const [studentSearchTerm, setStudentSearchTerm] = useState('');
  const [showStudentDropdown, setShowStudentDropdown] = useState(false);

  // 1. Attendance state management
  const [attendance, setAttendance] = useState<AttendanceRecord>(() => storage.getAttendance());
  const [participation, setParticipation] = useState<ParticipationRecord>(() => storage.getParticipation());
  
  const [selectedStudents, setSelectedStudents] = useState<Set<string>>(new Set());
  const [selectedLecture, setSelectedLecture] = useState<number | 'all'>(1);
  const [undoStack, setUndoStack] = useState<AttendanceRecord | null>(null);
  const [participationUndoStack, setParticipationUndoStack] = useState<ParticipationRecord | null>(null);
  
  // Debounce refs
  const attendanceSaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const participationSaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const isFirstAttendanceRender = useRef(true);
  const isFirstParticipationRender = useRef(true);
  const isDirty = useRef(false);
  // isSyncing: blocks handleUpdate from overwriting local state during any sync/save operation
  const isSyncing = useRef(false);

  // Status for feedback
  const [isSaving, setIsSaving] = useState(false);
  const [showToast, setShowToast] = useState(false);
  const [showErrorToast, setShowErrorToast] = useState(false);
  const [sortOrder, setSortOrder] = useState<'A-Z' | 'default'>('A-Z');

  const [confirmModal, setConfirmModal] = useState<{
    show: boolean;
    type: 'present' | 'absent' | 'participated' | 'not_participated';
    scope: 'selected' | 'all';
    category?: 'attendance' | 'participation';
  } | null>(null);

  const activeSemId = settings.activeSemesterId;

  // Update basic data, but do NOT overwrite attendance/participation 
  // to avoid destroying the admin's unsaved checkmarks.
  useEffect(() => {
    const handleUpdate = () => {
      setCourses(storage.getCourses());
      setStudents(getSortedStudents());
      setEnrollments(storage.getEnrollments());
      // Only update attendance/participation if we are NOT dirty AND NOT in the middle of a sync.
      // isSyncing protects against Realtime/secondary-sync callbacks overwriting freshly saved data.
      if (!isDirty.current && !isSyncing.current) {
        setAttendance(storage.getAttendance());
        setParticipation(storage.getParticipation());
      }
    };
    const unsubscribe = storage.subscribe(handleUpdate);
    return () => unsubscribe();
  }, []);

  // When data becomes ready (e.g. initial server sync completes), load the attendance records once.
  useEffect(() => {
    if (dataReady) {
      setAttendance(storage.getAttendance());
      setParticipation(storage.getParticipation());
    }
  }, [dataReady]);

  // RELIABILITY FIX: Sync specific course data from Supabase whenever a course is selected.
  // This bypasses the global 1000-row limit issue and ensures the admin sees 
  // exactly what is in the database for the active course.
  useEffect(() => {
    if (selectedCourseId) {
      const syncCourseData = async () => {
        isSyncing.current = true;
        setIsSaving(true); // Show a subtle "loading" state
        try {
          // Both will update localStorage and notify listeners
          await Promise.all([
            (storage as any).syncAttendanceForCourse(selectedCourseId),
            (storage as any).syncParticipationForCourse(selectedCourseId)
          ]);
          // After sync, update local component state
          setAttendance(storage.getAttendance());
          setParticipation(storage.getParticipation());
          isDirty.current = false;
        } catch (err) {
          console.error('Failed to sync course data:', err);
        } finally {
          setIsSaving(false);
          isSyncing.current = false;
        }
      };
      syncCourseData();
    }
  }, [selectedCourseId]);

  useEffect(() => {
    if (targetStudentId) {
      const syncStudentData = async () => {
        try {
          await Promise.all([
            (storage as any).syncStudentAttendance(targetStudentId),
          ]);
          setAttendance(storage.getAttendance());
          setParticipation(storage.getParticipation());
        } catch (err) {
          console.error('Failed to sync student data:', err);
        }
      };
      syncStudentData();
    }
  }, [targetStudentId]);

  // Guard: If data isn't ready from the server, don't allow interactions or saves.
  if (!dataReady) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[400px] gap-4">
        <div className="w-10 h-10 border-4 border-primary border-t-transparent rounded-full animate-spin" />
        <p className="font-black text-xs uppercase tracking-widest text-text-secondary animate-pulse">
          {lang === 'AR' ? 'جاري مزامنة البيانات المسجلة...' : 'Syncing recorded data...'}
        </p>
      </div>
    );
  }

  // Auto-saves are REMOVED as requested.
  // Saving is now purely manual via the handleSave button.

  const visibleCourses = (user?.role === 'admin'
    ? courses
    : courses.filter(c => user?.assignedCourses?.includes(c.id))
  ).filter(c => !activeSemId || c.semesterId === activeSemId);

  // Security Fix: Filter student list for supervisors
  const searchableStudents = students.filter(s => {
    if (user?.role === 'admin') return true;
    return enrollments.some(e => 
      e.studentId === s.id && 
      user?.assignedCourses?.includes(e.courseId)
    );
  });

  // Student View: Get courses for selected student (Security Filtered)
  const studentCourses = targetStudentId
    ? enrollments
      .filter(e => e.studentId === targetStudentId && (!activeSemId || e.semesterId === activeSemId))
      .map(e => courses.find(c => c.id === e.courseId))
      .filter(c => c && (user?.role === 'admin' || user?.assignedCourses?.includes(c.id))) as Course[]
    : [];

  const currentCourse = courses.find(c => c.id === selectedCourseId);
  // ✅ AOU 2.0: عدد المحاضرات ديناميكي (من المادة أو الفصل أو 12 default)
  const activeSemesterObj = storage.getSemesters().find(s => s.id === settings.activeSemesterId);
  const effectiveLectureCount = currentCourse?.lectureCount
    ?? activeSemesterObj?.lectureCount
    ?? 12;
  const lectures = Array.from({ length: effectiveLectureCount }, (_, i) => i + 1);

  // ✅ AOU 2.0 perf: useMemo لتجنب إعادة الحساب في كل render
  //    الـ enrolledStudents يُحسب فقط عند تغيير المادة أو الطلاب أو enrollments أو الفصل
  const enrolledStudents = React.useMemo(() => {
    const filtered = students.filter(s =>
      enrollments.some(e =>
        e.studentId === s.id &&
        e.courseId === selectedCourseId &&
        (!activeSemId || e.semesterId === activeSemId)
      )
    );
    // ✅ AOU 2.0: ترتيب أبجدي default (Intl Collator في sortUtils)
    if (sortOrder === 'A-Z') {
      return [...filtered].sort((a, b) => a.fullName.localeCompare(b.fullName, 'ar'));
    }
    return filtered;
  }, [students, enrollments, selectedCourseId, activeSemId, sortOrder]);

  const handleToggle = (studentId: string, lectureIdx: number, courseId: string = selectedCourseId) => {
    isDirty.current = true;
    setAttendance(prev => {
      const courseRecord = prev[courseId] || {};
      const studentArr = [...(courseRecord[studentId] || Array(effectiveLectureCount).fill(null))];

      const current = studentArr[lectureIdx];
      // 3-State Logic: null → true (Present) → false (Absent) → null (Unmarked)
      if (current === null || current === undefined) {
        studentArr[lectureIdx] = true;
      } else if (current === true) {
        studentArr[lectureIdx] = false;
      } else {
        studentArr[lectureIdx] = null;
      }

      return {
        ...prev,
        [courseId]: { ...courseRecord, [studentId]: studentArr }
      };
    });
  };

  const handleParticipationToggle = (studentId: string, lectureIdx: number, courseId: string = selectedCourseId) => {
    isDirty.current = true;
    setParticipation(prev => {
      const courseRecord = prev[courseId] || {};
      const studentArr = [...(courseRecord[studentId] || Array(effectiveLectureCount).fill(null))];

      const current = studentArr[lectureIdx];
      // Logic: null -> true -> null (toggle participated)
      if (current === null || current === undefined || current === false) {
        studentArr[lectureIdx] = true;
      } else {
        studentArr[lectureIdx] = null;
      }

      return {
        ...prev,
        [courseId]: { ...courseRecord, [studentId]: studentArr }
      };
    });
  };

  const applyBulk = (type: 'present' | 'absent', scope: 'selected' | 'all') => {
    isDirty.current = true;
    setUndoStack(JSON.parse(JSON.stringify(attendance)));
    setAttendance(prev => {
      const courseRecord = { ...(prev[selectedCourseId] || {}) };
      const targets = scope === 'all' ? enrolledStudents : enrolledStudents.filter(s => selectedStudents.has(s.id));

      targets.forEach(s => {
        const studentArr = [...(courseRecord[s.id] || Array(effectiveLectureCount).fill(null))];
        const val = type === 'present';
        if (selectedLecture === 'all') {
          for (let i = 0; i < effectiveLectureCount; i++) studentArr[i] = val;
        } else {
          studentArr[(selectedLecture as number) - 1] = val;
        }
        courseRecord[s.id] = studentArr;
      });

      return { ...prev, [selectedCourseId]: courseRecord };
    });
    setConfirmModal(null);
  };

  const applyParticipationBulk = (type: 'participated' | 'not_participated', scope: 'selected' | 'all') => {
    isDirty.current = true;
    setParticipationUndoStack(JSON.parse(JSON.stringify(participation)));
    setParticipation(prev => {
      const courseRecord = { ...(prev[selectedCourseId] || {}) };
      const targets = scope === 'all' ? enrolledStudents : enrolledStudents.filter(s => selectedStudents.has(s.id));

      targets.forEach(s => {
        const studentArr = [...(courseRecord[s.id] || Array(effectiveLectureCount).fill(null))];
        const val = type === 'participated' ? true : null;
        if (selectedLecture === 'all') {
          for (let i = 0; i < effectiveLectureCount; i++) studentArr[i] = val;
        } else {
          studentArr[(selectedLecture as number) - 1] = val;
        }
        courseRecord[s.id] = studentArr;
      });

      return { ...prev, [selectedCourseId]: courseRecord };
    });
    setConfirmModal(null);
  };

  const undoLast = () => {
    if (undoStack) {
      setAttendance(undoStack);
      setUndoStack(null);
    }
  };

  const undoParticipation = () => {
    if (participationUndoStack) {
      setParticipation(participationUndoStack);
      setParticipationUndoStack(null);
    }
  };

  const handleSave = async () => {
    if (isSaving) return;
    setIsSaving(true);
    isSyncing.current = true;
    try {
      // Pass selectedCourseId so only the current course is sent to Supabase.
      // Sending all courses at once causes Supabase to reject the request (too many rows).
      await (storage as any).setAttendance(attendance, selectedCourseId);
      await (storage as any).setParticipation(participation, selectedCourseId);
      isDirty.current = false;
      if (user) logAudit({ adminId: user.id, adminName: user.fullName, action: 'save_attendance', targetType: 'course', targetId: selectedCourseId });
      setShowToast(true);
      setTimeout(() => setShowToast(false), 3000);
    } catch (err) {
      console.error('Attendance save failed:', err);
      setShowErrorToast(true);
      setTimeout(() => setShowErrorToast(false), 5000);
    } finally {
      setIsSaving(false);
      setTimeout(() => { isSyncing.current = false; }, 8000);
    }
  };

  const toggleAllStudents = () => {
    if (selectedStudents.size === enrolledStudents.length) {
      setSelectedStudents(new Set());
    } else {
      setSelectedStudents(new Set(enrolledStudents.map(s => s.id)));
    }
  };

  const getCourseDataForExcel = (course: Course) => {
    const records = attendance[course.id] || {};
    const studentsInCourse = students.filter(s =>
      enrollments.some(e =>
        e.studentId === s.id &&
        e.courseId === course.id &&
        (!activeSemId || e.semesterId === activeSemId)
      )
    );

    return studentsInCourse.map((s, idx) => {
      const row: any = {
        'م': idx + 1,
        'الرقم الجامعي': s.universityId,
        'اسم الطالب/ة': s.fullName,
        'التخصص': s.major ? t.majorList[s.major] || s.major : '—'
      };
      lectures.forEach((l, i) => {
        const val = records[s.id]?.[i];
        row[`${l}م`] = val === true ? 'ح' : (val === false ? 'غ' : '—');
      });
      return row;
    });
  };

  const exportCourseToExcel = async (course: Course) => {
    const XLSX = await import('xlsx');
    const data = getCourseDataForExcel(course);
    const semesterName = storage.getSemesters().find(s => s.id === activeSemId)?.name || 'MASTER';

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet([]);

    XLSX.utils.sheet_add_aoa(ws, [
      [`اسم المادة: ${translate(course, 'title')}`],
      [`دكتور/ة المادة: ${translate(course, 'doctor')}`],
      [`الفصل الدراسي: ${semesterName}`],
      ['']
    ], { origin: 'A1' });

    XLSX.utils.sheet_add_json(ws, data, { origin: 'A5' });
    const sheetTitle = translate(course, 'title').replace(/[\\/?*\[\]:]/g, '').substring(0, 31) || 'Course';
    XLSX.utils.book_append_sheet(wb, ws, sheetTitle);
    XLSX.writeFile(wb, `${translate(course, 'title').replace(/[\\/?*\[\]:]/g, '_')}_${semesterName}_Attendance.xlsx`);
  };

  const exportAllCoursesToExcel = async () => {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    const semesterName = storage.getSemesters().find(s => s.id === activeSemId)?.name || 'MASTER';
    let addedSheets = 0;

    visibleCourses.forEach(course => {
      const data = getCourseDataForExcel(course);
      if (data.length > 0) {
        const ws = XLSX.utils.json_to_sheet([]);
        XLSX.utils.sheet_add_aoa(ws, [
          [`اسم المادة: ${translate(course, 'title')}`],
          [`دكتور/ة المادة: ${translate(course, 'doctor')}`],
          [`الفصل الدراسي: ${semesterName}`],
          ['']
        ], { origin: 'A1' });
        XLSX.utils.sheet_add_json(ws, data, { origin: 'A5' });
        const sheetTitle = ((translate(course, 'title').replace(/[\\/?*\[\]:]/g, '').substring(0, 27) || 'Course') + '_' + (addedSheets + 1)).substring(0, 31);
        XLSX.utils.book_append_sheet(wb, ws, sheetTitle);
        addedSheets++;
      }
    });

    if (addedSheets > 0) {
      XLSX.writeFile(wb, `attendance-all-courses-${semesterName}.xlsx`);
    } else {
      setShowErrorToast(true);
    }
  };

  // Participation Export Functions
  const getParticipationDataForExcel = (course: Course) => {
    const records = participation[course.id] || {};
    const studentsInCourse = students.filter(s =>
      enrollments.some(e =>
        e.studentId === s.id &&
        e.courseId === course.id &&
        (!activeSemId || e.semesterId === activeSemId)
      )
    );

    return studentsInCourse.map((s, idx) => {
      const studentRecord = records[s.id] || Array(effectiveLectureCount).fill(null);

      // Calculate Grade: 1 point per participation, max 10
      const participationCount = studentRecord.filter((r: boolean | null) => r === true).length;
      const grade = Math.min(participationCount, 10);

      const row: any = {
        'م': idx + 1,
        'الرقم الجامعي': s.universityId,
        'اسم الطالب/ة': s.fullName,
        'التخصص': s.major ? t.majorList[s.major] || s.major : '—'
      };

      lectures.forEach((l, i) => {
        const val = studentRecord[i];
        row[`${l}م`] = val === true ? 'شارك' : '—';
      });

      row['الدرجة (10)'] = grade;

      return row;
    });
  };

  const exportParticipationToExcel = async (course: Course) => {
    const XLSX = await import('xlsx');
    const data = getParticipationDataForExcel(course);
    const semesterName = storage.getSemesters().find(s => s.id === activeSemId)?.name || 'MASTER';

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet([]);

    XLSX.utils.sheet_add_aoa(ws, [
      [`سجل المشاركة - اسم المادة: ${translate(course, 'title')}`],
      [`دكتور/ة المادة: ${translate(course, 'doctor')}`],
      [`الفصل الدراسي: ${semesterName}`],
      ['']
    ], { origin: 'A1' });

    XLSX.utils.sheet_add_json(ws, data, { origin: 'A5' });
    const sheetTitle = translate(course, 'title').replace(/[\\/?*\[\]:]/g, '').substring(0, 31) || 'Course';
    XLSX.utils.book_append_sheet(wb, ws, sheetTitle);
    XLSX.writeFile(wb, `${translate(course, 'title').replace(/[\\/?*\[\]:]/g, '_')}_${semesterName}_Participation.xlsx`);
  };

  const exportAllParticipationToExcel = async () => {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    const semesterName = storage.getSemesters().find(s => s.id === activeSemId)?.name || 'MASTER';
    let addedSheets = 0;

    visibleCourses.forEach(course => {
      const data = getParticipationDataForExcel(course);
      if (data.length > 0) {
        const ws = XLSX.utils.json_to_sheet([]);
        XLSX.utils.sheet_add_aoa(ws, [
          [`سجل المشاركة - اسم المادة: ${translate(course, 'title')}`],
          [`دكتور/ة المادة: ${translate(course, 'doctor')}`],
          [`الفصل الدراسي: ${semesterName}`],
          ['']
        ], { origin: 'A1' });
        XLSX.utils.sheet_add_json(ws, data, { origin: 'A5' });
        const sheetTitle = ((translate(course, 'title').replace(/[\\/?*\[\]:]/g, '').substring(0, 27) || 'Course') + '_' + (addedSheets + 1)).substring(0, 31);
        XLSX.utils.book_append_sheet(wb, ws, sheetTitle);
        addedSheets++;
      }
    });

    if (addedSheets > 0) {
      XLSX.writeFile(wb, `participation-all-courses-${semesterName}.xlsx`);
    } else {
      setShowErrorToast(true);
    }
  };

  return (
    <div className="space-y-8 animate-in fade-in duration-500 pb-10 relative">
      {showToast && (
        <div className="fixed top-8 left-1/2 -translate-x-1/2 z-[200] animate-in slide-in-from-top-4 duration-300">
          <div className="bg-success text-white px-8 py-4 rounded-2xl shadow-2xl flex items-center gap-3 border border-emerald-400">
            <Check size={20} className="font-black" />
            <span className="font-black text-sm uppercase tracking-widest">
              {lang === 'AR' ? 'تم الحفظ بنجاح وتحديث قاعدة البيانات' : 'Saved & Synced Successfully'}
            </span>
          </div>
        </div>
      )}
      {showErrorToast && (
        <div className="fixed top-8 left-1/2 -translate-x-1/2 z-[200] animate-in slide-in-from-top-4 duration-300">
          <div className="bg-red-600 text-white px-8 py-4 rounded-2xl shadow-2xl flex items-center gap-3 border border-red-400">
            <AlertTriangle size={20} className="font-black" />
            <span className="font-black text-sm uppercase tracking-widest">
              {lang === 'AR' ? 'فشل الحفظ — تحقق من الاتصال وأعد المحاولة' : 'Save Failed — Check connection & retry'}
            </span>
          </div>
        </div>
      )}

      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div className="flex flex-col">
          <h1 className="text-3xl font-black tracking-tight" style={{ color: 'var(--text-primary)' }}>{lang === 'AR' ? 'الحضور والمشاركة' : 'Attendance & Participation'}</h1>
          <div className="flex items-center gap-2">
            <p className="font-medium" style={{ color: 'var(--text-secondary)' }}>{user?.role === 'admin' ? 'نظام الحضور والمشاركة المركزي' : 'موادك المسندة'}</p>
            {isSaving && (
              <span className="flex items-center gap-1.5 px-2 py-0.5 bg-blue-50 text-blue-600 text-[10px] font-black rounded-full animate-pulse border border-blue-100">
                <span className="w-1.5 h-1.5 bg-blue-600 rounded-full animate-bounce" />
                {lang === 'AR' ? 'جاري الحفظ...' : 'Saving...'}
              </span>
            )}
          </div>
        </div>

        <div className="flex bg-gray-100 p-1 rounded-xl">
          <button
            onClick={() => setViewMode('course')}
            className={`px-4 py-2 rounded-lg text-xs font-black uppercase tracking-widest transition-all ${viewMode === 'course' ? 'bg-white shadow-sm text-[var(--primary)]' : 'text-gray-400'}`}
          >
            {lang === 'AR' ? 'حسب المادة' : 'By Course'}
          </button>
          <button
            onClick={() => setViewMode('student')}
            className={`px-4 py-2 rounded-lg text-xs font-black uppercase tracking-widest transition-all ${viewMode === 'student' ? 'bg-white shadow-sm text-[var(--primary)]' : 'text-gray-400'}`}
          >
            {lang === 'AR' ? 'حسب الطالب' : 'By Student'}
          </button>
        </div>
      </div>

      {/* Legend */}
      <div className="bg-gradient-to-r from-blue-50 to-purple-50 border border-blue-100 rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-center gap-6 text-xs font-bold">
          <div className="flex items-center gap-2">
            <CheckCircle size={16} className="text-success" />
            <span style={{ color: 'var(--text-secondary)' }}>{lang === 'AR' ? 'حاضر' : 'Present'}</span>
          </div>
          <div className="flex items-center gap-2">
            <XCircle size={16} className="text-red-500" />
            <span style={{ color: 'var(--text-secondary)' }}>{lang === 'AR' ? 'غائب' : 'Absent'}</span>
          </div>
          <div className="flex items-center gap-2">
            <Star size={16} className="text-amber-500 fill-amber-500" />
            <span style={{ color: 'var(--text-secondary)' }}>{lang === 'AR' ? 'شارك' : 'Participated'}</span>
          </div>
          <div className="flex items-center gap-2">
            <Minus size={16} className="text-gray-300" />
            <span style={{ color: 'var(--text-secondary)' }}>{lang === 'AR' ? 'لم يُسجل' : 'Not Recorded'}</span>
          </div>
        </div>
      </div>

      {viewMode === 'course' ? (
        <div className="bg-white p-6 rounded-[2rem] border border-gray-100 shadow-sm flex flex-col md:flex-row gap-4 items-center">
          <div className="flex-1 w-full flex items-center gap-3 bg-gray-50 px-4 py-3 rounded-2xl border border-gray-100">
            <BookOpen className="text-gray-400" size={20} />
            <select
              className="w-full bg-transparent outline-none font-black text-xs uppercase tracking-widest text-gray-600"
              value={selectedCourseId}
              onChange={e => setSelectedCourseId(e.target.value)}
            >
              <option value="">— {lang === 'AR' ? 'اختر المادة' : 'Select Subject'} —</option>
              {visibleCourses.map(c => <option key={c.id} value={c.id}>{translate(c, 'title')}</option>)}
            </select>
          </div>

          <div className="flex flex-wrap gap-2 w-full md:w-auto justify-center md:justify-start">
            {selectedCourseId && (
              <div className="flex items-center gap-2 bg-gray-50 px-4 py-3 rounded-2xl border border-gray-100">
                <span className="text-[10px] font-black text-gray-400 uppercase">{lang === 'AR' ? 'المحاضرة' : 'Lecture'}:</span>
                <select
                  className="bg-transparent outline-none font-black text-xs text-gray-600"
                  value={selectedLecture}
                  onChange={e => setSelectedLecture(e.target.value === 'all' ? 'all' : parseInt(e.target.value))}
                >
                  {lectures.map(l => <option key={l} value={l}>م{l}</option>)}
                  <option value="all">{lang === 'AR' ? 'الكل' : 'All'}</option>
                </select>
              </div>
            )}

            {selectedCourseId && (
              <div className="flex items-center gap-2 bg-gray-50 px-4 py-3 rounded-2xl border border-gray-100">
                <span className="text-[10px] font-black text-gray-400 uppercase">{lang === 'AR' ? 'فرزبـ:' : 'Sort By:'}</span>
                <select
                  className="bg-transparent outline-none font-black text-xs text-gray-600"
                  value={sortOrder}
                  onChange={e => setSortOrder(e.target.value as 'A-Z' | 'default')}
                >
                  <option value="A-Z">{lang === 'AR' ? 'أبجدياً (أ-ي)' : 'Alphabetical (A-Z)'}</option>
                  <option value="default">{lang === 'AR' ? 'الافتراضي' : 'Default'}</option>
                </select>
              </div>
            )}

            <div className="flex flex-wrap gap-2 justify-center">
              {selectedCourseId && (
                <button onClick={() => exportCourseToExcel(currentCourse!)} className="px-6 py-3 bg-white border border-gray-200 text-gray-600 rounded-2xl font-black text-[10px] uppercase tracking-widest hover:bg-gray-50 transition-all flex items-center gap-2 whitespace-nowrap">
                  <Download size={16} /> {lang === 'AR' ? 'تصدير' : 'Export'}
                </button>
              )}
              <button onClick={exportAllCoursesToExcel} className="px-6 py-3 bg-white border border-gray-200 text-gray-600 rounded-2xl font-black text-[10px] uppercase tracking-widest hover:bg-gray-50 transition-all flex items-center gap-2 whitespace-nowrap">
                <FileStack size={16} /> {lang === 'AR' ? 'تصدير جميع المواد' : 'Export All Courses'}
              </button>

              {/* Participation Exports */}
              <div className="w-px h-8 bg-gray-200 mx-1"></div>
              {selectedCourseId && (
                <button onClick={() => exportParticipationToExcel(currentCourse!)} className="px-6 py-3 bg-amber-50 border border-amber-200 text-amber-700 rounded-2xl font-black text-[10px] uppercase tracking-widest hover:bg-amber-100 transition-all flex items-center gap-2 whitespace-nowrap">
                  <Download size={16} /> {lang === 'AR' ? 'تصدير مشاركة' : 'Export Part.'}
                </button>
              )}
              <button onClick={exportAllParticipationToExcel} className="px-6 py-3 bg-amber-50 border border-amber-200 text-amber-700 rounded-2xl font-black text-[10px] uppercase tracking-widest hover:bg-amber-100 transition-all flex items-center gap-2 whitespace-nowrap">
                <FileStack size={16} /> {lang === 'AR' ? 'تصدير مشاركة (الكل)' : 'Export Part. (All)'}
              </button>
            </div>
          </div>
        </div>
      ) : (
        /* Student View Header - Autocomplete */
        <div className="bg-white p-6 rounded-[2rem] border border-gray-100 shadow-sm space-y-4">
          {/* Autocomplete Search Field */}
          <div className="relative">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 z-10" size={18} />
            <input
              type="text"
              placeholder={lang === 'AR' ? 'ابحث عن الطالب بالاسم أو الرقم الجامعي...' : 'Search student by name or ID...'}
              value={studentSearchTerm}
              onChange={e => {
                setStudentSearchTerm(e.target.value);
                setShowStudentDropdown(e.target.value.length > 0);
              }}
              onFocus={() => {
                if (studentSearchTerm.length > 0) setShowStudentDropdown(true);
              }}
              onBlur={() => {
                // Delay to allow clicking on dropdown items
                setTimeout(() => setShowStudentDropdown(false), 200);
              }}
              className="w-full pl-12 pr-4 py-3 bg-gray-50 border border-gray-100 rounded-2xl outline-none font-bold text-sm"
            />

            {/* Autocomplete Dropdown */}
            {showStudentDropdown && studentSearchTerm && (
              <div className="absolute top-full left-0 right-0 mt-2 bg-white border border-gray-200 rounded-2xl shadow-xl max-h-96 overflow-y-auto z-50">
                {searchableStudents
                  .filter(s => {
                    const search = studentSearchTerm.toLowerCase();
                    return (
                      s.fullName.toLowerCase().includes(search) ||
                      s.universityId.toLowerCase().includes(search)
                    );
                  })
                  .map(s => (
                    <button
                      key={s.id}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setTargetStudentId(s.id);
                        setStudentSearchTerm(`${s.universityId} - ${s.fullName}`);
                        setShowStudentDropdown(false);
                      }}
                      className="w-full px-4 py-3 text-left hover:bg-blue-50 transition-colors flex items-center gap-3 border-b border-gray-50 last:border-0"
                    >
                      <div className="w-8 h-8 rounded-lg bg-gray-100 flex items-center justify-center text-gray-500 text-xs font-black">
                        {s.fullName.charAt(0)}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-bold text-sm text-gray-900 truncate">{s.fullName}</p>
                        <p className="text-xs text-gray-500 font-mono">{s.universityId}</p>
                      </div>
                    </button>
                  ))}
                {searchableStudents.filter(s => {
                  const search = studentSearchTerm.toLowerCase();
                  return (
                    s.fullName.toLowerCase().includes(search) ||
                    s.universityId.toLowerCase().includes(search)
                  );
                }).length === 0 && (
                    <div className="px-4 py-8 text-center text-gray-400 text-sm">
                      {lang === 'AR' ? 'لا توجد نتائج' : 'No results found'}
                    </div>
                  )}
              </div>
            )}
          </div>

          {/* Selected Student Display + Save Button */}
          <div className="flex flex-col md:flex-row gap-4 items-center">
            {targetStudentId && (
              <div className="flex-1 w-full flex items-center gap-3 bg-blue-50 px-4 py-3 rounded-2xl border border-blue-100">
                <UserIcon className="text-primary" size={20} />
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-sm text-blue-900">
                    {students.find(s => s.id === targetStudentId)?.fullName}
                  </p>
                  <p className="text-xs text-primary font-mono">
                    {students.find(s => s.id === targetStudentId)?.universityId}
                  </p>
                </div>
                <button
                  onClick={() => {
                    setTargetStudentId('');
                    setStudentSearchTerm('');
                  }}
                  className="text-blue-400 hover:text-primary transition-colors"
                >
                  <XCircle size={20} />
                </button>
              </div>
            )}
            <button onClick={handleSave} disabled={isSaving} className="px-6 py-3 bg-gray-900 text-white rounded-xl font-black text-[10px] uppercase tracking-widest shadow-xl flex items-center gap-2 disabled:opacity-50">
              <Save size={16} /> {lang === 'AR' ? 'حفظ التغييرات' : 'Save Changes'}
            </button>
          </div>
        </div>
      )
      }

      {
        viewMode === 'course' && selectedCourseId ? (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center gap-3">
              <button onClick={() => setConfirmModal({ show: true, type: 'present', scope: 'all' })} className="px-4 py-2 bg-blue-50 text-primary rounded-xl font-black text-[10px] uppercase tracking-widest border border-blue-100 hover:bg-blue-100 transition-all">{lang === 'AR' ? 'تحضير الكل' : 'Mark All Present'}</button>
              <button onClick={() => setConfirmModal({ show: true, type: 'absent', scope: 'all' })} className="px-4 py-2 bg-red-50 text-red-600 rounded-xl font-black text-[10px] uppercase tracking-widest border border-red-100 hover:bg-red-100 transition-all">{lang === 'AR' ? 'غياب الكل' : 'Mark All Absent'}</button>
              <div className="w-px h-8 bg-gray-100 mx-1"></div>
              <button
                disabled={selectedStudents.size === 0}
                onClick={() => setConfirmModal({ show: true, type: 'present', scope: 'selected' })}
                className="px-4 py-2 bg-blue-600 text-white rounded-xl font-black text-[10px] uppercase tracking-widest disabled:opacity-30 transition-all shadow-md"
              >
                {lang === 'AR' ? 'تحضير المختار' : 'Mark Selected Present'}
              </button>
              <button
                disabled={selectedStudents.size === 0}
                onClick={() => setConfirmModal({ show: true, type: 'absent', scope: 'selected' })}
                className="px-4 py-2 bg-red-600 text-white rounded-xl font-black text-[10px] uppercase tracking-widest disabled:opacity-30 transition-all shadow-md"
              >
                {lang === 'AR' ? 'غياب المختار' : 'Mark Selected Absent'}
              </button>
              {undoStack && (
                <button onClick={undoLast} className="flex items-center gap-2 px-4 py-2 text-amber-600 bg-amber-50 rounded-xl font-black text-[10px] uppercase border border-amber-100">
                  <Undo2 size={14} /> {lang === 'AR' ? 'تراجع حضور' : 'Undo Attendance'}
                </button>
              )}

              {/* Participation Section */}
              <div className="w-px h-8 bg-gray-200 mx-2"></div>
              <button onClick={() => setConfirmModal({ show: true, type: 'participated', scope: 'all', category: 'participation' })} className="px-4 py-2 bg-amber-50 text-amber-600 rounded-xl font-black text-[10px] uppercase tracking-widest border border-amber-100 hover:bg-amber-100 transition-all">{lang === 'AR' ? 'مشاركة الكل' : 'Mark All Participated'}</button>
              <button onClick={() => setConfirmModal({ show: true, type: 'not_participated', scope: 'all', category: 'participation' })} className="px-4 py-2 bg-gray-50 text-gray-600 rounded-xl font-black text-[10px] uppercase tracking-widest border border-gray-100 hover:bg-gray-100 transition-all">{lang === 'AR' ? 'إلغاء مشاركة الكل' : 'Clear All Participation'}</button>
              <div className="w-px h-8 bg-gray-100 mx-1"></div>
              <button
                disabled={selectedStudents.size === 0}
                onClick={() => setConfirmModal({ show: true, type: 'participated', scope: 'selected', category: 'participation' })}
                className="px-4 py-2 bg-amber-600 text-white rounded-xl font-black text-[10px] uppercase tracking-widest disabled:opacity-30 transition-all shadow-md"
              >
                {lang === 'AR' ? 'مشاركة المختار' : 'Mark Selected Participated'}
              </button>
              <button
                disabled={selectedStudents.size === 0}
                onClick={() => setConfirmModal({ show: true, type: 'not_participated', scope: 'selected', category: 'participation' })}
                className="px-4 py-2 bg-gray-600 text-white rounded-xl font-black text-[10px] uppercase tracking-widest disabled:opacity-30 transition-all shadow-md"
              >
                {lang === 'AR' ? 'إلغاء مشاركة المختار' : 'Clear Selected Participation'}
              </button>
              {participationUndoStack && (
                <button onClick={undoParticipation} className="flex items-center gap-2 px-4 py-2 text-primary bg-primary/10 rounded-xl font-black text-[10px] uppercase border border-purple-100">
                  <Undo2 size={14} /> {lang === 'AR' ? 'تراجع مشاركة' : 'Undo Participation'}
                </button>
              )}

              <button onClick={handleSave} className="ml-auto px-6 py-2 bg-gray-900 text-white rounded-xl font-black text-[10px] uppercase tracking-widest shadow-xl flex items-center gap-2">
                <Save size={16} /> {lang === 'AR' ? 'حفظ' : 'Save'}
              </button>
            </div>

            <div className="bg-white rounded-[2rem] shadow-sm border border-gray-100 overflow-hidden overflow-x-auto">
              <table className="w-full text-left" dir={lang === 'AR' ? 'rtl' : 'ltr'}>
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-100">
                    <th className="px-6 py-4 w-12">
                      <input type="checkbox" checked={selectedStudents.size === enrolledStudents.length && enrolledStudents.length > 0} onChange={toggleAllStudents} className="w-4 h-4 rounded border-gray-300" />
                    </th>
                    <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest min-w-[100px]" style={{ color: 'var(--text-secondary)' }}>{lang === 'AR' ? 'الرقم الجامعي' : 'ID'}</th>
                    <th className={`px-6 py-4 text-[10px] font-black uppercase tracking-widest min-w-[180px] sticky ${lang === 'AR' ? 'right-0 border-l' : 'left-0 border-r'} border-gray-100 z-20 bg-gray-50`} style={{ color: 'var(--text-secondary)' }}>{t.fullName}</th>
                    {lectures.map(l => (
                      <th key={l} className={`px-2 py-4 text-[10px] font-black text-center min-w-[50px] ${selectedLecture === l ? 'text-primary bg-blue-50/50' : 'text-gray-400'}`}>م{l}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {enrolledStudents.map(student => {
                    const record = (attendance[selectedCourseId]?.[student.id]) || Array(effectiveLectureCount).fill(null);
                    const isRowSelected = selectedStudents.has(student.id);
                    return (
                      <tr key={student.id} className={`${isRowSelected ? 'bg-blue-50/20' : ''} hover:bg-gray-50/50 transition-colors`}>
                        <td className={`px-6 py-4 text-center ${isRowSelected ? 'bg-blue-50/20' : 'bg-white'}`}>
                          <input
                            type="checkbox"
                            checked={isRowSelected}
                            onChange={() => {
                              const next = new Set(selectedStudents);
                              if (next.has(student.id)) next.delete(student.id);
                              else next.add(student.id);
                              setSelectedStudents(next);
                            }}
                            className="w-4 h-4 rounded border-gray-300"
                          />
                        </td>
                        <td className={`px-6 py-4 text-xs font-mono font-bold ${isRowSelected ? 'bg-blue-50/20' : 'bg-white'}`} style={{ color: 'var(--text-secondary)' }}>{student.universityId}</td>
                        <td className={`px-6 py-4 font-bold text-sm whitespace-nowrap sticky ${lang === 'AR' ? 'right-0 border-l' : 'left-0 border-r'} border-gray-50 z-10 ${isRowSelected ? 'bg-blue-50/20' : 'bg-white'}`} style={{ color: 'var(--text-primary)' }}>{student.fullName}</td>
                        {lectures.map((_, i) => {
                          const participationRecord = (participation[selectedCourseId]?.[student.id]) || Array(effectiveLectureCount).fill(null);
                          return (
                            <td key={i} className={`px-2 py-4 text-center ${selectedLecture === (i + 1) ? 'bg-blue-50/10' : ''}`}>
                              <div className="flex items-center justify-center gap-1">
                                {/* Attendance Icon */}
                                <button
                                  onClick={() => handleToggle(student.id, i)}
                                  className={`p-1 rounded-lg transition-all ${record[i] === true ? 'text-success bg-emerald-50' : (record[i] === false ? 'text-red-500 bg-red-50' : 'text-gray-300 bg-gray-50')}`}
                                  title={record[i] === true ? 'Present' : (record[i] === false ? 'Absent' : 'Not Recorded')}
                                >
                                  {record[i] === true ? <CheckCircle size={16} /> : (record[i] === false ? <XCircle size={16} /> : <Minus size={16} />)}
                                </button>
                                {/* Participation Icon */}
                                <button
                                  onClick={() => handleParticipationToggle(student.id, i)}
                                  className={`p-1 rounded-lg transition-all ${participationRecord[i] === true ? 'text-amber-500 bg-amber-50' : 'text-gray-300 bg-gray-50'}`}
                                  title={participationRecord[i] === true ? 'Participated' : 'Not Participated'}
                                >
                                  {participationRecord[i] === true ? <Star size={14} className="fill-amber-500" /> : <Minus size={14} />}
                                </button>
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ) : viewMode === 'course' ? (
          <div className="bg-white rounded-[2.5rem] border border-dashed border-gray-200 py-32 text-center flex flex-col items-center gap-4">
            <BookOpen className="text-gray-100" size={80} />
            <p className="text-gray-300 font-black text-xs uppercase tracking-widest">{lang === 'AR' ? 'اختر مادة للبدء' : 'Select a subject to begin'}</p>
          </div>
        ) : targetStudentId ? (
          /* Student Mode Table */
          <div className="bg-white rounded-[2rem] shadow-sm border border-gray-100 overflow-hidden overflow-x-auto">
            <table className="w-full text-left" dir={lang === 'AR' ? 'rtl' : 'ltr'}>
              <thead>
                <tr className="bg-gray-50 border-b border-gray-100">
                  <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-secondary)' }}>{t.courseTitle}</th>
                  {lectures.map(l => (
                    <th key={l} className="px-2 py-4 text-[10px] font-black text-center text-gray-400 min-w-[50px]">م{l}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {studentCourses.map(course => {
                  const record = (attendance[course.id]?.[targetStudentId]) || Array(effectiveLectureCount).fill(null);
                  return (
                    <tr key={course.id} className="hover:bg-gray-50/50 transition-colors">
                      <td className="px-6 py-4 font-bold text-sm" style={{ color: 'var(--text-primary)' }}>
                        {translate(course, 'title')}
                      </td>
                      {lectures.map((_, i) => {
                        const participationRecord = (participation[course.id]?.[targetStudentId]) || Array(effectiveLectureCount).fill(null);
                        return (
                          <td key={i} className="px-2 py-4 text-center">
                            <div className="flex items-center justify-center gap-1">
                              {/* Attendance Icon */}
                              <button
                                onClick={() => handleToggle(targetStudentId, i, course.id)}
                                className={`p-1 rounded-lg transition-all ${record[i] === true ? 'text-success bg-emerald-50' : (record[i] === false ? 'text-red-500 bg-red-50' : 'text-gray-300 bg-gray-50')}`}
                                title={record[i] === true ? 'Present' : (record[i] === false ? 'Absent' : 'Not Recorded')}
                              >
                                {record[i] === true ? <CheckCircle size={16} /> : (record[i] === false ? <XCircle size={16} /> : <Minus size={16} />)}
                              </button>
                              {/* Participation Icon */}
                              <button
                                onClick={() => handleParticipationToggle(targetStudentId, i, course.id)}
                                className={`p-1 rounded-lg transition-all ${participationRecord[i] === true ? 'text-amber-500 bg-amber-50' : 'text-gray-300 bg-gray-50'}`}
                                title={participationRecord[i] === true ? 'Participated' : 'Not Participated'}
                              >
                                {participationRecord[i] === true ? <Star size={14} className="fill-amber-500" /> : <Minus size={14} />}
                              </button>
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {studentCourses.length === 0 && (
              <div className="text-center py-20 text-gray-300 text-xs font-black uppercase tracking-widest">
                {lang === 'AR' ? 'هذا الطالب غير مسجل في أي مواد' : 'Student has no enrolled courses'}
              </div>
            )}
          </div>
        ) : (
          <div className="bg-white rounded-[2.5rem] border border-dashed border-gray-200 py-32 text-center flex flex-col items-center gap-4">
            <UserIcon className="text-gray-100" size={80} />
            <p className="text-gray-300 font-black text-xs uppercase tracking-widest">{lang === 'AR' ? 'اختر طالباً للبدء' : 'Select a student to begin'}</p>
          </div>
        )
      }

      {
        confirmModal && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm">
            <div className="bg-white rounded-3xl p-8 max-w-sm w-full shadow-2xl space-y-6 text-center">
              <div className="w-16 h-16 bg-amber-50 text-amber-500 rounded-2xl mx-auto flex items-center justify-center">
                <AlertTriangle size={32} />
              </div>
              <div>
                <h3 className="text-lg font-black" style={{ color: 'var(--text-primary)' }}>{lang === 'AR' ? 'تأكيد العملية' : 'Confirm Action'}</h3>
                <p className="text-sm mt-2 font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {confirmModal.category === 'participation'
                    ? (lang === 'AR'
                      ? `أنت على وشك رصد (${confirmModal.type === 'participated' ? 'مشاركة' : 'إلغاء مشاركة'}) لـ (${confirmModal.scope === 'all' ? 'جميع الطلاب' : selectedStudents.size + ' طلاب مختارين'}) في (${selectedLecture === 'all' ? 'جميع المحاضرات' : 'المحاضرة م' + selectedLecture}). هل تريد الاستمرار؟`
                      : `Set ${confirmModal.type} for ${confirmModal.scope === 'all' ? 'ALL students' : selectedStudents.size + ' selected students'} in ${selectedLecture === 'all' ? 'ALL lectures' : 'Lecture #' + selectedLecture}?`)
                    : (lang === 'AR'
                      ? `أنت على وشك رصد (${confirmModal.type === 'present' ? 'حضور' : 'غياب'}) لـ (${confirmModal.scope === 'all' ? 'جميع الطلاب' : selectedStudents.size + ' طلاب مختارين'}) في (${selectedLecture === 'all' ? 'جميع المحاضرات' : 'المحاضرة م' + selectedLecture}). هل تريد الاستمرار؟`
                      : `Set ${confirmModal.type} for ${confirmModal.scope === 'all' ? 'ALL students' : selectedStudents.size + ' selected students'} in ${selectedLecture === 'all' ? 'ALL lectures' : 'Lecture #' + selectedLecture}?`)
                  }
                </p>
              </div>
              <div className="flex gap-3">
                <button onClick={() => setConfirmModal(null)} className="flex-1 py-3 bg-gray-50 text-gray-400 font-black rounded-xl uppercase text-[10px] tracking-widest">{t.cancel}</button>
                <button
                  onClick={() => {
                    if (confirmModal.category === 'participation') {
                      applyParticipationBulk(confirmModal.type as 'participated' | 'not_participated', confirmModal.scope);
                    } else {
                      applyBulk(confirmModal.type as 'present' | 'absent', confirmModal.scope);
                    }
                  }}
                  className={`flex-1 py-3 text-white font-black rounded-xl uppercase text-[10px] tracking-widest shadow-lg ${confirmModal.type === 'present' || confirmModal.type === 'participated' ? 'bg-blue-600' : 'bg-red-600'
                    }`}
                >
                  {lang === 'AR' ? 'تأكيد' : 'Confirm'}
                </button>
              </div>
            </div>
          </div>
        )
      }
    </div >
  );
};

export default AdminAttendance;
