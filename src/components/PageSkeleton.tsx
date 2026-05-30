import React from 'react';

const shimmer = `
@keyframes aou-shimmer {
  0% { background-position: -400px 0; }
  100% { background-position: 400px 0; }
}
`;

const Bar: React.FC<{ w?: string; h?: string; r?: string }> = ({ w = '100%', h = '14px', r = '8px' }) => (
  <div style={{
    width: w, height: h, borderRadius: r,
    background: 'linear-gradient(90deg, var(--border-color, #e5e7eb) 25%, rgba(255,255,255,0.4) 50%, var(--border-color, #e5e7eb) 75%)',
    backgroundSize: '800px 100%',
    animation: 'aou-shimmer 1.5s infinite linear',
  }} />
);

const PageSkeleton: React.FC = () => (
  <div style={{
    position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column',
    background: 'var(--background, #fafafa)', padding: '24px', gap: '20px',
  }}>
    <style>{shimmer}</style>
    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
      <Bar w="40px" h="40px" r="12px" />
      <Bar w="180px" h="20px" />
      <div style={{ flex: 1 }} />
      <Bar w="100px" h="32px" r="16px" />
    </div>
    <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
      {[1, 2, 3].map(i => (
        <div key={i} style={{
          flex: '1 1 200px', padding: '20px', borderRadius: '20px',
          background: 'var(--card-bg, white)', border: '1px solid var(--border-color, #e5e7eb)',
        }}>
          <Bar w="60%" h="10px" />
          <div style={{ marginTop: '12px' }}><Bar w="40%" h="24px" /></div>
        </div>
      ))}
    </div>
    <div style={{
      flex: 1, borderRadius: '20px', padding: '20px',
      background: 'var(--card-bg, white)', border: '1px solid var(--border-color, #e5e7eb)',
      display: 'flex', flexDirection: 'column', gap: '16px',
    }}>
      <Bar w="100%" h="40px" r="12px" />
      {[1, 2, 3, 4, 5].map(i => (
        <div key={i} style={{ display: 'flex', gap: '16px', alignItems: 'center' }}>
          <Bar w="32px" h="32px" r="50%" />
          <Bar w="30%" h="12px" />
          <Bar w="20%" h="12px" />
          <div style={{ flex: 1 }} />
          <Bar w="60px" h="24px" r="12px" />
        </div>
      ))}
    </div>
  </div>
);

export default PageSkeleton;
