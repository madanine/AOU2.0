import React from 'react';

function getStrength(password: string) {
  if (!password) return { score: 0, label: '', labelAr: '', color: 'transparent' };
  let score = 0;
  if (password.length >= 6) score++;
  if (password.length >= 10) score++;
  if (/[A-Z]/.test(password)) score++;
  if (/[0-9]/.test(password)) score++;
  if (/[^A-Za-z0-9]/.test(password)) score++;

  if (score <= 1) return { score: 1, label: 'Weak', labelAr: 'ضعيفة', color: '#dc2626' };
  if (score <= 2) return { score: 2, label: 'Fair', labelAr: 'مقبولة', color: '#f59e0b' };
  if (score <= 3) return { score: 3, label: 'Good', labelAr: 'جيدة', color: '#2563eb' };
  return { score: 4, label: 'Strong', labelAr: 'قوية', color: '#16a34a' };
}

const PasswordStrength: React.FC<{ password: string; lang: string }> = ({ password, lang }) => {
  const s = getStrength(password);
  if (!password) return null;

  const isAR = lang === 'AR';
  return (
    <div style={{ marginTop: '6px' }}>
      <div style={{ display: 'flex', gap: '4px', marginBottom: '4px' }}>
        {[1, 2, 3, 4].map(i => (
          <div key={i} style={{
            flex: 1,
            height: '4px',
            borderRadius: '2px',
            background: i <= s.score ? s.color : 'var(--border-color, #e5e7eb)',
            transition: 'background 0.2s',
          }} />
        ))}
      </div>
      <p style={{
        fontSize: '10px',
        fontWeight: 800,
        color: s.color,
        textTransform: 'uppercase',
        letterSpacing: '0.1em',
        textAlign: isAR ? 'right' : 'left',
      }}>
        {isAR ? s.labelAr : s.label}
      </p>
    </div>
  );
};

export default PasswordStrength;
