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

/** The same id for the same name, for things that are made anew again and again. */
export function stableId(name: string): string {
  let [a, b] = [0xdeadbeef, 0x41c6ce57];
  for (const character of name) {
    const code = character.codePointAt(0)!;
    a = Math.imul(a ^ code, 2_654_435_761);
    b = Math.imul(b ^ code, 1_597_334_677);
  }
  a = Math.imul(a ^ (a >>> 16), 2_246_822_507) ^ Math.imul(b ^ (b >>> 13), 3_266_489_909);
  b = Math.imul(b ^ (b >>> 16), 2_246_822_507) ^ Math.imul(a ^ (a >>> 13), 3_266_489_909);
  const text = (value: number) => (value >>> 0).toString(36).padStart(7, '0');
  return `ai${text(a)}${text(b)}`;
}
