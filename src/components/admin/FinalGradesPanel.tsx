import React, { useEffect, useState } from 'react';
import { Award, Save, RefreshCw, AlertCircle, CheckCircle, TrendingUp } from 'lucide-react';
import { supabaseService } from '@/lib/supabaseService';
import { ComputedGrade, User } from '@/types';
import { compareArabicNames } from '@/lib/sortUtils';

/**
 * ✅ AOU 2.0: لوحة الدرجات النهائية للمادة
 *
 * يعرض لكل طالب في المادة:
 *   - تفاصيل الدرجة المحسوبة (حضور، مشاركة، تكاليف)
 *   - حقل لإدخال درجة الاختبار النهائي
 *   - المجموع الكلي محسوب ديناميكياً
 *
 * يستخدم RPC compute_all_grades_for_course لجلب كل الدرجات المحسوبة.
 */

interface FinalGradesPanelProps {
  courseId: string;
  semesterId?: string;
  students: User[];
  lang: 'AR' | 'EN';
  onClose?: () => void;
}

const FinalGradesPanel: React.FC<FinalGradesPanelProps> = ({
  courseId,
  semesterId,
  students,
  lang,
  onClose,
}) => {
  const [computed, setComputed] = useState<Record<string, ComputedGrade>>({});
  const [finalGrades, setFinalGrades] = useState<Record<string, string>>({});  // student_id → text input
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  const loadData = async () => {
    setLoading(true);
    try {
      // 1. جلب الدرجات المحسوبة
      const all = await supabaseService.computeAllGradesForCourse(courseId);
      setComputed(all as any);

      // 2. جلب الدرجات النهائية المُدخلة سابقاً
      const finals = await supabaseService.getCourseFinalGrades(courseId);
      const map: Record<string, string> = {};
      finals.forEach(f => {
        map[f.studentId] = f.finalGrade.toString();
      });
      setFinalGrades(map);
    } catch (e: any) {
      console.error('Failed to load grades:', e);
      setToast({ text: lang === 'AR' ? 'فشل تحميل الدرجات' : 'Failed to load grades', type: 'error' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [courseId]);

  const sortedStudents = [...students].sort((a, b) => compareArabicNames(a.fullName, b.fullName));

  const handleSaveFinal = async (studentId: string) => {
    const value = finalGrades[studentId];
    const num = parseFloat(value);
    if (isNaN(num) || num < 0) {
      setToast({ text: lang === 'AR' ? 'أدخل قيمة صحيحة' : 'Enter a valid number', type: 'error' });
      return;
    }

    setSaving(studentId);
    try {
      await supabaseService.upsertCourseFinalGrade({
        courseId,
        studentId,
        semesterId,
        finalGrade: num,
      });
      // إعادة حساب الدرجات بعد التحديث
      const updated = await supabaseService.computeStudentFinalGrade(studentId, courseId);
      setComputed(prev => ({ ...prev, [studentId]: updated as any }));
      setToast({ text: lang === 'AR' ? '✓ تم الحفظ' : '✓ Saved', type: 'success' });
      setTimeout(() => setToast(null), 1500);
    } catch (e: any) {
      const msg = e?.message || '';
      setToast({
        text: lang === 'AR' ? `فشل الحفظ: ${msg}` : `Save failed: ${msg}`,
        type: 'error',
      });
    } finally {
      setSaving(null);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          <span className="text-[10px] font-black uppercase tracking-widest text-text-secondary">
            {lang === 'AR' ? 'جاري حساب الدرجات...' : 'Computing grades...'}
          </span>
        </div>
      </div>
    );
  }

  // أول طالب لاستخراج scheme/maxes
  const firstGrade = Object.values(computed)[0];
  const scheme = firstGrade?.scheme;

  return (
    <div className="space-y-4">
      {toast && (
        <div className={`fixed top-24 left-1/2 -translate-x-1/2 z-[400] px-6 py-3 rounded-2xl shadow-lg text-xs font-black uppercase tracking-widest flex items-center gap-2 ${
          toast.type === 'success' ? 'bg-success text-white' : 'bg-red-500 text-white'
        }`}>
          {toast.type === 'success' ? <CheckCircle size={16} /> : <AlertCircle size={16} />}
          {toast.text}
        </div>
      )}

      {/* Header — scheme info */}
      {scheme && (
        <div className="bg-gradient-to-br from-amber-50 to-amber-100/50 dark:from-amber-500/10 dark:to-amber-500/5 border border-amber-200 dark:border-amber-500/20 rounded-2xl p-4">
          <div className="flex items-center gap-2 mb-2">
            <Award size={18} className="text-amber-500" />
            <h3 className="text-sm font-black text-text-primary">
              {lang === 'AR' ? 'توزيع الدرجات لهذه المادة' : 'Grading Scheme for this Course'}
            </h3>
          </div>
          <div className="grid grid-cols-4 gap-2 text-center">
            <div className="bg-card rounded-xl p-2 border border-border">
              <div className="text-[9px] font-bold text-text-secondary">{lang === 'AR' ? 'الحضور' : 'Attendance'}</div>
              <div className="text-lg font-black text-amber-500">{scheme.attendance}</div>
            </div>
            <div className="bg-card rounded-xl p-2 border border-border">
              <div className="text-[9px] font-bold text-text-secondary">{lang === 'AR' ? 'المشاركة' : 'Participation'}</div>
              <div className="text-lg font-black text-amber-500">{scheme.participation}</div>
            </div>
            <div className="bg-card rounded-xl p-2 border border-border">
              <div className="text-[9px] font-bold text-text-secondary">{lang === 'AR' ? 'التكاليف' : 'Assignments'}</div>
              <div className="text-lg font-black text-amber-500">{scheme.assignments}</div>
            </div>
            <div className="bg-card rounded-xl p-2 border border-border">
              <div className="text-[9px] font-bold text-text-secondary">{lang === 'AR' ? 'النهائي' : 'Final'}</div>
              <div className="text-lg font-black text-amber-500">{scheme.final}</div>
            </div>
          </div>
        </div>
      )}

      {/* Refresh button */}
      <div className="flex justify-end">
        <button
          onClick={loadData}
          className="px-4 py-2 bg-surface hover:bg-card border border-border rounded-xl text-[10px] font-black uppercase tracking-widest text-text-secondary hover:text-primary transition-all flex items-center gap-2"
        >
          <RefreshCw size={12} />
          {lang === 'AR' ? 'تحديث' : 'Refresh'}
        </button>
      </div>

      {/* Grades table */}
      <div className="bg-card border border-border rounded-2xl overflow-hidden overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-surface border-b border-border">
            <tr>
              <th className="px-4 py-3 text-[10px] font-black uppercase tracking-widest text-text-secondary">{lang === 'AR' ? 'الطالب' : 'Student'}</th>
              <th className="px-4 py-3 text-[10px] font-black uppercase tracking-widest text-text-secondary text-center">{lang === 'AR' ? 'الحضور' : 'Attend.'}</th>
              <th className="px-4 py-3 text-[10px] font-black uppercase tracking-widest text-text-secondary text-center">{lang === 'AR' ? 'المشاركة' : 'Part.'}</th>
              <th className="px-4 py-3 text-[10px] font-black uppercase tracking-widest text-text-secondary text-center">{lang === 'AR' ? 'التكاليف' : 'Assign.'}</th>
              <th className="px-4 py-3 text-[10px] font-black uppercase tracking-widest text-text-secondary text-center">{lang === 'AR' ? 'النهائي' : 'Final'}</th>
              <th className="px-4 py-3 text-[10px] font-black uppercase tracking-widest text-amber-500 text-center">{lang === 'AR' ? 'المجموع' : 'Total'}</th>
              <th className="px-4 py-3"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {sortedStudents.map(student => {
              const g = computed[student.id];
              if (!g) return null;

              return (
                <tr key={student.id} className="hover:bg-surface transition-colors">
                  <td className="px-4 py-3">
                    <div className="font-bold text-text-primary">{student.fullName}</div>
                    <div className="text-[10px] font-mono text-text-secondary">{student.universityId}</div>
                  </td>
                  <td className="px-4 py-3 text-center">
                    <div className="font-black text-text-primary">{g.attendance.earned} / {g.attendance.max}</div>
                    <div className="text-[9px] text-text-secondary mt-0.5">
                      {lang === 'AR' ? `${g.attendance.absences} غياب` : `${g.attendance.absences} absences`}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-center">
                    <div className="font-black text-text-primary">{g.participation.earned} / {g.participation.max}</div>
                    <div className="text-[9px] text-text-secondary mt-0.5">
                      {g.participation.count}/{g.participation.lectures}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-center">
                    <div className="font-black text-text-primary">{g.assignments.earned} / {g.assignments.max}</div>
                    <div className="text-[9px] text-text-secondary mt-0.5">
                      {g.assignments.raw_earned}/{g.assignments.raw_total}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-center">
                    <input
                      type="number"
                      min={0}
                      max={g.final.max}
                      step="0.5"
                      value={finalGrades[student.id] ?? ''}
                      onChange={e => setFinalGrades({ ...finalGrades, [student.id]: e.target.value })}
                      placeholder={`/${g.final.max}`}
                      className="w-20 px-2 py-1 bg-surface border border-border rounded-lg outline-none font-black text-center text-text-primary focus:ring-2 focus:ring-primary"
                    />
                  </td>
                  <td className="px-4 py-3 text-center">
                    <div className={`inline-block px-3 py-1.5 rounded-xl font-black ${
                      g.total.earned >= g.total.max * 0.6
                        ? 'bg-success/10 text-success'
                        : 'bg-red-500/10 text-red-500'
                    }`}>
                      {g.total.earned} / {g.total.max}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <button
                      onClick={() => handleSaveFinal(student.id)}
                      disabled={saving === student.id}
                      className="p-2 bg-primary/10 text-primary border border-primary/20 rounded-lg hover:bg-primary/20 transition-all disabled:opacity-50"
                      title={lang === 'AR' ? 'حفظ' : 'Save'}
                    >
                      {saving === student.id
                        ? <div className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                        : <Save size={14} />}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {sortedStudents.length === 0 && (
          <div className="text-center py-20 text-text-secondary text-xs font-black uppercase tracking-widest">
            {lang === 'AR' ? 'لا يوجد طلاب مسجلون في هذه المادة' : 'No students enrolled in this course'}
          </div>
        )}
      </div>

      <p className="text-[10px] text-text-secondary text-center font-bold">
        <TrendingUp size={11} className="inline mr-1" />
        {lang === 'AR'
          ? 'الدرجات تُحسب تلقائياً من السيرفر. عند تغيير الحضور أو المشاركة أو إضافة واجبات، اضغط تحديث.'
          : 'Grades are computed on the server. After updating attendance/participation/assignments, click Refresh.'}
      </p>
    </div>
  );
};

export default FinalGradesPanel;
