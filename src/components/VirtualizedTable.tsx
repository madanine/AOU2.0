import React, { useRef, useEffect, useState } from 'react';
import { List } from 'react-window';

/**
 * ✅ AOU 2.0: VirtualizedTable
 * يرسم فقط الصفوف المرئية بدل كل الـ N صف.
 * يحل مشكلة بطء الجداول الكبيرة (200+ صف) على الموبايل.
 *
 * استخدام:
 *   <VirtualizedTable
 *     items={students}
 *     rowHeight={64}
 *     height={600}
 *     renderRow={(student, idx) => <StudentRow ... />}
 *   />
 */
export interface VirtualizedTableProps<T> {
  items: T[];
  rowHeight: number;
  height?: number;
  renderRow: (item: T, index: number) => React.ReactNode;
  emptyMessage?: React.ReactNode;
  className?: string;
  /**
   * threshold: العدد الأقل الذي نفعّل عنده الـ virtualization.
   * Default: 30
   */
  virtualizeThreshold?: number;
}

export function VirtualizedTable<T>({
  items,
  rowHeight,
  height,
  renderRow,
  emptyMessage,
  className,
  virtualizeThreshold = 30,
}: VirtualizedTableProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [autoHeight, setAutoHeight] = useState<number>(600);

  useEffect(() => {
    if (height) return;
    const update = () => {
      const el = containerRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        const viewportH = window.innerHeight;
        const available = Math.max(300, viewportH - rect.top - 80);
        setAutoHeight(available);
      }
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [height]);

  if (items.length === 0) {
    return <div className={className}>{emptyMessage}</div>;
  }

  // للـ datasets الصغيرة، رسم عادي
  if (items.length <= virtualizeThreshold) {
    return (
      <div className={className}>
        {items.map((item, idx) => (
          <React.Fragment key={idx}>{renderRow(item, idx)}</React.Fragment>
        ))}
      </div>
    );
  }

  // react-window v2 API
  const RowComponent = ({ index, style, items: rowItems, renderRow: rowRender }: any) => (
    <div style={style}>{rowRender(rowItems[index], index)}</div>
  );

  return (
    <div ref={containerRef} className={className} style={{ height: height ?? autoHeight }}>
      <List
        rowComponent={RowComponent}
        rowCount={items.length}
        rowHeight={rowHeight}
        rowProps={{ items, renderRow } as any}
      />
    </div>
  );
}
