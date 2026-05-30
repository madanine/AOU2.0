import { describe, it, expect } from 'vitest';
import { compareArabicNames, sortByFullName, sortByName } from '@/lib/sortUtils';

describe('compareArabicNames', () => {
  it('puts empty/null names last', () => {
    expect(compareArabicNames('أحمد', '')).toBeLessThan(0);
    expect(compareArabicNames('', 'أحمد')).toBeGreaterThan(0);
    expect(compareArabicNames('', '')).toBe(0);
    expect(compareArabicNames(null, null)).toBe(0);
  });

  it('orders Arabic names alphabetically', () => {
    expect(compareArabicNames('أحمد', 'خالد')).toBeLessThan(0);
    expect(compareArabicNames('خالد', 'أحمد')).toBeGreaterThan(0);
  });

  it('uses natural numeric ordering', () => {
    // "طالب 2" يجب أن يأتي قبل "طالب 10" مع numeric collation
    expect(compareArabicNames('طالب 2', 'طالب 10')).toBeLessThan(0);
  });

  it('trims whitespace before comparing', () => {
    expect(compareArabicNames('  أحمد  ', 'أحمد')).toBe(0);
  });
});

describe('sortByFullName', () => {
  it('sorts without mutating the original array', () => {
    const input = [{ fullName: 'خالد' }, { fullName: 'أحمد' }, { fullName: '' }];
    const out = sortByFullName(input);
    expect(out.map(x => x.fullName)).toEqual(['أحمد', 'خالد', '']);
    // الأصلية لم تتغيّر
    expect(input.map(x => x.fullName)).toEqual(['خالد', 'أحمد', '']);
  });
});

describe('sortByName', () => {
  it('sorts by a custom key extractor', () => {
    const input = [{ t: 'B' }, { t: 'A' }, { t: 'C' }];
    const out = sortByName(input, x => x.t);
    expect(out.map(x => x.t)).toEqual(['A', 'B', 'C']);
  });
});
