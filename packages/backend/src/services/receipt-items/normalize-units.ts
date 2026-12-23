import type { BaseProductUnit } from '@bt/shared/types';

interface UnitConversion {
  baseUnit: BaseProductUnit;
  /** Multiplier to convert 1 unit into `baseUnit` (e.g. 1 g = 0.001 kg). */
  factor: number;
}

const UNIT_MAP: Record<string, UnitConversion> = {
  // Mass -> kg (metric + imperial)
  kg: { baseUnit: 'kg', factor: 1 },
  kgs: { baseUnit: 'kg', factor: 1 },
  kilogram: { baseUnit: 'kg', factor: 1 },
  kilogramm: { baseUnit: 'kg', factor: 1 },
  dkg: { baseUnit: 'kg', factor: 0.01 },
  dag: { baseUnit: 'kg', factor: 0.01 },
  g: { baseUnit: 'kg', factor: 0.001 },
  gr: { baseUnit: 'kg', factor: 0.001 },
  gm: { baseUnit: 'kg', factor: 0.001 },
  gram: { baseUnit: 'kg', factor: 0.001 },
  gramm: { baseUnit: 'kg', factor: 0.001 },
  mg: { baseUnit: 'kg', factor: 0.000001 },
  lb: { baseUnit: 'kg', factor: 0.45359237 },
  lbs: { baseUnit: 'kg', factor: 0.45359237 },
  oz: { baseUnit: 'kg', factor: 0.02834952 },

  // Volume -> l (metric + imperial/US)
  l: { baseUnit: 'l', factor: 1 },
  lt: { baseUnit: 'l', factor: 1 },
  ltr: { baseUnit: 'l', factor: 1 },
  liter: { baseUnit: 'l', factor: 1 },
  litre: { baseUnit: 'l', factor: 1 },
  dl: { baseUnit: 'l', factor: 0.1 },
  cl: { baseUnit: 'l', factor: 0.01 },
  ml: { baseUnit: 'l', factor: 0.001 },
  'fl oz': { baseUnit: 'l', factor: 0.02957353 },
  floz: { baseUnit: 'l', factor: 0.02957353 },
  pt: { baseUnit: 'l', factor: 0.47317647 },
  pint: { baseUnit: 'l', factor: 0.47317647 },
  qt: { baseUnit: 'l', factor: 0.94635295 },
  gal: { baseUnit: 'l', factor: 3.78541178 },
  gallon: { baseUnit: 'l', factor: 3.78541178 },

  // Count -> pcs (multilingual)
  pcs: { baseUnit: 'pcs', factor: 1 },
  pc: { baseUnit: 'pcs', factor: 1 },
  piece: { baseUnit: 'pcs', factor: 1 },
  pieces: { baseUnit: 'pcs', factor: 1 },
  ea: { baseUnit: 'pcs', factor: 1 },
  each: { baseUnit: 'pcs', factor: 1 },
  unit: { baseUnit: 'pcs', factor: 1 },
  units: { baseUnit: 'pcs', factor: 1 },
  u: { baseUnit: 'pcs', factor: 1 },
  ud: { baseUnit: 'pcs', factor: 1 },
  un: { baseUnit: 'pcs', factor: 1 },
  x: { baseUnit: 'pcs', factor: 1 },
  db: { baseUnit: 'pcs', factor: 1 },
  st: { baseUnit: 'pcs', factor: 1 },
  stk: { baseUnit: 'pcs', factor: 1 },
  stück: { baseUnit: 'pcs', factor: 1 },
  stuck: { baseUnit: 'pcs', factor: 1 },
  ks: { baseUnit: 'pcs', factor: 1 },
  szt: { baseUnit: 'pcs', factor: 1 },
  cs: { baseUnit: 'pcs', factor: 1 },
  csomag: { baseUnit: 'pcs', factor: 1 },
  tek: { baseUnit: 'pcs', factor: 1 },
  tekercs: { baseUnit: 'pcs', factor: 1 },
  év: { baseUnit: 'pcs', factor: 1 },
  ev: { baseUnit: 'pcs', factor: 1 },
  yr: { baseUnit: 'pcs', factor: 1 },
  year: { baseUnit: 'pcs', factor: 1 },
  years: { baseUnit: 'pcs', factor: 1 },
  pack: { baseUnit: 'pcs', factor: 1 },
  pkg: { baseUnit: 'pcs', factor: 1 },
  pkt: { baseUnit: 'pcs', factor: 1 },
  box: { baseUnit: 'pcs', factor: 1 },
  bag: { baseUnit: 'pcs', factor: 1 },
  can: { baseUnit: 'pcs', factor: 1 },
  bottle: { baseUnit: 'pcs', factor: 1 },
  btl: { baseUnit: 'pcs', factor: 1 },
};

