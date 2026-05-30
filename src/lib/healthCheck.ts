import { supabase } from './supabase';

export interface HealthStatus {
  supabase: boolean;
  auth: boolean;
  localStorage: boolean;
  online: boolean;
  timestamp: string;
}

export async function checkHealth(): Promise<HealthStatus> {
  const status: HealthStatus = {
    supabase: false,
    auth: false,
    localStorage: false,
    online: navigator.onLine,
    timestamp: new Date().toISOString(),
  };

  try {
    const testKey = '__health_check__';
    localStorage.setItem(testKey, '1');
    localStorage.removeItem(testKey);
    status.localStorage = true;
  } catch { /* localStorage unavailable */ }

  try {
    const { error } = await supabase.from('site_settings').select('id').limit(1);
    status.supabase = !error;
  } catch { /* Supabase unreachable */ }

  try {
    const { data } = await supabase.auth.getSession();
    status.auth = !!data.session;
  } catch { /* Auth check failed */ }

  return status;
}
