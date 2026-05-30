import { supabase } from '@/lib/supabase';

interface ErrorEntry {
  message: string;
  stack?: string;
  url: string;
  timestamp: string;
  online: boolean;
}

const MAX_ENTRIES = 50;
const errors: ErrorEntry[] = [];

// ============================================================================
// ✅ Remote reporting → جدول client_error_log في Supabase (migration 32)
// ============================================================================
// قواعد أمان التكلفة:
//   - dedupe: لا نُرسل نفس الخطأ مرتين في نفس الجلسة.
//   - cap: حد أقصى لكل جلسة (يمنع تضخّم لو علق خطأ في render loop).
//   - batch: flush كل 15s + عند إخفاء/إغلاق الصفحة.
//   - never-throw: فشل الإرسال يُبتلع بصمت حتى لا يسبّب أخطاء جديدة (تكرار لا نهائي).
// ============================================================================
const MAX_REMOTE_PER_SESSION = 30;
const FLUSH_INTERVAL_MS = 15_000;
let remoteSent = 0;
let pending: ErrorEntry[] = [];
const seen = new Set<string>();
let isFlushing = false;

function currentUserId(): string | null {
  try {
    const raw = localStorage.getItem('aou_current_user');
    if (!raw) return null;
    return JSON.parse(raw)?.id || null;
  } catch {
    return null;
  }
}

async function flushRemote() {
  if (isFlushing || pending.length === 0) return;
  if (remoteSent >= MAX_REMOTE_PER_SESSION) { pending = []; return; }
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;

  isFlushing = true;
  const room = MAX_REMOTE_PER_SESSION - remoteSent;
  const batch = pending.splice(0, Math.min(pending.length, room));
  try {
    const uid = currentUserId();
    const rows = batch.map(e => ({
      user_id: uid,
      message: (e.message || 'unknown').slice(0, 2000),
      stack: e.stack ? e.stack.slice(0, 4000) : null,
      url: e.url,
      user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
      app_version: localStorage.getItem('app_version') || null,
    }));
    // supabase-js لا يرمي عند فشل RLS — يرجّع { error }؛ لذا لا حلقة تكرار.
    await supabase.from('client_error_log').insert(rows);
    remoteSent += batch.length;
  } catch {
    // ابتلع دائماً — الإبلاغ يجب ألا يُسبّب أخطاء
  } finally {
    isFlushing = false;
  }
}

function captureError(error: Error | string) {
  const entry: ErrorEntry = {
    message: typeof error === 'string' ? error : error.message,
    stack: typeof error === 'string' ? undefined : error.stack,
    url: window.location.href,
    timestamp: new Date().toISOString(),
    online: navigator.onLine,
  };

  errors.push(entry);
  if (errors.length > MAX_ENTRIES) errors.shift();

  // queue للإرسال البعيد مع dedupe + cap
  if (remoteSent + pending.length < MAX_REMOTE_PER_SESSION) {
    const key = entry.message + '|' + (entry.stack ? entry.stack.slice(0, 120) : '');
    if (!seen.has(key)) {
      seen.add(key);
      pending.push(entry);
    }
  }
}

export function initErrorReporter() {
  window.addEventListener('error', (event) => {
    captureError(event.error || event.message);
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    captureError(reason instanceof Error ? reason : new Error(String(reason)));
  });

  // flush دوري + عند مغادرة/إخفاء الصفحة (آخر فرصة لإرسال أخطاء الجوال)
  setInterval(() => { flushRemote(); }, FLUSH_INTERVAL_MS);
  window.addEventListener('pagehide', () => { flushRemote(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flushRemote();
  });
}

export function getRecentErrors(): ErrorEntry[] {
  return [...errors];
}

// ✅ تسجيل حدث (ليس خطأ JS) — يمرّ بنفس مسار dedupe/cap/flush البعيد
export function reportEvent(message: string) {
  captureError(message);
}
