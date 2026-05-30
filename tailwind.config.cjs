/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: 'class',
  content: [
    './index.html',
    './src/**/*.{ts,tsx,js,jsx}',
  ],
  theme: {
    extend: {
      colors: {
        primary:          'var(--primary)',
        'primary-hover':  'var(--primary-hover)',
        success:          'var(--success)',
        'success-soft':   'var(--success-soft)',
        background:       'var(--background)',
        card:             'var(--card-bg)',
        surface:          'var(--surface-bg)',
        border:           'var(--border-color)',
        'text-primary':   'var(--text-primary)',
        'text-secondary': 'var(--text-secondary)',
      },
      boxShadow: {
        'premium':        '0 4px 20px rgba(198,165,74,0.08)',
        'premium-hover':  '0 8px 32px rgba(212,175,55,0.2)',
        'dark-premium':   '0 12px 40px rgba(0,0,0,0.6)',
        'glow':           '0 0 24px rgba(212,175,55,0.18)',
        'glow-strong':    '0 0 48px rgba(212,175,55,0.32)',
        'gold-inset':     'inset 0 1px 0 rgba(212,175,55,0.15)',
      },
      fontFamily: {
        primary: ['Cairo', 'Inter', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
