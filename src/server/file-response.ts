import { open, stat, type FileHandle } from 'node:fs/promises';
import { hasErrorCode, HttpError } from './errors.ts';

const CHUNK_BYTES = 256 * 1024;

export interface ByteRange {
  start: number;
  /** Inclusive. */
  end: number;
}

/**
 * Parses a Range header. Undefined: send the whole file (no header, or a form
 * that may be ignored). Null: the range lies outside the file.
 */
export function parseRange(header: string | null, size: number): ByteRange | null | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  if (!match || (match[1] === '' && match[2] === '')) return undefined;
  const [first, last] = [match[1]!, match[2]!];
  if (first === '') {
    const length = Number(last);
    return length === 0 || size === 0 ? null : { start: Math.max(0, size - length), end: size - 1 };
  }
  const start = Number(first);
  const end = last === '' ? size - 1 : Math.min(Number(last), size - 1);
  if (last !== '' && Number(last) < start) return undefined;
  return start >= size ? null : { start, end };
}

/** Opens the file on first read and closes it when the reader stops early. */
function streamFile(file: string, { start, end }: ByteRange): ReadableStream<Uint8Array> {
  let handle: FileHandle | null = null;
  let position = start;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        handle ??= await open(file, 'r');
        const buffer = new Uint8Array(Math.min(CHUNK_BYTES, end + 1 - position));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
        position += bytesRead;
        if (bytesRead > 0) controller.enqueue(buffer.subarray(0, bytesRead));
        if (position > end || bytesRead === 0) {
          await handle.close();
          handle = null;
          if (position > end) controller.close();
          else controller.error(new Error(`${file} is shorter than expected`));
        }
      },
      async cancel() {
        await handle?.close();
      },
    },
    { highWaterMark: 0 },
  );
}

interface FileResponseOptions {
  contentType: string;
  /** The content at this address never changes. */
  immutable?: boolean;
  /** Ask the browser to save the file under this name. */
  downloadName?: string;
}

/** Serves a file with range support, which browsers need for seeking in media. */
export async function fileResponse(
  request: Request,
  file: string,
  { contentType, immutable = false, downloadName }: FileResponseOptions,
): Promise<Response> {
  let info;
  try {
    info = await stat(file);
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) throw new HttpError(404, 'not_found', 'Dosya bulunamadı.');
    throw error;
  }
  const etag = `"${info.size.toString(36)}-${Math.trunc(info.mtimeMs).toString(36)}"`;
  const headers = new Headers({
    'Accept-Ranges': 'bytes',
    'Cache-Control': immutable ? 'private, max-age=31536000, immutable' : 'private, no-cache',
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    ETag: etag,
  });
  if (downloadName !== undefined) headers.set('Content-Disposition', attachment(downloadName));
  if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });

  const ifRange = request.headers.get('if-range');
  const range =
    ifRange === null || ifRange === etag ? parseRange(request.headers.get('range'), info.size) : undefined;
  if (range === null) {
    headers.set('Content-Range', `bytes */${info.size}`);
    return new Response(null, { status: 416, headers });
  }
  const { start, end } = range ?? { start: 0, end: info.size - 1 };
  headers.set('Content-Length', String(end - start + 1));
  if (range) headers.set('Content-Range', `bytes ${start}-${end}/${info.size}`);
  const body = info.size === 0 || request.method === 'HEAD' ? null : streamFile(file, { start, end });
  return new Response(body, { status: range ? 206 : 200, headers });
}

/** RFC 6266: an ASCII name for old clients and the real one, Turkish letters included. */
function attachment(name: string): string {
  const ascii = name.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
