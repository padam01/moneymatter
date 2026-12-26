import { toZonedWallClock } from '@common/utils/date';

/**
 * OTP Hungary entry references have been observed as
 * YYYYMMDDHHmm + a bank-generated sequence suffix (e.g. `202612181002003556`).
 * Parse that local wall-clock prefix directly as the transaction timestamp.
 */
export function getOtpEntryReferenceTime({
  entryReference,
  timezone,
}: {
  entryReference: string | undefined;
  timezone: string;
}): Date | null {
  if (!entryReference || !/^\d{13,}$/.test(entryReference)) return null;

  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})\d+$/.exec(entryReference);
  if (!match) return null;

  const [, yearText, monthText, dayText, hourText, minuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);

  const maxYear = new Date().getUTCFullYear() + 1;
  if (year < 2000 || year > maxYear || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    return null;
  }

  const wallClockMs = Date.UTC(year, month - 1, day, hour, minute);
  const checkDate = new Date(wallClockMs);
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    return null;
  }

  // Convert the bank's local wall-clock timestamp to an absolute instant.
  // Iterating the observed timezone offset handles standard and daylight time.
  let instantMs = wallClockMs;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const observedWallClock = toZonedWallClock({ date: new Date(instantMs), timezone });
    instantMs += wallClockMs - observedWallClock.getTime();
  }

  const result = new Date(instantMs);
  const converted = toZonedWallClock({ date: result, timezone });
  if (converted.getTime() !== wallClockMs) return null;

  return result;
}
