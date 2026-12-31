/** What the app needs of Node's `crypto`. What browsers have themselves cannot be used without waiting for it. */

/** The first 64 primes have cube roots whose fractions are these constants. */
const K = fractionsOf(64, Math.cbrt);
/** The same with the square roots of the first eight. */
const START = fractionsOf(8, Math.sqrt);

function fractionsOf(count: number, root: (prime: number) => number): Uint32Array {
  const values: number[] = [];
  for (let candidate = 2; values.length < count; candidate += 1) {
    let isPrime = true;
    for (let divisor = 2; divisor * divisor <= candidate; divisor += 1) if (candidate % divisor === 0) isPrime = false;
    if (isPrime) values.push((root(candidate) % 1) * 2 ** 32);
  }
  return Uint32Array.from(values, Math.floor);
}

function sha256(message: Uint8Array): Uint8Array {
  const padded = new Uint8Array(((message.length + 8) >> 6) * 64 + 64);
  padded.set(message);
  padded[message.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(message.length / 2 ** 29));
  view.setUint32(padded.length - 4, message.length << 3);

  const hash = START.slice();
  const words = new Uint32Array(64);
  const turn = (value: number, bits: number) => (value >>> bits) | (value << (32 - bits));
  for (let block = 0; block < padded.length; block += 64) {
    for (let index = 0; index < 16; index += 1) words[index] = view.getUint32(block + index * 4);
    for (let index = 16; index < 64; index += 1) {
      const [a, b] = [words[index - 15]!, words[index - 2]!];
      const s0 = turn(a, 7) ^ turn(a, 18) ^ (a >>> 3);
      const s1 = turn(b, 17) ^ turn(b, 19) ^ (b >>> 10);
      words[index] = words[index - 16]! + s0 + words[index - 7]! + s1;
    }
    let [a, b, c, d, e, f, g, h] = hash as unknown as [number, number, number, number, number, number, number, number];
    for (let index = 0; index < 64; index += 1) {
      const s1 = turn(e, 6) ^ turn(e, 11) ^ turn(e, 25);
      const first = (h + s1 + ((e & f) ^ (~e & g)) + K[index]! + words[index]!) | 0;
      const s0 = turn(a, 2) ^ turn(a, 13) ^ turn(a, 22);
      const second = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      [h, g, f, e, d, c, b, a] = [g, f, e, (d + first) | 0, c, b, a, (first + second) | 0];
    }
    [a, b, c, d, e, f, g, h].forEach((value, index) => {
      hash[index] = hash[index]! + value;
    });
  }
  const result = new DataView(new ArrayBuffer(32));
  hash.forEach((value, index) => result.setUint32(index * 4, value));
  return new Uint8Array(result.buffer);
}

class Hash {
  readonly #parts: Uint8Array[] = [];

  update(data: string | Uint8Array): this {
    this.#parts.push(typeof data === 'string' ? new TextEncoder().encode(data) : data.slice());
    return this;
  }

  digest(_encoding: 'hex'): string {
    const message = new Uint8Array(this.#parts.reduce((length, part) => length + part.length, 0));
    let at = 0;
    for (const part of this.#parts) {
      message.set(part, at);
      at += part.length;
    }
    return Array.from(sha256(message), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
}

export function createHash(_name: 'sha256'): Hash {
  return new Hash();
}
