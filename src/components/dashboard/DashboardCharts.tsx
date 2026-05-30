import React from 'react';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  PieChart, Pie, Cell, Legend, ResponsiveContainer
} from 'recharts';
import { Activity, PieChart as PieChartIcon, TrendingUp } from 'lucide-react';
import { ChartBlock } from '@/components/dashboard/ChartBlock';

// ✅ AOU 3.2+: عُزِل كل اعتماد recharts هنا (lazy chunk).
//    لوحات التحكم تستورده عبر React.lazy فلا يُحمَّل recharts (~107KB gzip)
//    إلا بعد رسم الصفحة، مما يسرّع أول دخول خاصة على الجوال.

interface AdminChartsProps {
  lang: string;
  loading: boolean;
  userDistributionData: any[];
  enrollmentsByCourse: any[];
}

export const AdminDashboardCharts: React.FC<AdminChartsProps> = ({
  lang, loading, userDistributionData, enrollmentsByCourse
}) => (
  <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 animate-in fade-in slide-in-from-bottom-8 duration-700 delay-200 fill-mode-both">
    {/* User Distribution Pie Chart */}
    <ChartBlock
      title={lang === 'AR' ? 'توزيع المستخدمين' : 'User Distribution'}
      subtitle={lang === 'AR' ? 'الطلاب، المشرفين، والمسؤولين' : 'Students, Supervisors, and Admins'}
      icon={PieChartIcon}
      isLoading={loading}
      isEmpty={userDistributionData.length === 0}
    >
      <PieChart>
        <Pie
          data={userDistributionData}
          cx="50%"
          cy="50%"
          innerRadius={60}
          outerRadius={100}
          paddingAngle={5}
          dataKey="value"
          stroke="none"
        >
          {userDistributionData.map((entry, index) => (
            <Cell key={`cell-${index}`} fill={entry.color} />
          ))}
        </Pie>
        <Tooltip
          contentStyle={{ borderRadius: '16px', border: '1px solid var(--border-color)', backgroundColor: 'var(--card-bg)', color: 'var(--text-primary)', boxShadow: 'var(--premium-shadow)' }}
          itemStyle={{ fontWeight: 'bold' }}
        />
        <Legend verticalAlign="bottom" height={36} iconType="circle" wrapperStyle={{ color: 'var(--text-secondary)' }} />
      </PieChart>
    </ChartBlock>

    {/* Enrollments Bar Chart */}
    <ChartBlock
      title={lang === 'AR' ? 'أعلى المواد تسجيلاً' : 'Top Enrolled Courses'}
      subtitle={lang === 'AR' ? 'بناءً على الفصل الدراسي الحالي' : 'Based on currently active semester'}
      icon={TrendingUp}
      isLoading={loading}
      isEmpty={enrollmentsByCourse.length === 0}
      emptyMessage={lang === 'AR' ? 'لا توجد تسجيلات' : 'No enrollments found'}
    >
      <BarChart data={enrollmentsByCourse} margin={{ top: 20, right: 30, left: 0, bottom: 5 }}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border-color)" />
        <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fontSize: 12, fill: 'var(--text-secondary)' }} />
        <YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={{ fill: 'var(--text-secondary)' }} />
        <Tooltip
          cursor={{ fill: 'var(--surface-bg)' }}
          contentStyle={{ borderRadius: '16px', border: '1px solid var(--border-color)', backgroundColor: 'var(--card-bg)', color: 'var(--text-primary)', boxShadow: 'var(--premium-shadow)' }}
        />
        <Bar dataKey="students" fill="var(--primary)" radius={[6, 6, 0, 0]} name={lang === 'AR' ? 'الطلاب' : 'Students'} barSize={40} />
      </BarChart>
    </ChartBlock>
  </div>
);

interface SupervisorChartsProps {
  lang: string;
  loading: boolean;
  supervisorAssignmentsData: any[];
}

export const SupervisorDashboardCharts: React.FC<SupervisorChartsProps> = ({
  lang, loading, supervisorAssignmentsData
}) => (
  <div className="grid grid-cols-1 gap-8 animate-in fade-in slide-in-from-bottom-8 duration-700 delay-200 fill-mode-both">
    <ChartBlock
      title={lang === 'AR' ? 'الواجبات حسب المادة' : 'Assignments per Course'}
      subtitle={lang === 'AR' ? 'مقارنة لعدد الواجبات' : 'Comparing assignment counts'}
      icon={Activity}
      isLoading={loading}
      isEmpty={supervisorAssignmentsData.length === 0}
      emptyMessage={lang === 'AR' ? 'لا توجد بيانات ليتم عرضها' : 'No chart data available'}
    >
      <BarChart data={supervisorAssignmentsData} margin={{ top: 20, right: 30, left: 0, bottom: 5 }}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border-color)" />
        <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fontSize: 12, fill: 'var(--text-secondary)' }} />
        <YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={{ fill: 'var(--text-secondary)' }} />
        <Tooltip
          cursor={{ fill: 'var(--surface-bg)' }}
          contentStyle={{ borderRadius: '16px', border: '1px solid var(--border-color)', backgroundColor: 'var(--card-bg)', color: 'var(--text-primary)', boxShadow: 'var(--premium-shadow)' }}
        />
        <Bar dataKey="assignments" fill="var(--primary)" radius={[6, 6, 0, 0]} name={lang === 'AR' ? 'الواجبات' : 'Assignments'} barSize={40} />
      </BarChart>
    </ChartBlock>
  </div>
);

// Donut الحضور في لوحة الطالب — يُغلَّف من قِبل الأب بـ position:relative + overlay النسبة.
interface AttendanceDonutProps {
  data: any[];
  isAr: boolean;
}

export const AttendanceDonut: React.FC<AttendanceDonutProps> = ({ data, isAr }) => (
  <ResponsiveContainer width={200} height={200}>
    <PieChart>
      <Pie data={data} cx="50%" cy="50%" innerRadius={68} outerRadius={90}
        paddingAngle={4} dataKey="value" stroke="none" startAngle={90} endAngle={-270}>
        {data.map((e, i) => <Cell key={i} fill={e.color} />)}
      </Pie>
      <Tooltip
        contentStyle={{ borderRadius: '12px', border: '1px solid var(--border-color)', backgroundColor: 'var(--card-bg)', color: 'var(--text-primary)' }}
        formatter={(v: any, name: any) => [`${v} ${isAr ? 'جلسة' : 'sessions'}`, name]} />
    </PieChart>
  </ResponsiveContainer>
);
