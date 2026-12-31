import { fileAt } from './addresses.ts';

/**
 * Players read a video piece by piece and ask for the pieces they need. A
 * server knows how to answer that, but not every browser does so for files of
 * its own. Players would then read a video of a gigabyte from start to end.
 */
export function givePartsOfFiles(): void {
  const others = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (input, init) => {
    const isRequest = input instanceof Request;
    const file = fileAt(isRequest ? input.url : String(input));
    const headers = new Headers(init?.headers ?? (isRequest ? input.headers : undefined));
    const asked = /^bytes=(\d+)-(\d*)$/.exec(headers.get('Range') ?? '');
    if (!file || !asked) return others(input, init);

    init?.signal?.throwIfAborted();
    const { size, type } = file.blob;
    const from = Number(asked[1]);
    if (from >= size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    const until = asked[2] ? Math.min(size, Number(asked[2]) + 1) : size;
    return new Response(file.blob.slice(from, until), {
      status: 206,
      headers: {
        'Accept-Ranges': 'bytes',
        'Content-Length': String(until - from),
        'Content-Range': `bytes ${from}-${until - 1}/${size}`,
        'Content-Type': type,
      },
    });
  };
}
