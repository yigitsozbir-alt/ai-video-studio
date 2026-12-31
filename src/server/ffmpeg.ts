import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { constants, setPriority } from 'node:os';
import path from 'node:path';
import { config } from './config.ts';
import { singleton } from './singleton.ts';

export interface Toolchain {
  name: 'custom' | 'bundled' | 'system';
  ffmpeg: string;
  ffprobe: string;
  env: NodeJS.ProcessEnv;
}

/**
 * Remotion ships an FFmpeg build for every platform it supports. Using it first
 * means nothing has to be installed and results are the same on every machine.
 */
function bundledToolchain(): Toolchain | null {
  const { platform, arch } = process;
  const names =
    platform === 'linux'
      ? [`linux-${arch}-gnu`, `linux-${arch}-musl`]
      : platform === 'win32'
        ? [`win32-${arch}-msvc`]
        : [`${platform}-${arch}`];
  const load = createRequire(path.join(process.cwd(), 'package.json'));
  for (const name of names) {
    try {
      const { dir } = load(/* turbopackIgnore: true */ `@remotion/compositor-${name}`) as { dir: string };
      const suffix = platform === 'win32' ? '.exe' : '';
      return {
        name: 'bundled',
        ffmpeg: path.join(dir, `ffmpeg${suffix}`),
        ffprobe: path.join(dir, `ffprobe${suffix}`),
        // The binaries load their shared libraries from their own folder.
        env: { ...process.env, LD_LIBRARY_PATH: dir, DYLD_LIBRARY_PATH: dir },
      };
    } catch {
      // Not the build for this machine.
    }
  }
  return null;
}

async function findToolchains(): Promise<Toolchain[]> {
  if (config.ffmpegPath && config.ffprobePath) {
    return [{ name: 'custom', ffmpeg: config.ffmpegPath, ffprobe: config.ffprobePath, env: process.env }];
  }
  const candidates: Array<Toolchain | null> = [
    bundledToolchain(),
    { name: 'system', ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', env: process.env },
  ];
  const usable: Toolchain[] = [];
  for (const tools of candidates) {
    if (!tools) continue;
    try {
      await run(tools.ffmpeg, ['-version'], { env: tools.env });
      await run(tools.ffprobe, ['-version'], { env: tools.env });
      usable.push(tools);
    } catch {
      // Missing or built for another system.
    }
  }
  return usable;
}

/** Usable FFmpeg installations, preferred one first. */
export function toolchains(): Promise<Toolchain[]> {
  return singleton('toolchains', findToolchains);
}

interface RunOptions {
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  onOutput?: (chunk: Buffer) => void;
  /** Yield the processor to the web server. */
  background?: boolean;
}

/** Runs a program without a shell and resolves with its output. It is always over afterwards, also when it was stopped. */
function run(command: string, args: string[], options: RunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: options.env,
      signal: options.signal,
      // FFmpeg goes on after gentler signals, and would write into the files of whatever comes next.
      killSignal: 'SIGKILL',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const output: Buffer[] = [];
    let errors = '';
    child.stdout.on('data', (chunk: Buffer) => {
      if (options.onOutput) options.onOutput(chunk);
      else output.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      errors = (errors + chunk.toString()).slice(-4000);
    });
    let problem: Error | undefined;
    child.on('error', (error) => {
      problem = error;
      // What never started does not end either.
      if (child.pid === undefined) reject(error);
    });
    child.on('close', (code, signal) => {
      if (problem) reject(problem);
      else if (code === 0) resolve(Buffer.concat(output).toString());
      else reject(new Error(`${path.basename(command)} exited with ${code ?? signal}: ${errors.trim()}`));
    });
    if (options.background && child.pid !== undefined) {
      try {
        setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        // Not permitted everywhere, and only an optimisation.
      }
    }
  });
}

/**
 * Starts FFmpeg with open pipes, for files this server made itself. `failure`
 * resolves when it ends: to null, or to the reason why it failed.
 */
