interface Metric {
  name: string;
  value: number;
  timestamp: string;
}

const metrics: Metric[] = [];

function record(name: string, value: number) {
  metrics.push({ name, value: Math.round(value), timestamp: new Date().toISOString() });
  console.warn(`[WebVitals] ${name}: ${Math.round(value)}ms`);
}

export function initWebVitals() {
  if (!('PerformanceObserver' in window)) return;

  try {
    new PerformanceObserver((list) => {
      const entries = list.getEntries();
      if (entries.length > 0) record('LCP', entries[entries.length - 1].startTime);
    }).observe({ type: 'largest-contentful-paint', buffered: true });
  } catch { /* unsupported */ }

  try {
    let cls = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!(entry as any).hadRecentInput) cls += (entry as any).value;
      }
      record('CLS', cls * 1000);
    }).observe({ type: 'layout-shift', buffered: true });
  } catch { /* unsupported */ }

  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        record('FID', (entry as any).processingStart - entry.startTime);
      }
    }).observe({ type: 'first-input', buffered: true });
  } catch { /* unsupported */ }
}

export function getMetrics(): Metric[] {
  return [...metrics];
}
