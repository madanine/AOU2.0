
import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '@/App';
import { storage } from '@/lib/storage';
import { supabaseService } from '@/lib/supabaseService';
import { Course, Enrollment, CourseSeatInfo, WaitlistEntry, DEFAULT_MAX_COURSES } from '@/types';
import { Search, Plus, X, BookOpen, Send, Edit3, Trash2, Clock, User as DocIcon, Info, AlertCircle, AlertTriangle, Hourglass, Users } from 'lucide-react';

const Registration: React.FC = () => {
  const { user, t, settings, translate, lang } = useApp();
  // ✅ Lazy initializers — تُنفذ مرة واحدة فقط عند mount، ليس في كل render
  const [courses, setCourses] = useState<Course[]>(() => storage.getCourses());
  const [confirmedEnrollments, setConfirmedEnrollments] = useState<Enrollment[]>(() => storage.getEnrollments());
  const [pendingSelection, setPendingSelection] = useState<Set<string>>(new Set());
  const [searchTerm, setSearchTerm] = useState('');
  const [message, setMessage] = useState<{ text: string, type: 'success' | 'error' } | null>(null);
  // ✅ Lazy initializer — يحسب hasConfirmedForSemester مرة واحدة فقط
  const [isEditing, setIsEditing] = useState(() => {
    const hasConfirmedForSemester = storage.getEnrollments().some(
      e => e.studentId === user?.id && (!settings.activeSemesterId || e.semesterId === settings.activeSemesterId)
    );
    return !hasConfirmedForSemester;
  });
  const [activeSlide, setActiveSlide] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // ✅ سعة المقاعد + قائمة الانتظار
  const [seatInfo, setSeatInfo] = useState<Record<string, CourseSeatInfo>>({});
  const [myWaitlist, setMyWaitlist] = useState<WaitlistEntry[]>([]);

  const refreshSeats = () => {
    if (!settings.activeSemesterId) return;
    supabaseService.getCourseSeatInfo(settings.activeSemesterId).then(list => {
      const m: Record<string, CourseSeatInfo> = {};
      list.forEach(s => { m[s.courseId] = s; });
      setSeatInfo(m);
    }).catch(() => {});
    supabaseService.getMyWaitlist().then(setMyWaitlist).catch(() => {});
  };
  useEffect(() => { refreshSeats(); /* eslint-disable-next-line */ }, [settings.activeSemesterId]);

  const isAR = lang === 'AR';
  const isClosed = settings.registrationStatus === 'closed';
  const activeSemId = settings.activeSemesterId;

  // ✅ حد المواد لكل فصل (الافتراضي عند عدم التحديد)
  const maxCourses = storage.getSemesters().find(s => s.id === activeSemId)?.maxCourses ?? DEFAULT_MAX_COURSES;
  // ✅ تخصص الطالب (مفتاح من majorList) — مطلوب لعرض المواد
  const studentMajor = user?.major || '';
  const hasMajor = !!studentMajor;
  // مادة تظهر للطالب إذا:
  //   • كانت مشتركة (متاحة للجميع — تظهر حتى لو لم يُحدَّد التخصص)، أو
  //   • كانت ضمن تخصص الطالب (يتطلب تحديد التخصص)
  // هكذا لا يُحجب الطالب القديم بلا تخصص عن المواد المشتركة.
  const visibleToMajor = (c: Course) => c.isShared || (hasMajor && (c.availableMajors || []).includes(studentMajor));

  useEffect(() => {
    // Subscribe to Realtime Updates
    const unsub = storage.subscribe(() => {
      setCourses(storage.getCourses());
      setConfirmedEnrollments(storage.getEnrollments());
    });
    return unsub;
  }, []);

  // BUG 1 FIX: Pre-populate pendingSelection on mount from current-semester enrollments.
  // Without this, isEditing=true + empty pendingSelection → "Selected Courses" panel is always blank.
  useEffect(() => {
    if (isEditing && pendingSelection.size === 0) {
      const currentIds = storage.getEnrollments()
        .filter(e => e.studentId === user?.id && (!activeSemId || e.semesterId === activeSemId))
        .map(e => e.courseId);
      if (currentIds.length > 0) {
        setPendingSelection(new Set(currentIds));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Run once on mount only

  useEffect(() => {
    // Reset pending on semester change
    setPendingSelection(new Set());
  }, [activeSemId]);

  useEffect(() => {
    // If no confirmed enrollments for this semester, enable editing by default
    const hasConfirmed = confirmedEnrollments.some(e =>
      e.studentId === user?.id &&
      (!activeSemId || e.semesterId === activeSemId)
    );
    if (!hasConfirmed) {
      setIsEditing(true);
    }
  }, [activeSemId, confirmedEnrollments.length, user?.id]);

  // Filter courses: Must match active semester AND NOT be already enrolled
  // If editing, we DON'T filter out the current semester courses, so they show up in the list (as selected)
  const enrolledCourseIds = confirmedEnrollments
    .filter(e => {
      const matchesUser = e.studentId === user?.id;
      const isCurrentSemester = (!activeSemId || e.semesterId === activeSemId);

      // If editing, ignore current semester enrollments so they are available in the list
      if (isEditing && isCurrentSemester) return false;

      return matchesUser && isCurrentSemester;
    })
    .map(e => e.courseId);

  const semesterCourses = courses.filter(c =>
    (!activeSemId || c.semesterId === activeSemId) &&
    !enrolledCourseIds.includes(c.id) && // HIDE ENROLLED COURSES
    visibleToMajor(c) // ✅ أظهر فقط المواد المتاحة لتخصص الطالب (أو المشتركة)
  );

  const filteredCourses = semesterCourses.filter(c =>
    translate(c, 'title').toLowerCase().includes(searchTerm.toLowerCase())
  );

  const startEditing = () => {
    // 1. Find all currently registered courses for this semester
    const currentSemesterEnrollments = confirmedEnrollments.filter(e =>
      e.studentId === user?.id &&
      (!activeSemId || e.semesterId === activeSemId)
    );

    // 2. Add them to pending selection so they appear checked
    const currentIds = new Set(currentSemesterEnrollments.map(e => e.courseId));
    setPendingSelection(currentIds);

    // 3. Enable edit mode
    setIsEditing(true);
  };

  const togglePending = (courseId: string) => {
    if (isClosed && !isEditing) return;

    setPendingSelection(prev => {
      const next = new Set(prev);
      if (next.has(courseId)) {
        next.delete(courseId);
      } else {
        // RULE 1: حد المواد المحدد للفصل
        if (next.size >= maxCourses) {
          setMessage({
            text: lang === 'AR' ? `الحد الأقصى هو ${maxCourses} مواد لكل فصل` : `Maximum ${maxCourses} courses per semester`,
            type: 'error'
          });
          setTimeout(() => setMessage(null), 3000);
          return prev;
        }

        // RULE 2: No-repeat-ever rule — block if same course NAME exists in ANY other semester.
        // BUG 2 FIX: Only apply this check when activeSemId is a valid non-empty string.
        // If activeSemId is undefined/null, "e.semesterId !== activeSemId" is true for ALL records
        // (since every valid UUID !== undefined), causing false blocks for every course.
        if (activeSemId) {
          const targetCourse = courses.find(c => c.id === courseId);
          const normTitle = (s?: string) => (s || '').trim().toLowerCase();
          const alreadyTakenPrev = confirmedEnrollments.some(e =>
            e.studentId === user?.id &&
            e.semesterId !== activeSemId &&
            normTitle(courses.find(c => c.id === e.courseId)?.title) === normTitle(targetCourse?.title)
          );

          if (alreadyTakenPrev) {
            setMessage({
              text: lang === 'AR' ? 'لا يمكن تسجيل هذه المادة لأنها مسجلة في فصل سابق' : 'Course taken in previous semester',
              type: 'error'
            });
            setTimeout(() => setMessage(null), 3000);
            return prev;
          }
        }

        next.add(courseId);
      }
      return next;
    });
  };

  const handleConfirm = async () => {
    if (isClosed || isSubmitting) return;

    // ✅ المواد المسجّلة حاليًا لهذا الطالب في هذا الفصل
    const currentIds = new Set(
      confirmedEnrollments
        .filter(e => e.studentId === user?.id && (!activeSemId || e.semesterId === activeSemId))
        .map(e => e.courseId)
    );

    // ✅ فحص السعة المسبق: امنع تأكيد مادة مكتملة أُضيفت حديثًا (قبل أي حذف/إضافة)
    const newlyAddedFull = Array.from(pendingSelection as Set<string>)
      .filter(id => !currentIds.has(id))
      .map(id => courses.find(c => c.id === id))
      .filter((c): c is Course => !!c && isFull(c));
    if (newlyAddedFull.length > 0) {
      refreshSeats();
      setMessage({
        text: lang === 'AR'
          ? `المادة مكتملة العدد: ${translate(newlyAddedFull[0], 'title')}`
          : `Course is full: ${translate(newlyAddedFull[0], 'title')}`,
        type: 'error'
      });
      setTimeout(() => setMessage(null), 4000);
      return;
    }

    setIsSubmitting(true);
    try {
      // ✅ نمط diff: لا نحذف ثم نعيد الإدراج (يخاطر بفقدان القديم عند فشل إدراج).
      //    بدلاً من ذلك: أدرج المضاف فقط أولاً، ثم احذف المحذوف فقط.
      const currentSemesterEnrollments = confirmedEnrollments.filter(e =>
        e.studentId === user?.id && (!activeSemId || e.semesterId === activeSemId)
      );
      const keptEnrollments = currentSemesterEnrollments.filter(e => pendingSelection.has(e.courseId));
      const removedEnrollments = currentSemesterEnrollments.filter(e => !pendingSelection.has(e.courseId));
      const addedCourseIds = Array.from(pendingSelection as Set<string>).filter(id => !currentIds.has(id));

      const newEnrollments: Enrollment[] = addedCourseIds.map(courseId => ({
        id: crypto.randomUUID(),
        studentId: user?.id || '',
        courseId,
        enrolledAt: new Date().toISOString(),
        semesterId: activeSemId || ''
      }));

      // 1) أدرج الجديد أولاً — trigger السعة في DB يرفع خطأً إن امتلأت المادة (لا حذف بعد)
      await Promise.all(newEnrollments.map(e => supabaseService.upsertEnrollment(e)));

      // 2) احذف المحذوف فقط بعد نجاح الإدراج
      await Promise.all(removedEnrollments.map(e => supabaseService.deleteEnrollment(e.id)));

      const otherEnrollments = confirmedEnrollments.filter(e =>
        !(e.studentId === user?.id && (!activeSemId || e.semesterId === activeSemId))
      );
      const final = [...otherEnrollments, ...keptEnrollments, ...newEnrollments];

      // ✅ لا نحدّث localStorage إلا بعد نجاح كل عمليات DB (اتساق)
      setConfirmedEnrollments(final);
      localStorage.setItem('aou_enrollments', JSON.stringify(final));
      setPendingSelection(new Set());
      setIsEditing(false);
      refreshSeats();

      setMessage({ text: t.changesApplied, type: 'success' });
      setTimeout(() => setMessage(null), 3000);
    } catch (error: any) {
      console.error('Registration Error:', error);
      // ✅ خطأ السعة من trigger الخادم (23514) أو رسالة الامتلاء
      const isFullErr = error?.code === '23514' || /مكتمل|capacity|full/i.test(error?.message || '');
      refreshSeats();
      setMessage({
        text: isFullErr
          ? (lang === 'AR' ? 'إحدى المواد مكتملة العدد. حدّث الصفحة وأعد المحاولة' : 'A course is full. Refresh and try again')
          : (lang === 'AR' ? 'فشل حفظ التسجيل. تحقق من الاتصال' : 'Failed to save registration. Check connection'),
        type: 'error'
      });
      setTimeout(() => setMessage(null), 5000);
    } finally {
      setIsSubmitting(false);
    }
  };

  const currentSelectionCourses = courses
    .filter(c => pendingSelection.has(c.id))
    .sort((a, b) => {
      const getDayOrder = (day: string) => {
        const d = (day || '').toLowerCase();
        if (d.includes('saturday')) return 1;
        if (d.includes('sunday')) return 2;
        if (d.includes('monday')) return 3;
        if (d.includes('tuesday')) return 4;
        if (d.includes('wednesday')) return 5;
        if (d.includes('thursday')) return 6;
        if (d.includes('friday')) return 7;
        return 99;
      };
      return getDayOrder(a.day) - getDayOrder(b.day);
    });

  // ✅ سعة المقاعد
  const isFull = (c: Course) => {
    const s = seatInfo[c.id];
    return !!(s && s.capacity != null && s.enrolled >= s.capacity);
  };
  const seatLabel = (c: Course) => {
    const s = seatInfo[c.id];
    if (!s || s.capacity == null) return null;
    const remaining = Math.max(0, s.capacity - s.enrolled);
    return isAR
      ? `${remaining} مقعد متاح من ${s.capacity}`
      : `${remaining} of ${s.capacity} seats left`;
  };
  const waitingEntry = (courseId: string) => myWaitlist.find(w => w.courseId === courseId && w.status === 'waiting');

  const handleJoinWaitlist = async (courseId: string) => {
    if (!user?.id || !activeSemId) return;
    try {
      await supabaseService.joinWaitlist(user.id, courseId, activeSemId);
      setMessage({ text: isAR ? 'تمت إضافتك لقائمة الانتظار' : 'Added to waitlist', type: 'success' });
      refreshSeats();
    } catch (e: any) {
      setMessage({
        text: e?.message === 'ALREADY_WAITING'
          ? (isAR ? 'أنت في قائمة الانتظار بالفعل' : 'Already on the waitlist')
          : (isAR ? 'فشل الانضمام لقائمة الانتظار' : 'Failed to join waitlist'),
        type: 'error',
      });
    }
    setTimeout(() => setMessage(null), 3000);
  };
  const handleLeaveWaitlist = async (entryId: string) => {
    try { await supabaseService.leaveWaitlist(entryId); refreshSeats(); } catch (e) { console.error(e); }
  };

  // ✅ تحذير تعارض الجدول (لا يمنع التسجيل)
  const conflictPairs: string[] = [];
  for (let i = 0; i < currentSelectionCourses.length; i++) {
    for (let j = i + 1; j < currentSelectionCourses.length; j++) {
      const a = currentSelectionCourses[i], b = currentSelectionCourses[j];
      if (a.day && a.time && a.day === b.day && a.time === b.time) {
        conflictPairs.push(`${translate(a, 'title')} ↔ ${translate(b, 'title')}`);
      }
    }
  }

  return (
    <div className="max-w-6xl mx-auto space-y-8 animate-in fade-in duration-500 pb-20">
      {message && (
        <div className={`fixed top-24 left-1/2 -translate-x-1/2 z-[200] p-4 rounded-2xl border font-black uppercase tracking-widest text-xs flex items-center justify-center gap-3 shadow-2xl animate-in slide-in-from-top-4 ${message.type === 'success' ? 'bg-green-50 text-green-600 border-green-100' : 'bg-red-500/10 text-red-500 border-red-500/20'}`}>
          {message.type === 'success' ? <Send size={18} /> : <AlertCircle size={18} />}
          {message.text}
        </div>
      )}

      {settings.branding.announcements.length > 0 && (
        <div className="relative w-full h-48 md:h-64 rounded-[2.5rem] overflow-hidden shadow-xl group">
          <div className="w-full h-full flex transition-transform duration-700 ease-in-out" style={{ transform: `translateX(${isAR ? '' : '-'}${activeSlide * 100}%)` }}>
            {settings.branding.announcements.map((img, i) => (
              <div key={i} className="min-w-full h-full bg-surface flex items-center justify-center">
                <img src={img} alt="Announcement" className="w-full h-full object-cover" loading="lazy" decoding="async" />
              </div>
            ))}
          </div>
          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 flex gap-2">
            {settings.branding.announcements.map((_, i) => (
              <button
                key={i}
                onClick={() => setActiveSlide(i)}
                className={`w-2 h-2 rounded-full transition-all ${activeSlide === i ? 'bg-card w-6' : 'bg-card/50'}`}
              />
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black tracking-tight" style={{ color: 'var(--text-primary)' }}>{t.registration}</h1>
          <p className="font-medium mt-1" style={{ color: 'var(--text-secondary)' }}>{t.welcome}, {user?.fullName}</p>
          <Link to="/student/requests" className="inline-block mt-2 text-[11px] font-black text-[var(--primary)] hover:underline">
            {lang === 'AR' ? 'تواجه مشكلة في التسجيل؟ قدّم طلبًا' : 'Registration issue? Submit a request'}
          </Link>
        </div>
        {!isClosed && (
          <div className="relative w-full md:w-80">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary" size={18} />
            <input
              type="text"
              placeholder={t.search}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-10 pr-4 py-3 bg-card border border-border rounded-2xl focus:ring-2 focus:ring-[var(--primary)] outline-none transition-all shadow-sm font-medium"
            />
          </div>
        )}
      </div>

      {isClosed && (
        <div className="p-6 bg-red-500/10 border border-red-500/20 rounded-[2rem] flex items-center gap-4 text-red-500">
          <Info size={24} />
          <p className="font-black text-sm uppercase tracking-wider">{t.registrationClosedMsg}</p>
        </div>
      )}

      {!hasMajor && (
        <div className="p-6 bg-amber-500/10 border border-amber-500/20 rounded-[2rem] flex items-center gap-4 text-amber-600">
          <AlertCircle size={24} className="shrink-0" />
          <p className="font-bold text-sm">
            {lang === 'AR'
              ? 'تظهر المواد المشتركة فقط. مواد تخصصك لن تظهر حتى تحدّد تخصصك من صفحة الملف الشخصي أو بالتواصل مع الإدارة.'
              : 'Only shared courses are shown. Your major-specific courses will appear once your major is set in your Profile or by the administration.'}
          </p>
        </div>
      )}

      {conflictPairs.length > 0 && (
        <div className="p-4 bg-amber-500/10 border border-amber-500/20 rounded-2xl flex items-start gap-3 text-amber-600">
          <AlertTriangle size={20} className="shrink-0 mt-0.5" />
          <div>
            <p className="font-black text-sm">{isAR ? 'يوجد تعارض في وقت المحاضرات' : 'Schedule conflict detected'}</p>
            <p className="text-xs font-medium mt-0.5">{isAR ? 'يمكنك المتابعة، لكن قد تواجه مشكلة في الحضور:' : 'You can continue, but attendance may be affected:'}</p>
            <ul className="text-[11px] font-bold mt-1 list-disc pr-4">
              {conflictPairs.map((p, i) => <li key={i}>{p}</li>)}
            </ul>
          </div>
        </div>
      )}

      <div className="flex flex-col gap-10">
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredCourses.map(course => {
            const isSelected = pendingSelection.has(course.id);
            const canRegister = course.isRegistrationEnabled && !isClosed;
            const full = isFull(course);
            const we = waitingEntry(course.id);
            const seats = seatLabel(course);

            return (
              <div
                key={course.id}
                className={`bg-card rounded-2xl p-4 border transition-all hover:shadow-xl ${isSelected ? 'border-[var(--primary)] ring-2 ring-[var(--primary)]/10' : 'border-border shadow-sm'}`}
              >
                <div className="flex flex-col h-full">
                  <div className="flex justify-end items-start mb-3">
                    {!course.isRegistrationEnabled && (
                      <span className="text-[8px] font-black text-red-500 bg-red-500/10 px-2 py-1 rounded-lg uppercase">{t.registrationClosed}</span>
                    )}
                  </div>

                  <h3 className="text-sm font-black mb-2 leading-snug line-clamp-2" style={{ color: 'var(--text-primary)' }}>{translate(course, 'title')}</h3>
                  <div className="flex flex-col gap-2 mb-3">
                    <div className="flex items-center gap-1 text-[8px] font-black uppercase tracking-widest" style={{ color: 'var(--text-secondary)' }}>
                      <DocIcon size={12} className="text-[var(--primary)]" />
                      <span className="truncate">{translate(course, 'doctor')}</span>
                    </div>
                    <div className="flex items-center gap-1 text-[8px] font-black uppercase tracking-widest" style={{ color: 'var(--text-secondary)' }}>
                      <Clock size={12} className="text-[var(--primary)]" />
                      <span className="truncate">{t.days[course.day as keyof typeof t.days]}, {course.time}</span>
                    </div>
                    {seats && (
                      <div className={`flex items-center gap-1 text-[8px] font-black uppercase tracking-widest ${full ? 'text-red-500' : 'text-success'}`}>
                        <Users size={12} />
                        <span className="truncate">{full ? (isAR ? 'مكتمل العدد' : 'Full') : seats}</span>
                      </div>
                    )}
                  </div>

                  {/* زر التسجيل / قائمة الانتظار */}
                  {we ? (
                    <button
                      onClick={() => handleLeaveWaitlist(we.id)}
                      className="w-full py-2.5 px-3 rounded-xl font-black text-[10px] uppercase tracking-widest transition-all flex items-center justify-center gap-1.5 mt-auto bg-amber-500/10 text-amber-600 hover:bg-amber-500/20"
                    >
                      <Hourglass size={14} /> {isAR ? 'في قائمة الانتظار — إلغاء' : 'On Waitlist — Leave'}
                    </button>
                  ) : (full && !isSelected) ? (
                    <button
                      disabled={!canRegister}
                      onClick={() => handleJoinWaitlist(course.id)}
                      className="w-full py-2.5 px-3 rounded-xl font-black text-[10px] uppercase tracking-widest transition-all flex items-center justify-center gap-1.5 mt-auto bg-amber-500 text-white hover:brightness-110 disabled:opacity-30 disabled:grayscale disabled:cursor-not-allowed"
                    >
                      <Hourglass size={14} /> {isAR ? 'قائمة الانتظار' : 'Join Waitlist'}
                    </button>
                  ) : (
                    <button
                      disabled={!canRegister || !isEditing}
                      onClick={() => togglePending(course.id)}
                      className={`w-full py-2.5 px-3 rounded-xl font-black text-[10px] uppercase tracking-widest transition-all flex items-center justify-center gap-1.5 mt-auto ${isSelected
                        ? 'bg-red-500/10 text-red-500 hover:bg-red-500/20'
                        : 'bg-[var(--primary)] text-white hover:brightness-110 shadow-lg shadow-blue-900/10'
                        } disabled:opacity-30 disabled:grayscale disabled:cursor-not-allowed`}
                    >
                      {isSelected ? (
                        <><Trash2 size={14} /> {t.unregister}</>
                      ) : (
                        <><Plus size={14} /> {t.register}</>
                      )}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div className="bg-card rounded-[2.5rem] border border-border shadow-2xl p-8 max-w-4xl mx-auto w-full">
          <div className="flex items-center justify-between mb-6">
            <h2 className="text-xl font-black tracking-tight" style={{ color: 'var(--text-primary)' }}>{t.selectedCourses}</h2>
            <div className="flex items-center gap-2">
              <span className={`px-3 py-1 rounded-full text-[10px] font-black ${pendingSelection.size > maxCourses ? 'bg-red-500/20 text-red-500' : 'bg-primary/20 text-[var(--primary)]'}`}>
                {pendingSelection.size} / {maxCourses}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-h-[40vh] overflow-y-auto mb-8 pr-2 custom-scrollbar">
            {currentSelectionCourses.map(course => (
              <div key={course.id} className="flex items-center gap-3 p-3 bg-surface rounded-2xl border border-border">
                <div className="w-8 h-8 rounded-lg bg-card flex items-center justify-center text-[var(--primary)] border border-border">
                  <BookOpen size={14} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-black truncate" style={{ color: 'var(--text-primary)' }}>{translate(course, 'title')}</p>
                </div>
                {!isClosed && isEditing && (
                  <button onClick={() => togglePending(course.id)} className="text-red-500 hover:text-red-500 p-1">
                    <X size={16} />
                  </button>
                )}
              </div>
            ))}
            {pendingSelection.size === 0 && (
              <p className="col-span-full text-center py-10 text-xs font-bold uppercase tracking-widest italic" style={{ color: 'var(--text-secondary)' }}>{t.noData}</p>
            )}
          </div>

          <div className="pt-6 border-t border-border flex flex-col md:flex-row gap-4 items-center justify-center">
            {!isEditing && !isClosed ? (
              <button
                onClick={startEditing}
                className="w-full md:w-auto px-10 py-4 bg-card border-2 border-[var(--primary)] text-[var(--primary)] font-black rounded-2xl text-xs uppercase tracking-widest hover:bg-primary/10 transition-all flex items-center justify-center gap-2"
              >
                <Edit3 size={18} />
                {t.editRegistration}
              </button>
            ) : (
              <button
                disabled={isClosed || pendingSelection.size === 0 || pendingSelection.size > maxCourses || isSubmitting}
                onClick={handleConfirm}
                className="w-full md:w-auto px-10 py-4 bg-[var(--primary)] text-white font-black rounded-2xl shadow-xl shadow-blue-900/10 hover:brightness-110 active:scale-[0.98] transition-all flex items-center justify-center gap-2 disabled:opacity-50 disabled:grayscale"
              >
                {isSubmitting ? (
                  <>
                    <Clock size={18} className="animate-spin" />
                    {lang === 'AR' ? 'جاري التسجيل...' : 'Registering...'}
                  </>
                ) : (
                  <>
                    <Send size={18} />
                    {t.confirmRegistration}
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Registration;
