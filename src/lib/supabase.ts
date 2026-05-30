/// <reference types="vite/client" />
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || '';
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || '';

if (!supabaseUrl || !supabaseAnonKey) {
    console.warn('Supabase credentials are missing. Check your .env file.');
}

// ============================================================================
// ✅ AOU 2.0+: Custom fetch with exponential backoff retry
// ============================================================================
// السلوك:
//   - Network errors (timeout, connection reset) → retry تلقائي حتى 3 مرات
//   - HTTP 5xx errors (server down momentarily) → retry
//   - HTTP 429 (rate limit) → respect Retry-After header
//   - HTTP 4xx (client errors) → لا retry (لن يساعد)
//   - Exponential backoff: 500ms, 1500ms, 3500ms (مع jitter)
//
// يجعل التطبيق يتعامل بسلاسة مع:
//   - تذبذب شبكة الجوال
//   - انقطاعات Supabase العابرة
//   - rate limit مؤقت
// ============================================================================
const MAX_RETRIES = 3;
const RETRY_DELAYS_MS = [500, 1500, 3500];

function shouldRetry(status: number | undefined, error: any): boolean {
    if (!status) return true;  // network error
    if (status >= 500 && status < 600) return true;
    if (status === 429) return true;
    if (status === 408) return true;  // request timeout
    return false;
}

function jitter(ms: number): number {
    return Math.floor(ms + Math.random() * 300);
}

async function fetchWithRetry(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    let lastError: any;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        try {
            const response = await fetch(input, init);
            if (!shouldRetry(response.status, null)) {
                return response;
            }
            // قابل لإعادة المحاولة
            if (attempt < MAX_RETRIES) {
                const retryAfter = response.headers.get('Retry-After');
                const delay = retryAfter
                    ? Math.min(parseInt(retryAfter) * 1000, 10000)
                    : jitter(RETRY_DELAYS_MS[attempt]);
                await new Promise(r => setTimeout(r, delay));
                continue;
            }
            return response;  // last attempt, return as-is
        } catch (err: any) {
            lastError = err;
            // Network error → retry
            if (attempt < MAX_RETRIES && shouldRetry(undefined, err)) {
                await new Promise(r => setTimeout(r, jitter(RETRY_DELAYS_MS[attempt])));
                continue;
            }
            throw err;
        }
    }
    throw lastError || new Error('Max retries reached');
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        storage: window.localStorage,
    },
    global: {
        fetch: fetchWithRetry,
    },
    db: {
        schema: 'public',
    },
    realtime: {
        params: {
            // إعدادات Realtime محافِظة:
            //  - heartbeat كل 30s (يكشف انقطاع الـ socket)
            //  - reconnect تلقائي على failure
            eventsPerSecond: 10,
        },
    },
});

// ============================================================================
// ✅ AOU 3.2+: Visibility-based reconnection + session expiry detection
// ============================================================================
let lastHiddenTime = 0;
document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        lastHiddenTime = Date.now();
    } else {
        const hiddenDuration = Date.now() - lastHiddenTime;
        if (hiddenDuration > 5 * 60 * 1000) {
            supabase.auth.getSession().then(({ data }) => {
                if (!data.session && localStorage.getItem('aou_current_user')) {
                    window.dispatchEvent(new CustomEvent('aou:session-expired'));
                }
            }).catch(e => console.warn('Session check on visibility failed:', e));
        }
    }
});

export function markManualLogout() {
    sessionStorage.setItem('aou_manual_logout', '1');
}
