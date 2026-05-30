
import React from 'react';
import '@/index.css';
import ReactDOM from 'react-dom/client';
import App from '@/App';

// ─────────────────────────────────────────────────────────────────────────────
// ملاحظة: تم حذف QueryClientProvider لأن النظام يعتمد على storage.ts للـ caching
// (in-memory cache + localStorage + Promise deduplication + Realtime).
// لم يكن هناك صفحة واحدة تستخدم react-query فعلياً — كانت تأكل ~13KB من bundle بلا منفعة.
// ─────────────────────────────────────────────────────────────────────────────

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Could not find root element to mount to');
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
