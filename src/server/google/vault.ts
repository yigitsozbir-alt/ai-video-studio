import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { config } from '../config.ts';
import { hasErrorCode } from '../errors.ts';
import { paths } from '../paths.ts';

/**
 * Encrypts what must not be readable from a stolen disk or backup, with
 * AES-256-GCM. The key comes from TOKEN_SECRET. Without that setting a random
 * key is kept in the data folder, readable only by the user running the server.
 */

const IV_BYTES = 12;
const TAG_BYTES = 16;

async function secret(): Promise<Buffer> {
  if (config.tokenSecret !== null) return Buffer.from(config.tokenSecret);
  const file = paths.secretKey();
  await mkdir(config.dataDir, { recursive: true });
  try {
    await writeFile(file, randomBytes(32), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (!hasErrorCode(error, 'EEXIST')) throw error;
  }
  return readFile(file);
}

async function encryptionKey(): Promise<Buffer> {
  return Buffer.from(hkdfSync('sha256', await secret(), 'ai-video-studio', 'google-tokens', 32));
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