export function startFfmpeg(tools: Toolchain, args: string[]): { child: ChildProcess; failure: Promise<string | null> } {
  const child = spawn(tools.ffmpeg, ['-hide_banner', '-nostats', '-loglevel', 'error', '-y', ...args], {
    env: tools.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let errors = '';
  child.stderr.on('data', (chunk: Buffer) => {
    errors = (errors + chunk.toString()).slice(-4000);
  });
  const failure = new Promise<string | null>((resolve) => {
    child.on('error', (error) => resolve(`${tools.ffmpeg}: ${error.message}`));
    child.on('close', (code, signal) => {
      resolve(code === 0 ? null : `ffmpeg exited with ${code ?? signal}: ${errors.trim()}`);
    });
  });
  return { child, failure };
}

/**
 * Uploads are untrusted. Playlist formats can point FFmpeg at other files or at
 * the network, so only containers that hold their own data may be opened.
 */
const SAFE_INPUT = [
  '-protocol_whitelist',
  'file',
  '-format_whitelist',
  'mov,matroska,avi,mpegts,mpeg,flv,asf,ogg,wav,w64,aiff,mp3,aac,flac,caf,amr,ac3,eac3,gif',
];

export interface ProbeStream {
  index: number;
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  sample_aspect_ratio?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  time_base?: string;
  channels?: number;
  duration?: string;
  color_transfer?: string;
  disposition?: { attached_pic?: number; default?: number };
  side_data_list?: Array<{ rotation?: number; displaymatrix?: string }>;
}

/** Streams that make up one picture, as in the photos of iPhones. */
export interface ProbeStreamGroup {
  type?: string;
  disposition?: { default?: number };
  streams: Array<{ index: number }>;
  components?: Array<{
    width: number;
    height: number;
    horizontal_offset: number;
    vertical_offset: number;
    subcomponents: Array<{ stream_index: number; tile_horizontal_offset: number; tile_vertical_offset: number }>;
  }>;
}

export interface ProbeResult {
  streams: ProbeStream[];
  /** Only with the option -show_stream_groups, which FFmpeg knows from version 7.1 on. */
  stream_groups?: ProbeStreamGroup[];
  /** Only with options that ask for them. */
  packets?: Array<{ pts?: number }>;
  format: { format_name?: string; duration?: string; tags?: Record<string, string | undefined> };
}

export async function probe(
  tools: Toolchain,
  file: string,
  signal?: AbortSignal,
  options: string[] = [],
): Promise<ProbeResult> {
  const text = await run(
    tools.ffprobe,
    ['-v', 'error', ...SAFE_INPUT, '-show_format', '-show_streams', ...options, '-of', 'json', file],
    { env: tools.env, signal },
  );
  const result = JSON.parse(text) as Partial<ProbeResult>;
  return { ...result, streams: result.streams ?? [], format: result.format ?? {} };
}

interface FfmpegOptions {
  signal?: AbortSignal;
  /** Options placed before the input. */
  inputOptions?: string[];
  /** Called with the number of seconds written so far. */
  onProgress?: (seconds: number) => void;
  /** Receives stdout, for commands that write to pipe:1. Excludes onProgress. */
  onOutput?: (chunk: Buffer) => void;
}

/** What to call pictures that FFmpeg numbers. It would read a percent sign in the name of a folder as a number, too. */
export const numberedFiles = (directory: string, pattern: string): string => path.join(directory.replaceAll('%', '%%'), pattern);

export async function ffmpeg(
  tools: Toolchain,
  input: string,
  outputs: string[],
  { signal, inputOptions = [], onProgress, onOutput }: FfmpegOptions = {},
): Promise<void> {
  const reportProgress = (chunk: Buffer) => {
    const microseconds = Number(/out_time_us=(\d+)/.exec(chunk.toString())?.[1]);
    if (Number.isFinite(microseconds)) onProgress?.(microseconds / 1_000_000);
  };
  await run(
    tools.ffmpeg,
    [
      ...['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'error', '-y'],
      ...(onProgress ? ['-progress', 'pipe:1'] : []),
      ...SAFE_INPUT,
      ...inputOptions,
      ...['-i', input],
      ...outputs,
    ],
    { env: tools.env, signal, background: true, onOutput: onOutput ?? reportProgress },
  );
}
