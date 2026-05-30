/**
 * ✅ AOU 2.0: ترتيب أبجدي موحد للأسماء (عربي/إنجليزي)
 *
 * يستخدم Intl.Collator العربي مع natural numeric sort للترتيب الصحيح.
 * كل مكان يعرض أسماء الطلاب يجب أن يستخدم هذا الـ helper.
 */

const arabicCollator = new Intl.Collator('ar', {
  numeric: true,
  sensitivity: 'base',
  caseFirst: 'false',
});

/**
 * يقارن اسمين عربياً (أو إنجليزياً) للترتيب من أ إلى ي / A to Z.
 *
 * يتعامل بأمان مع:
 *   - الأسماء الفارغة أو NULL
 *   - الأرقام العربية والإنجليزية
 *   - الفرق بين أ/ا/إ/آ (sensitivity: 'base' يطبّعها)
 */
export function compareArabicNames(a?: string | null, b?: string | null): number {
  const an = (a || '').trim();
  const bn = (b || '').trim();
  if (!an && !bn) return 0;
  if (!an) return 1;   // فارغ في النهاية
  if (!bn) return -1;
  return arabicCollator.compare(an, bn);
}

/**
 * ترتيب array من users (أو أي object بـ fullName) أبجدياً.
 * يُرجع array جديدة (لا يُعدّل الأصلية).
 */
export function sortByFullName<T extends { fullName?: string | null }>(items: T[]): T[] {
  return [...items].sort((a, b) => compareArabicNames(a.fullName, b.fullName));
}

/**
 * ترتيب bأي custom key extractor.
 */
export function sortByName<T>(items: T[], getName: (item: T) => string | null | undefined): T[] {
  return [...items].sort((a, b) => compareArabicNames(getName(a), getName(b)));
}
