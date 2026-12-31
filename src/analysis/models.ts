import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, rm, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import tar from 'tar-stream';
import unbzip2 from 'unbzip2-stream';
import type { Transcriber } from '../core/analysis.ts';
import { createId } from '../core/ids.ts';
import { putInPlace } from '../server/files.ts';

/**
 * Open models that run on this machine. They are too large for the repository,
 * so each is fetched once, when it is first needed, and checked against the
 * checksum written down here.
 */

export type ModelName = 'events' | 'words' | `whisper-${Transcriber}`;

export interface ModelSource {
  /** Below the address of the releases. */
  path: string;
  sha256: string;
  /** Size of the download. */
  bytes: number;
  /** Size on disk. */
  unpacked: number;
  /** Files to keep from the archive, by the name they get. */
  files: Record<string, string>;
}

const whisper = (size: Transcriber, sha256: string, bytes: number, unpacked: number): ModelSource => ({
  path: `asr-models/sherpa-onnx-whisper-${size}.tar.bz2`,
  sha256,
  bytes,
  unpacked,
  files: {
    'encoder.onnx': `${size}-encoder.int8.onnx`,
    'decoder.onnx': `${size}-decoder.int8.onnx`,
    'tokens.txt': `${size}-tokens.txt`,
  },
});

const MODELS: Record<ModelName, ModelSource> = {
  events: {
    path: 'audio-tagging-models/sherpa-onnx-ced-tiny-audio-tagging-2024-04-19.tar.bz2',
    sha256: '84baf315b57d61aa69480c4fee878dab54cbc7be3e877db334e65d8b087e23c3',
    bytes: 28_531_989,
    unpacked: 6_148_092,
    files: { 'model.onnx': 'model.int8.onnx', 'labels.csv': 'class_labels_indices.csv' },
  },
  words: {
    path: 'asr-models/sherpa-onnx-omnilingual-asr-1600-languages-300M-ctc-v2-int8-2026-02-05.tar.bz2',
    sha256: '951b32409aade32bd525310bb39e9666773ba3fc611a39e817f620936d76c631',
    bytes: 292_313_120,
    unpacked: 365_932_083,
    files: { 'model.onnx': 'model.int8.onnx', 'tokens.txt': 'tokens.txt' },
  },
  'whisper-turbo': whisper(
    'turbo',
    'b11acbbcd660b44a8e0df33724feb5aaa709cf65668f2823d59f656312544f22',
    563_790_207,
    1_036_613_791,
  ),
  'whisper-small': whisper(
    'small',
    '486a46afbb7ba798507190ffe02fea2dd726049af212e774537efac6afb210a6',
    639_387_718,
    375_485_327,
  ),
  'whisper-base': whisper(
    'base',
    '911b2083efd7c0dca2ac3b358b75222660dc09fb716d64fbfc417ba6c99ff3de',
    207_557_382,
    160_609_290,
  ),
};

const RELEASES = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
/** Seconds to wait before each new attempt. */
const PAUSES = [1, 2, 4, 8];
const IDLE_MS = 45_000;

/** Something about a model that the person running the server can fix. The message is in their language. */
export class ModelError extends Error {}

/** The server said no, and will say the same the next time. */
class RefusedError extends Error {}

export interface ModelOptions {
  /** Folder that holds all models. */
  directory: string;
  signal: AbortSignal;
  onProgress?: (fraction: number) => void;
  /** Where the models come from. Tests bring small ones. */
  sources?: Record<string, ModelSource>;
}

/** Path of a file of a model that has been fetched. */
export const modelFile = (directory: string, name: ModelName, file = 'model.onnx') => path.join(directory, name, file);

export async function hasModel(directory: string, name: string): Promise<boolean> {
  return stat(path.join(directory, name)).then(
    (entry) => entry.isDirectory(),
    () => false,
  );
}

/** Fetches the models that are not there yet, one after the other. */
export async function fetchModels(
  names: ModelName[],
  { directory, signal, onProgress, sources = MODELS }: ModelOptions,
): Promise<void> {
  const missing: Array<[string, ModelSource]> = [];
  for (const name of names) if (!(await hasModel(directory, name))) missing.push([name, sources[name]!]);
  const total = missing.reduce((sum, [, { bytes }]) => sum + bytes, 0);
  let done = 0;
  for (const [name, source] of missing) {
    await fetchModel(name, source, directory, signal, (received) => onProgress?.((done + received) / total));
    done += source.bytes;
  }
}

