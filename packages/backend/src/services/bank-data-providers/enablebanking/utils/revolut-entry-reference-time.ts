import { toUtcDateString, toZonedDateString } from '@common/utils/date';

import type { EnableBankingTransaction } from '../types';
import { getOtpEntryReferenceTime } from './otp-entry-reference-time';

/**
 * Revolut entry references use a custom UUID format (`xxxxxxxx-xxxx-axxx-[89ab]xxx-xxxxxxxxxxxx`)
 * whose first 8 hex characters encode the 32-bit Unix timestamp in seconds.
 * Require the `a` version nibble and RFC-4122 variant bits so unrelated UUIDv4s are ignored.
 */
const REVOLUT_ENTRY_REFERENCE_RE = /^([0-9a-f]{8})-[0-9a-f]{4}-a[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MIN_REVOLUT_EPOCH_SECONDS = Date.UTC(2015, 0, 1) / 1000;
const OTP_TIMEZONE = 'Europe/Budapest';

export function getRevolutEntryReferenceTime({
  entryReference,
}: {
  entryReference: string | undefined;
}): Date | null {
  if (!entryReference) return null;

  const match = REVOLUT_ENTRY_REFERENCE_RE.exec(entryReference.trim());
  if (!match) return null;

  const epochSeconds = Number.parseInt(match[1]!, 16);
  const maxEpochSeconds = Math.floor(Date.now() / 1000) + 86400 * 365;
  if (!Number.isFinite(epochSeconds) || epochSeconds < MIN_REVOLUT_EPOCH_SECONDS || epochSeconds > maxEpochSeconds) {
    return null;
  }

  return new Date(epochSeconds * 1000);
}

/**
 * Resolve an exact purchase timestamp from a provider-specific `entry_reference` format
 * when it passes the bank's calendar-day consistency check.
 */
export function resolveInferredEntryReferenceTime({
  entryReference,
  rawTransaction,
  isOtpHungary,
  isRevolut,
}: {
  entryReference: string | undefined;
  rawTransaction: Pick<EnableBankingTransaction, 'transaction_date' | 'booking_date'>;
  isOtpHungary: boolean;
  isRevolut: boolean;
}): Date | null {
  if (isOtpHungary) {
    const inferred = getOtpEntryReferenceTime({ entryReference, timezone: OTP_TIMEZONE });
    if (!inferred) return null;
    if (
      rawTransaction.transaction_date &&
      toZonedDateString({ date: inferred, timezone: OTP_TIMEZONE }) !== rawTransaction.transaction_date
    ) {
      return null;
    }
    return inferred;
  }

  if (isRevolut) {
    const inferred = getRevolutEntryReferenceTime({ entryReference });
    if (!inferred) return null;
    const expectedDay = rawTransaction.transaction_date || rawTransaction.booking_date;
    if (expectedDay && toUtcDateString(inferred) !== expectedDay) {
      return null;
    }
    return inferred;
  }

  return null;
}
