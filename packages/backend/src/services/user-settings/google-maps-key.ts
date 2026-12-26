import { decryptToken, encryptToken } from '@common/utils/encryption';
import { logger } from '@js/utils/logger';
import UserSettings from '@models/user-settings.model';

const ENCRYPTED_PREFIX = 'enc:v1:';

/**
 * Encrypts a Google Maps API key using the repo's AES-256-GCM helper and tags it
 * with a versioned prefix so legacy plaintext values can still be detected.
 */
export function encryptGoogleMapsApiKey(plain: string): string {
  if (plain.startsWith(ENCRYPTED_PREFIX)) return plain;
  return `${ENCRYPTED_PREFIX}${encryptToken(plain)}`;
}

/**
 * Decrypts a stored Google Maps API key. Returns `null` for empty/missing values and
 * falls back to returning the value as-is when it lacks the encryption prefix.
 */
export function decryptGoogleMapsApiKey(stored: string | null | undefined): string | null {
  if (!stored) return null;
  if (!stored.startsWith(ENCRYPTED_PREFIX)) return stored;
  try {
    return decryptToken(stored.slice(ENCRYPTED_PREFIX.length));
  } catch (error) {
    logger.warn('Failed to decrypt Google Maps API key', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** Reads and decrypts the user's stored Google Maps API key directly from UserSettings. */
export async function getStoredGoogleMapsApiKey({ userId }: { userId: number }): Promise<string | null> {
  const row = await UserSettings.findOne({ where: { userId }, attributes: ['settings'] });
  return decryptGoogleMapsApiKey(row?.settings?.googleMapsApiKey)?.trim() || null;
}
