import { defineConfig } from 'vitest/config';
import path from 'path';

// تهيئة منفصلة لـ vitest — لا تُحمّل vite-plugin-pwa (غير لازم للاختبارات).
export default defineConfig({
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
