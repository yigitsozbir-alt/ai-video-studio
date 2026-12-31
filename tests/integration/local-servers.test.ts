import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guardLocalServers } from '../../src/worker/local-servers.ts';
import { askLocal } from '../support/local.ts';

const original = http.createServer;
let server: Server;
let port: number;

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  guardLocalServers();
  // The way Remotion starts its own. Its answers can fail at once or later.
  server = http.createServer((request, response) => {
    if (request.url === '/broken') throw new Error('No query');
    if (request.url === '/rejected') return Promise.reject(new Error('No source')) as never;
    response.end(`page ${request.url}`);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  ({ port } = server.address() as AddressInfo);
});
afterEach(async () => {
  Object.assign(http, { createServer: original });
  await new Promise((resolve) => server.close(resolve));
  vi.restoreAllMocks();
});

describe('the servers that draw', () => {
  it('answer their own pages', async () => {
    const Host = `localhost:${port}`;
    const own: Array<Record<string, string>> = [{ Host }, { Host, 'Sec-Fetch-Site': 'none' }, { Host, 'Sec-Fetch-Site': 'same-origin' }];
    for (const headers of own) {
      expect(await askLocal(port, '/index.html', headers)).toEqual({ status: 200, body: 'page /index.html' });
    }
  });

  it('answer no other website', async () => {
    const Host = `localhost:${port}`;
    const foreign: Array<Record<string, string>> = [
      { Host, 'Sec-Fetch-Site': 'cross-site' },
      { Host, 'Sec-Fetch-Site': 'same-site' },
      { Host: `evil.example:${port}`, 'Sec-Fetch-Site': 'same-origin' },
      { Host: 'localhost:1' },
    ];
    for (const headers of foreign) expect((await askLocal(port, '/proxy?src=http://192.168.1.1/', headers)).status).toBe(403);
  });

  it('survive a request that they cannot answer', async () => {
    const Host = `localhost:${port}`;
    for (const address of ['/broken', '/rejected']) expect((await askLocal(port, address, { Host })).status).toBe(400);
    expect((await askLocal(port, '/', { Host })).status).toBe(200);
  });
});
