import React from 'react';

/**
 * ✅ AOU 2.0+ ErrorBoundary
 *
 * تحسينات على مستوى الأنظمة العالمية:
 *   - Auto-recovery: محاولة إعادة render تلقائية مرة واحدة قبل إظهار الخطأ
 *   - Chunk loading errors: تنظيف cache + reload (يحل مشكلة "Failed to load chunk")
 *   - Stale build detection: لو الخطأ من بناء قديم، يطلب reload للنسخة الجديدة
 *   - Logging structured: يجمع بيانات مفيدة للـ debugging
 */

interface Props {
  children: React.ReactNode;
  lang?: string;
}

interface State {
  hasError: boolean;
  error?: Error;
  retryCount: number;
}

export class ErrorBoundary extends React.Component<Props, State> {
  private autoRecoveryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, retryCount: 0 };
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    const errStr = String(error?.message || error);

    // ✅ Chunk loading errors → لتطبيق منتشر مع update جديد
    //    الـ build القديم في cache يحاول يحمّل chunk غير موجود
    const isChunkError =
      errStr.includes('ChunkLoadError') ||
      errStr.includes('Loading chunk') ||
      errStr.includes('Loading CSS chunk') ||
      errStr.includes('Failed to fetch dynamically imported module') ||
      errStr.includes('error loading dynamically imported module');

    if (isChunkError) {
      // امسح SW caches وأعد التحميل (يحمّل النسخة الجديدة)
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.getRegistrations().then(regs => {
          regs.forEach(r => r.unregister());
        });
      }
      if (window.caches) {
        caches.keys().then(keys => Promise.all(keys.map(k => caches.delete(k))));
      }
      setTimeout(() => window.location.reload(), 100);
      return;
    }

    // ✅ Structured logging — مفيد للـ monitoring
    console.error('[ErrorBoundary]', {
      message: error.message,
      stack: error.stack,
      componentStack: info.componentStack,
      retryCount: this.state.retryCount,
      url: window.location.href,
      userAgent: navigator.userAgent,
      online: navigator.onLine,
      time: new Date().toISOString(),
    });

    // ✅ Auto-recovery: حاول مرة واحدة بصمت (transient errors)
    if (this.state.retryCount === 0) {
      this.autoRecoveryTimer = setTimeout(() => {
        this.setState({ hasError: false, error: undefined, retryCount: 1 });
      }, 100);
    }
  }

  componentWillUnmount() {
    if (this.autoRecoveryTimer) clearTimeout(this.autoRecoveryTimer);
  }

  handleManualRetry = () => {
    this.setState({ hasError: false, error: undefined, retryCount: 0 });
  };

  handleHardReload = () => {
    // ✅ Hard reload: امسح بيانات التطبيق فقط (حافظ على اللغة، الـ version، dark mode)
    try {
      const lang = localStorage.getItem('aou_lang');
      const version = localStorage.getItem('app_version');
      const darkMode = localStorage.getItem('aou_dark_mode');
      localStorage.clear();
      if (lang) localStorage.setItem('aou_lang', lang);
      if (version) localStorage.setItem('app_version', version);
      if (darkMode) localStorage.setItem('aou_dark_mode', darkMode);
    } catch {}
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) return this.props.children;

    const isAR = this.props.lang === 'AR' ||
      document.documentElement.getAttribute('lang') === 'ar';

    return (
      <div
        style={{
          minHeight: '100dvh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '2rem',
          textAlign: 'center',
          background: 'var(--background, #F5F0E8)',
          color: 'var(--text-primary, #1A1410)',
          fontFamily: isAR ? 'Cairo, sans-serif' : 'Inter, sans-serif',
          direction: isAR ? 'rtl' : 'ltr',
        }}
      >
        <div style={{
          width: 72,
          height: 72,
          borderRadius: '1.5rem',
          background: 'rgba(239,68,68,0.1)',
          border: '1px solid rgba(239,68,68,0.2)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: '2rem',
          marginBottom: '1.5rem',
        }}>
          ⚠️
        </div>

        <h1 style={{ fontSize: '1.25rem', fontWeight: 900, marginBottom: '0.5rem' }}>
          {isAR ? 'حدث خطأ غير متوقع' : 'Something went wrong'}
        </h1>

        <p style={{ color: 'var(--text-secondary, #6B5E4A)', fontSize: '0.875rem', marginBottom: '2rem', maxWidth: 360 }}>
          {isAR
            ? 'يرجى المحاولة مرة أخرى. إذا استمرت المشكلة، اضغط تنظيف وإعادة التحميل.'
            : 'Please try again. If the problem persists, click clear & reload.'}
        </p>

        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', justifyContent: 'center' }}>
          <button
            onClick={this.handleManualRetry}
            style={{
              padding: '0.75rem 2rem',
              borderRadius: '0.75rem',
              background: 'linear-gradient(135deg, #D4AF37 0%, #C6A54A 50%, #B8922E 100%)',
              color: 'white',
              fontWeight: 900,
              fontSize: '0.75rem',
              letterSpacing: '0.1em',
              textTransform: 'uppercase',
              border: 'none',
              cursor: 'pointer',
              minHeight: 44,
            }}
          >
            {isAR ? 'إعادة المحاولة' : 'Try Again'}
          </button>
          <button
            onClick={this.handleHardReload}
            style={{
              padding: '0.75rem 2rem',
              borderRadius: '0.75rem',
              background: 'transparent',
              color: 'var(--text-secondary, #6B5E4A)',
              fontWeight: 900,
              fontSize: '0.75rem',
              letterSpacing: '0.1em',
              textTransform: 'uppercase',
              border: '1px solid var(--border-color, #d4c5a8)',
              cursor: 'pointer',
              minHeight: 44,
            }}
          >
            {isAR ? 'تنظيف وإعادة تحميل' : 'Clear & Reload'}
          </button>
        </div>

        {/* تفاصيل الخطأ للـ debugging — تظهر في dev فقط */}
        {import.meta.env.DEV && this.state.error && (
          <details style={{
            marginTop: '2rem',
            maxWidth: '600px',
            textAlign: 'left',
            opacity: 0.6,
            fontSize: '0.75rem',
          }}>
            <summary style={{ cursor: 'pointer' }}>Error details (dev only)</summary>
            <pre style={{ overflow: 'auto', padding: '1rem', background: 'rgba(0,0,0,0.05)', borderRadius: '0.5rem' }}>
              {this.state.error.message}
              {'\n\n'}
              {this.state.error.stack}
            </pre>
          </details>
        )}
      </div>
    );
  }
}

export default ErrorBoundary;
