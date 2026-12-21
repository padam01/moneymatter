const COUNT_UNIT_ALIASES = new Set([
  'db',
  'pcs',
  'pc',
  'piece',
  'pieces',
  'ea',
  'each',
  'unit',
  'units',
  'u',
  'ud',
  'un',
  'st',
  'stk',
  'stück',
  'stuck',
  'ks',
  'szt',
  'шт',
]);

/** Returns the canonical count unit `'pcs'` for localized aliases such as `'db'` or `'шт'`. */
export const normalizeDisplayUnitKey = (unit: string | null | undefined): string => {
  if (!unit) return '';
  const cleaned = unit.trim().toLowerCase().replace(/\.$/, '');
  if (COUNT_UNIT_ALIASES.has(cleaned)) return 'pcs';
  return cleaned;
};

/** Formats a product or receipt-line unit through i18n so count units never mix `pcs` and `db`. */
export const formatProductUnit = (unit: string | null | undefined, t: (key: string) => string): string => {
  const key = normalizeDisplayUnitKey(unit);
  if (!key) return '';
  if (key === 'pcs') return t('analytics.receiptItems.units.pcs');
  if (key === 'kg') return t('analytics.receiptItems.units.kg');
  if (key === 'l') return t('analytics.receiptItems.units.l');
  return unit!.trim();
};
