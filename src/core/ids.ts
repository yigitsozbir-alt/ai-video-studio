const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/**
 * Random id for projects, tracks, clips, assets and jobs.
 * Uses getRandomValues rather than randomUUID, because the latter does not
 * exist on plain http origins such as a phone opening the app over the LAN.
 */
export function createId(length = 16): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (byte) => ALPHABET[byte % ALPHABET.length]).join('');
}
