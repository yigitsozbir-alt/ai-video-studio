import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pipeline } from 'node:stream';
import { parseRange } from '../core/range.ts';

export interface MediaServer {
  /** Address of a file, which must be one of the files given at the start. */
  url: (file: string) => string;
  close: () => Promise<void>;
}

/**
 * Serves the source files to the rendering browser, on this machine only.
 * Addresses contain a random token, so no other page can guess them.
 */
export async function startMediaServer(files: string[]): Promise<MediaServer> {
  const token = randomBytes(16).toString('hex');
  const routes = new Map(files.map((file, index) => [`/${token}/${index}`, file]));
  const paths = new Map(Array.from(routes, ([route, file]) => [file, route]));

  const server = createServer(async (request, response) => {
    const file = routes.get(request.url ?? '');
    const headers = {
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Range',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
      'Cache-Control': 'no-store',
    };
    if (!file) return response.writeHead(404, headers).end();
    if (request.method === 'OPTIONS') return response.writeHead(204, headers).end();
    try {
      const { size } = await stat(file);
      const range = parseRange(request.headers.range ?? null, size);
      if (range === null) return response.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}` }).end();
      const { start, end } = range ?? { start: 0, end: size - 1 };
      response.writeHead(range ? 206 : 200, {
        ...headers,
        'Content-Length': end - start + 1,
        ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
      });
      if (request.method === 'HEAD') return response.end();
      // The browser drops connections when it has read enough, which is not an error.
      pipeline(createReadStream(file, { start, end }), response, () => {});
    } catch (error) {
      console.error(`Could not serve ${file}:`, error);
      response.destroy();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: (file) => `http://127.0.0.1:${port}${paths.get(file)}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
