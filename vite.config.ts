import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    server: {
      port: 3000,
      host: '0.0.0.0',
    },
    plugins: [
      react(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['favicon.ico', 'apple-touch-icon.png'],
        workbox: {
          maximumFileSizeToCacheInBytes: 3 * 1024 * 1024, // 3 MB
          // ✅ لا نخزّن المكتبات الثقيلة مسبقاً — تُحمَّل عند الطلب فقط (تصدير/رسوم).
          //    يوفّر ~1.4MB من تنزيل أول دخول وكل تحديث، خاصة على الجوال.
          globIgnores: [
            '**/lib-pdf-*.js',
            '**/lib-xlsx-*.js',
            '**/lib-charts-*.js',
          ],
          // ✅ skipWaiting + clientsClaim: تفعيل نسخة جديدة من SW فوراً بدون انتظار
          // إغلاق كل التابات — يحل مشكلة "الكود القديم محبوس في الخلفية على الجوال"
          skipWaiting: true,
          clientsClaim: true,
          importScripts: ['/push-sw.js'],
          // Don't cache heavy libs — load from CDN or freshly
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts',
                expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 }
              }
            },
            // ✅ Site Settings & Branding — تتغير نادراً، NetworkFirst مع fallback سريع
            {
              urlPattern: /\/rest\/v1\/site_settings/i,
              handler: 'NetworkFirst',
              options: {
                cacheName: 'supabase-settings',
                networkTimeoutSeconds: 3,
                expiration: { maxEntries: 5, maxAgeSeconds: 60 * 60 * 24 } // 24 ساعة
              }
            },
            // ✅ Courses & Semesters — شبه ثابتة، NetworkFirst يضمن fallback في انقطاع الشبكة
            {
              urlPattern: /\/rest\/v1\/(courses|semesters)/i,
              handler: 'NetworkFirst',
              options: {
                cacheName: 'supabase-catalog',
                networkTimeoutSeconds: 3,
                expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 } // 1 ساعة
              }
            },
            // ⚠️ assignments/submissions/exams: لا نكشها — يجب أن تكون live دائماً
            // (هي ما يحدّث للمستخدم باستمرار، الـ Realtime + visibilitychange يكفيان)
            // Supabase Storage (الصور والملفات) — CacheFirst لأنها ثابتة بطبيعتها
            {
              urlPattern: /\/storage\/v1\/object\/(public|sign)\//i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'supabase-storage',
                expiration: { maxEntries: 100, maxAgeSeconds: 60 * 60 * 24 * 7 } // 7 أيام
              }
            }
          ]
        },
        // ✅ مطابق لـ public/manifest.json (نفس الاسم/الألوان) لتفادي تعارض الـ theme_color
        manifest: {
          name: 'التكاليف - الجامعة الأمريكية المفتوحة',
          short_name: 'التكاليف',
          description: 'بوابة التسجيل والتكاليف - الجامعة الأمريكية المفتوحة',
          lang: 'ar',
          dir: 'rtl',
          start_url: '/',
          scope: '/',
          display: 'standalone',
          background_color: '#F5F0E8',
          theme_color: '#C6A54A',
          icons: [
            {
              src: '/icons/icon-192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any'
            },
            {
              src: '/icons/icon-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable'
            }
          ]
        }
      })
    ],
    esbuild: {
      // ✅ AOU 3.2+: حذف debugger فقط. console.error/warn تبقى للمراقبة
      drop: process.env.NODE_ENV === 'production' ? ['debugger'] : [],
      pure: process.env.NODE_ENV === 'production' ? ['console.log', 'console.info', 'console.debug'] : [],
    },
    build: {
      // Increase warning threshold to avoid false alarms from large-but-expected pages
      chunkSizeWarningLimit: 600,
      sourcemap: false,
      cssMinify: true,
      minify: 'esbuild',
      // ✅ AOU 2.0+: Target حديث = bundle أصغر بـ 15-20%
      target: 'es2020',
      // ✅ Inline assets < 4KB (يقلل HTTP requests)
      assetsInlineLimit: 4096,
      // ✅ CSS code splitting (يحمّل فقط CSS الصفحة الحالية)
      cssCodeSplit: true,
      rollupOptions: {
        output: {
          // Smart function-based splitting: separates bundles by user role
          // so each user only downloads what they need
          manualChunks(id: string) {
            // ── Heavy external libraries ─────────────────────────────────────
            if (id.includes('node_modules/recharts')) return 'lib-charts';
            if (id.includes('node_modules/jspdf') || id.includes('node_modules/html2canvas')) return 'lib-pdf';
            if (id.includes('node_modules/xlsx')) return 'lib-xlsx';
            if (id.includes('node_modules/@supabase')) return 'lib-supabase';
            if (id.includes('node_modules/react-dom')) return 'lib-react-dom';
            if (id.includes('node_modules/react-router-dom') || id.includes('node_modules/react-router')) return 'lib-router';
            if (id.includes('node_modules/react')) return 'lib-react';
            if (id.includes('node_modules/lucide-react')) return 'lib-icons';

            // ── App pages by role — loaded only when that role logs in ────────
            if (id.includes('/pages/admin/')) return 'pages-admin';
            if (id.includes('/pages/student/')) return 'pages-student';
            if (id.includes('/pages/supervisor/')) return 'pages-supervisor';
            // Note: pages/auth/ is eagerly loaded so we leave it in the main bundle

          }
        }
      }
    },
    define: {
      // No API keys injected into client bundle for security
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      }
    }
  };
});
