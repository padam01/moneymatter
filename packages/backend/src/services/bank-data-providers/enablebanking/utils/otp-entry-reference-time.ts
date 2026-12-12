import { toZonedWallClock } from '@common/utils/date';

/**
 * OTP card-purchase entry references have been observed as
 * YYYYMMDDHHmm + a bank-generated suffix. Treat that prefix as transaction
 * time only when its date is independently confirmed by the remittance note.
 */
export function getOtpEntryReferenceTime({
  entryReference,
  note,
  timezone,
}: {
  entryReference: string | undefined;
  note: string;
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

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;

  const datePrefix = `${yearText}${monthText}${dayText}`;
  const noteHasSameDate = [...note.matchAll(/(?:^|\D)(\d{4})[.]?(\d{2})[.]?(\d{2})(?=\D|$)/g)].some(
    (dateMatch) => dateMatch.slice(1).join('') === datePrefix,
  );
  if (!noteHasSameDate) return null;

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