async function fetchModel(
  name: string,
  source: ModelSource,
  directory: string,
  signal: AbortSignal,
  onBytes: (received: number) => void,
): Promise<void> {
  await mkdir(directory, { recursive: true });
  const disk = await statfs(directory);
  if (disk.bavail * disk.bsize < source.bytes + source.unpacked) {
    const needed = Math.ceil((source.bytes + source.unpacked) / 1e6);
    throw new ModelError(`Konuşma tanıma modeli için sunucuda yeterli yer yok, ${needed} MB gerekiyor.`);
  }
  const partial = path.join(directory, `${name}.part`);
  await download(source, partial, signal, onBytes);

  const unpacked = path.join(directory, `${name}.${createId(8)}.tmp`);
  await mkdir(unpacked);
  try {
    await unpack(partial, unpacked, source.files, signal);
    await putInPlace(unpacked, path.join(directory, name));
  } finally {
    await rm(unpacked, { recursive: true, force: true });
  }
  await rm(partial, { force: true });
}

/** Goes on where an earlier download stopped. */
async function download(source: ModelSource, partial: string, signal: AbortSignal, onBytes: (received: number) => void): Promise<void> {
  const url = `${process.env.MODEL_DOWNLOAD_URL || RELEASES}/${source.path}`;
  let problem: unknown;
  for (const pause of [0, ...PAUSES]) {
    await sleep(1000 * pause, undefined, { signal });
    try {
      await receive(url, source.bytes, partial, signal, onBytes);
      const hash = createHash('sha256');
      await pipeline(createReadStream(partial), hash, { signal });
      if (hash.digest('hex') === source.sha256) return;
      problem = new Error(`${url} does not match its checksum`);
      await rm(partial, { force: true });
    } catch (error) {
      signal.throwIfAborted();
      problem = error;
      if (error instanceof RefusedError) break;
    }
  }
  console.warn('Could not fetch a model:', problem);
  throw new ModelError('Konuşma tanıma modeli indirilemedi. Sunucunun github.com adresine erişimi olmalı.');
}

async function receive(url: string, size: number, partial: string, signal: AbortSignal, onBytes: (received: number) => void): Promise<void> {
  const handle = await open(partial, 'a+');
  const idle = new AbortController();
  const timer = setTimeout(() => idle.abort(new Error('no data from the server')), IDLE_MS);
  try {
    let position = (await handle.stat()).size;
    if (position > size) {
      await handle.truncate(0);
      position = 0;
    }
    onBytes(position);
    if (position === size) return;
    const response = await fetch(url, {
      headers: position > 0 ? { Range: `bytes=${position}-` } : {},
      signal: AbortSignal.any([signal, idle.signal]),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      const isFinal = response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status);
      throw new (isFinal ? RefusedError : Error)(`${url} answered ${response.status}`);
    }
    if (position > 0 && response.status !== 206) {
      await handle.truncate(0);
      position = 0;
    }
    for await (const chunk of response.body) {
      timer.refresh();
      await handle.appendFile(chunk);
      position += chunk.byteLength;
      onBytes(position);
    }
    if (position !== size) throw new Error(`${url} ended after ${position} of ${size} bytes`);
  } finally {
    clearTimeout(timer);
    await handle.close();
  }
}

/** Takes the wanted files out of an archive, whatever folder they are in. */
async function unpack(archive: string, target: string, files: Record<string, string>, signal: AbortSignal): Promise<void> {
  const names = new Map(Object.entries(files).map(([name, inside]) => [inside, name]));
  const extract = tar.extract();
  extract.on('entry', (header, stream, next) => {
    const name = header.type === 'file' ? names.get(path.posix.basename(header.name)) : undefined;
    if (!name) {
      stream.on('end', next);
      stream.resume();
      return;
    }
    names.delete(path.posix.basename(header.name));
    pipeline(stream, createWriteStream(path.join(target, name))).then(() => next(), next);
  });
  await pipeline(createReadStream(archive), unbzip2(), extract, { signal });
  if (names.size > 0) throw new Error(`${archive} has no ${[...names.keys()].join(', ')}`);
}
