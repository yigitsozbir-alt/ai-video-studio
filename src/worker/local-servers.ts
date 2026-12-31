import http, { type IncomingMessage, type RequestListener, type Server, type ServerOptions, type ServerResponse } from 'node:http';

/**
 * Remotion starts a small web server for everything it draws. It is meant for
 * the browser that draws, but any website that is open on this computer can
 * send it requests, too, and have it fetch addresses from the network around
 * it. One request without the right details even ends the process.
 */

const { createServer } = http;

/** From now on every server that Remotion starts only answers its own pages. */
export function guardLocalServers(): void {
  Object.assign(http, { createServer: createGuardedServer });
}

/** Takes the same as the original: options, a listener or both. */
function createGuardedServer(...given: unknown[]): Server {
  const listener = given.find((value) => typeof value === 'function') as RequestListener | undefined;
  const options = given.find((value) => typeof value === 'object' && value !== null) as ServerOptions | undefined;
  const server = createServer(options ?? {});
  if (listener) server.on('request', (request, response) => void answer(listener, request, response));
  return server;
}

async function answer(listener: RequestListener, request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (!isFromOwnPage(request)) {
    response.writeHead(403).end();
    return;
  }
  try {
    await listener(request, response);
  } catch (error) {
    console.warn(`Could not answer ${request.url}:`, error);
    if (!response.headersSent) response.writeHead(400);
    response.end();
  }
}

/** Browsers say which website a request comes from, and under which name they know this server. */
function isFromOwnPage({ headers, socket }: IncomingMessage): boolean {
  const site = headers['sec-fetch-site'];
  return headers.host === `localhost:${socket.localPort}` && (site === undefined || site === 'same-origin' || site === 'none');
}
