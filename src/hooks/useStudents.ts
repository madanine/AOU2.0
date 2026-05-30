import { useState, useEffect } from 'react';
import { supabaseService } from '@/lib/supabaseService';
import { storage } from '@/lib/storage';

/**
 * ملاحظة: تم حذف react-query من المشروع لأنه لم يكن مستخدماً فعلياً.
 * هذه الـ hooks محفوظة لـ backward compatibility فقط — تعتمد على storage الذي
 * يحتوي على in-memory cache + Promise deduplication + Realtime sync.
 *
 * الصفحات تقرأ مباشرة من storage عادةً — هذه الـ hooks اختيارية.
 */

interface QueryState<T> {
  data: T | undefined;
  isLoading: boolean;
  error: Error | null;
}

function useAsyncQuery<T>(
  cacheReader: () => T | undefined,
  fetcher: () => Promise<T>,
  deps: any[]
): QueryState<T> {
  const [state, setState] = useState<QueryState<T>>(() => ({
    data: cacheReader(),
    isLoading: false,
    error: null,
  }));

  useEffect(() => {
    let cancelled = false;
    setState(s => ({ ...s, isLoading: true }));
    fetcher()
      .then(data => {
        if (!cancelled) setState({ data, isLoading: false, error: null });
      })
      .catch(error => {
        if (!cancelled) setState(s => ({ ...s, isLoading: false, error }));
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return state;
}

export function useUsers(requestingUniversityId?: string) {
  return useAsyncQuery(
    () => storage.getUsers(),
    () => supabaseService.getUsers(requestingUniversityId),
    [requestingUniversityId]
  );
}

export function useCourses() {
  return useAsyncQuery(
    () => {
      const cached = storage.getCourses();
      return cached.length > 0 ? cached : undefined;
    },
    () => supabaseService.getCourses(),
    []
  );
}

export function useEnrollments(studentId?: string) {
  return useAsyncQuery(
    () => {
      const cached = storage.getEnrollments();
      return cached.length > 0 ? cached : undefined;
    },
    () => supabaseService.getEnrollments(studentId),
    [studentId]
  );
}

export function useSemesters() {
  return useAsyncQuery(
    () => {
      const cached = storage.getSemesters();
      return cached.length > 0 ? cached : undefined;
    },
    () => supabaseService.getSemesters(),
    []
  );
}
