import type { Readable } from 'node:stream';
import { startFfmpeg, type Toolchain } from '../server/ffmpeg.ts';

/** Cuts a stream into pieces of the same size. Each piece is only valid until the next one. */
export async function* blocksOf(stream: Readable, size: number): AsyncGenerator<Buffer> {
  const block = Buffer.allocUnsafe(size);
  let filled = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    let position = 0;
    while (position < chunk.length) {
      const count = Math.min(size - filled, chunk.length - position);
      chunk.copy(block, filled, position, position + count);
      filled += count;
      position += count;
      if (filled === size) {
        yield block;
        filled = 0;
      }
    }
  }
}

export interface ReadOptions {
  tools: Toolchain;
  signal: AbortSignal;
}

/**
 * Runs FFmpeg and hands its output on in pieces of the same size, so files of
 * any length pass through without filling the memory.
 */
export async function* decode(args: string[], size: number, { tools, signal }: ReadOptions): AsyncGenerator<Buffer> {
  signal.throwIfAborted();
  const { child, failure } = startFfmpeg(tools, args);
  child.stdin!.end();
  const stop = () => child.kill('SIGKILL');
  signal.addEventListener('abort', stop, { once: true });
  try {
    yield* blocksOf(child.stdout!, size);
    const reason = await failure;
    signal.throwIfAborted();
    if (reason) throw new Error(reason);
  } finally {
    signal.removeEventListener('abort', stop);
    // Does nothing when it has ended already.
    stop();
  }
}
