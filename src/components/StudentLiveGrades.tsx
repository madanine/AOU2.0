import React, { useEffect, useState } from 'react';
import { TrendingUp, Award, RefreshCw, Loader2 } from 'lucide-react';
import { supabaseService } from '@/lib/supabaseService';
import { Course, ComputedGrade } from '@/types';

/**
 * ✅ AOU 2.0: لوحة درجات الطالب المباشرة (Live Grades)
 *
 * تعرض للطالب درجاته المحسوبة لمواد الفصل الحالي قبل تجميدها رسمياً.
 * تستخدم RPC compute_student_final_grade من السيرفر.
 */

interface StudentLiveGradesProps {
  studentId: string;
  courses: Course[];  // مواد الطالب في الفصل الحالي
  lang: 'AR' | 'EN';
  translateCourse: (c: any, field: string) => string;
}

const StudentLiveGrades: React.FC<StudentLiveGradesProps> = ({ studentId, courses, lang, translateCourse }) => {
  const [grades, setGrades] = useState<Record<string, ComputedGrade>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadGrades = async () => {
    setLoading(true);
    setError(null);
    try {
      const results: Record<string, ComputedGrade> = {};
      // نجلب الدرجات لكل مادة بشكل متوازٍ
      await Promise.all(
        courses.map(async (c) => {
          try {
            const g = await supabaseService.computeStudentFinalGrade(studentId, c.id);
            if (g) results[c.id] = g as any;
          } catch (e) {
            console.warn(`Failed to compute grade for course ${c.id}:`, e);
          }
        })
      );
      setGrades(results);
    } catch (e: any) {
      setError(e?.message || (lang === 'AR' ? 'فشل تحميل الدرجات' : 'Failed to load grades'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (studentId && courses.length > 0) loadGrades();
  }, [studentId, courses.length]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-10">
        <div className="flex flex-col items-center gap-3">
          <Loader2 size={28} className="text-primary animate-spin" />
          <span className="text-[10px] font-black uppercase tracking-widest text-text-secondary">
            {lang === 'AR' ? 'جاري حساب الدرجات...' : 'Computing grades...'}
          </span>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="text-center py-8 text-red-500 text-xs font-bold">
        {error}
      </div>
    );
  }

  if (courses.length === 0) {
    return (
      <div className="text-center py-10 text-text-secondary text-xs font-black uppercase tracking-widest">
        {lang === 'AR' ? 'لا توجد مواد مسجلة في الفصل الحالي' : 'No courses enrolled this semester'}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Award size={18} className="text-amber-500" />
          <h3 className="text-sm font-black text-text-primary">
            {lang === 'AR' ? 'درجاتي المحسوبة' : 'My Live Grades'}
          </h3>
        </div>
        <button
          onClick={loadGrades}
          className="px-3 py-1.5 bg-surface hover:bg-card border border-border rounded-lg text-[10px] font-black uppercase tracking-widest text-text-secondary hover:text-primary transition-all flex items-center gap-2"
        >
          <RefreshCw size={11} />
          {lang === 'AR' ? 'تحديث' : 'Refresh'}
        </button>
      </div>

      <p className="text-[10px] text-text-secondary italic">
        <TrendingUp size={11} className="inline mr-1" />
        {lang === 'AR'
          ? 'هذه درجاتك التقديرية بناءً على حضورك، مشاركتك، تكاليفك. الدرجة النهائية الرسمية تُعتمد بعد انتهاء الفصل.'
          : 'These are your projected grades based on attendance, participation, and assignments. Official final grades are released after semester end.'}
      </p>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {courses.map(course => {
          const g = grades[course.id];
          if (!g) {
            return (
              <div key={course.id} className="bg-card border border-border rounded-2xl p-4">
                <h4 className="font-bold text-text-primary text-sm">{translateCourse(course, 'title')}</h4>
                <p className="text-xs text-text-secondary mt-3 italic">
                  {lang === 'AR' ? 'لا توجد بيانات بعد' : 'No data yet'}
                </p>
              </div>
            );
          }

          const pct = g.total.max > 0 ? Math.round((g.total.earned / g.total.max) * 100) : 0;
          const colorClass = pct >= 80 ? 'text-success bg-success/10 border-success/20'
            : pct >= 60 ? 'text-amber-500 bg-amber-500/10 border-amber-500/20'
            : 'text-red-500 bg-red-500/10 border-red-500/20';

          return (
            <div key={course.id} className="bg-card border border-border rounded-2xl p-4 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <h4 className="font-bold text-text-primary text-sm truncate">{translateCourse(course, 'title')}</h4>
                </div>
                <div className={`px-3 py-1.5 rounded-xl border font-black text-xs whitespace-nowrap ${colorClass}`}>
                  {g.total.earned} / {g.total.max}
                </div>
              </div>

              <div className="grid grid-cols-4 gap-2 pt-2 border-t border-border">
                <div className="text-center">
                  <div className="text-[9px] font-bold text-text-secondary">{lang === 'AR' ? 'الحضور' : 'Attend.'}</div>
                  <div className="text-xs font-black text-text-primary mt-0.5">
                    {g.attendance.earned}/{g.attendance.max}
                  </div>
                  {g.attendance.absences > 0 && (
                    <div className="text-[9px] text-red-500 mt-0.5">
                      {g.attendance.absences} {lang === 'AR' ? 'غياب' : 'abs'}
                    </div>
                  )}
                </div>
                <div className="text-center">
                  <div className="text-[9px] font-bold text-text-secondary">{lang === 'AR' ? 'مشاركة' : 'Part.'}</div>
                  <div className="text-xs font-black text-text-primary mt-0.5">
                    {g.participation.earned}/{g.participation.max}
                  </div>
                </div>
                <div className="text-center">
                  <div className="text-[9px] font-bold text-text-secondary">{lang === 'AR' ? 'تكاليف' : 'Assign.'}</div>
                  <div className="text-xs font-black text-text-primary mt-0.5">
                    {g.assignments.earned}/{g.assignments.max}
                  </div>
                </div>
                <div className="text-center">
                  <div className="text-[9px] font-bold text-text-secondary">{lang === 'AR' ? 'نهائي' : 'Final'}</div>
                  <div className="text-xs font-black text-text-primary mt-0.5">
                    {g.final.earned}/{g.final.max}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default StudentLiveGrades;
