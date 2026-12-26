import { type SettingsSchema, type StoredAiSettings, type StoredConnection } from '@models/user-settings.model';
import omit from 'lodash/omit';

type RedactedAiSettings = Omit<StoredAiSettings, 'connections'> & {
  connections?: Omit<StoredConnection, 'keyEncrypted'>[];
};

/** Settings without any stored ciphertext, the shape the settings endpoints return. */
export type RedactedSettingsSchema = Omit<SettingsSchema, 'ai' | 'googleMapsApiKey'> & {
  ai?: RedactedAiSettings;
  hasGoogleMapsApiKey: boolean;
};

/**
 * Drops the encrypted key material before settings leave the server. The ciphertext is only
 * ever decrypted server-side when dialling a provider, so no response needs to carry it.
 * Stored settings are untouched.
 */
export const redactKeyMaterial = ({ settings }: { settings: SettingsSchema }): RedactedSettingsSchema => {
  const { ai, googleMapsApiKey, ...rest } = settings;
  const hasGoogleMapsApiKey = Boolean(googleMapsApiKey);

  if (!ai) return { ...rest, hasGoogleMapsApiKey };

  return {
    ...rest,
    hasGoogleMapsApiKey,
    ai: {
      ...omit(ai, 'connections', 'apiKeys', 'customEndpoints'),
      ...(ai.connections
        ? { connections: ai.connections.map((connection) => omit(connection, ['keyEncrypted'])) }
        : {}),
    },
  };
};