const roundQuantity = ({ value }: { value: number }): number => Number(value.toFixed(6));

const lookupUnit = ({ unit }: { unit: string | null | undefined }): UnitConversion | null => {
  if (!unit) return null;
  const cleaned = unit.trim().toLowerCase().replace(/\.$/, '').replace(/\s+/g, ' ');
  return UNIT_MAP[cleaned] ?? null;
};

const PACKAGE_SIZE_REGEX =
  /(?:^|[\s(/,;-])(?:(\d+)\s*[x×]\s*)?(\d+(?:[.,]\d+)?)\s*(kg|dkg|dag|g|gr|mg|l|lt|ltr|dl|cl|ml|lb|lbs|oz)(?=$|[\s)/,;.-])/i;

/**
 * Extracts a per-item package size from raw receipt text such as "Tejföl 450g",
 * "Tej 1,5 l", or multipacks like "Sör 6x0,5l". Ignores percentages and bare numbers.
 */
export function extractPackageSizeFromName({
  rawName,
}: {
  rawName: string | null | undefined;
}): { packageSize: number; packageUnit: string } | null {
  if (!rawName) return null;
  const match = rawName.match(PACKAGE_SIZE_REGEX);
  if (!match) return null;

  const multiplierRaw = match[1] ? Number(match[1]) : 1;
  const sizeRaw = Number((match[2] ?? '').replace(',', '.'));
  const unitRaw = (match[3] ?? '').toLowerCase();

  if (!Number.isFinite(multiplierRaw) || multiplierRaw <= 0 || !Number.isFinite(sizeRaw) || sizeRaw <= 0) {
    return null;
  }
  if (!lookupUnit({ unit: unitRaw })) {
    return null;
  }

  return {
    packageSize: Number((multiplierRaw * sizeRaw).toFixed(4)),
    packageUnit: unitRaw,
  };
}

/**
 * Normalizes a receipt item's quantity using explicit unit/package size first,
 * falling back to extracting package size from `rawName` when the unit is empty or count-based.
 */
export function normalizeReceiptItemQuantity({
  quantity,
  unit,
  packageSize,
  packageUnit,
  rawName,
}: {
  quantity: number;
  unit: string | null | undefined;
  packageSize?: number | null;
  packageUnit?: string | null;
  rawName?: string | null;
}): {
  normalizedQuantity: number | null;
  normalizedUnit: BaseProductUnit | null;
} {
  const explicit = normalizeQuantityAndUnit({ quantity, unit, packageSize, packageUnit });
  if (explicit.normalizedUnit && explicit.normalizedUnit !== 'pcs') {
    return explicit;
  }

  if (!packageSize && !packageUnit && rawName) {
    const parsed = extractPackageSizeFromName({ rawName });
    if (parsed) {
      const fromName = normalizeQuantityAndUnit({
        quantity,
        unit,
        packageSize: parsed.packageSize,
        packageUnit: parsed.packageUnit,
      });
      if (fromName.normalizedUnit && fromName.normalizedUnit !== 'pcs') {
        return fromName;
      }
    }
  }

  return explicit;
}

/**
 * Converts a line item's quantity (and optional package size like "500 g") into
 * a comparable base unit (`kg`, `l`, or `db`).
 */
export function normalizeQuantityAndUnit({
  quantity,
  unit,
  packageSize,
  packageUnit,
}: {
  quantity: number;
  unit: string | null | undefined;
  packageSize?: number | null;
  packageUnit?: string | null;
}): {
  normalizedQuantity: number | null;
  normalizedUnit: BaseProductUnit | null;
} {
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return { normalizedQuantity: null, normalizedUnit: null };
  }

  const lineConversion = lookupUnit({ unit });
  const packageConversion = lookupUnit({ unit: packageUnit });

  // E.g. 2 db × 500 g -> 1 kg (prefer mass/volume package size over bare piece count)
  if (
    packageSize &&
    Number.isFinite(packageSize) &&
    packageSize > 0 &&
    packageConversion &&
    packageConversion.baseUnit !== 'pcs' &&
    (!lineConversion || lineConversion.baseUnit === 'pcs')
  ) {
    return {
      normalizedQuantity: roundQuantity({ value: quantity * packageSize * packageConversion.factor }),
      normalizedUnit: packageConversion.baseUnit,
    };
  }

  if (lineConversion) {
    return {
      normalizedQuantity: roundQuantity({ value: quantity * lineConversion.factor }),
      normalizedUnit: lineConversion.baseUnit,
    };
  }

  return { normalizedQuantity: null, normalizedUnit: null };
}