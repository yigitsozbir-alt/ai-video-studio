import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { config } from '../config.ts';
import { hasErrorCode } from '../errors.ts';
import { writeInPlace } from '../files.ts';
import { withLock } from '../lock.ts';
import { paths } from '../paths.ts';

/**
 * Encrypts what must not be readable from a copy of the data folder, with
 * AES-256-GCM. The key comes from TOKEN_SECRET. Without that setting it is made
 * of a random part in the data folder and of the client secret from Google,
 * which only the settings of the server hold.
 */

const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

async function secret(): Promise<Buffer> {
  if (config.tokenSecret !== null) return Buffer.from(config.tokenSecret);
  return Buffer.concat([await randomPart(), Buffer.from(config.googleClient?.secret ?? '')]);
}

/** Made when it is first needed, and kept from then on. */
function randomPart(): Promise<Buffer> {
  return withLock('secret-key', async () => {
    const file = paths.secretKey();
    const known = await readFile(file).catch((error: unknown) => {
      if (hasErrorCode(error, 'ENOENT')) return null;
      throw error;
    });
    if (known?.length === KEY_BYTES) return known;
    const made = randomBytes(KEY_BYTES);
    await mkdir(config.dataDir, { recursive: true });
    await writeInPlace(file, made, 0o600);
    return made;
  });
}

async function encryptionKey(): Promise<Buffer> {
  return Buffer.from(hkdfSync('sha256', await secret(), 'ai-video-studio', 'google-tokens', KEY_BYTES));
}

/** `context` names the place the value belongs to. A sealed value moved elsewhere does not open. */
export async function seal(value: unknown, context: string): Promise<string> {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', await encryptionKey(), iv).setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
}

/** Null when the value was changed, belongs elsewhere or was sealed with another key. */
export async function unseal<T>(sealed: string, context: string): Promise<T | null> {
  const bytes = Buffer.from(sealed, 'base64url');
  if (bytes.length <= IV_BYTES + TAG_BYTES) return null;
  const decipher = createDecipheriv('aes-256-gcm', await encryptionKey(), bytes.subarray(0, IV_BYTES), {
    authTagLength: TAG_BYTES,
  })
    .setAAD(Buffer.from(context))
    .setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  try {
    const data = Buffer.concat([decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
    return JSON.parse(data.toString()) as T;
  } catch {
    return null;
  }
}
