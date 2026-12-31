import http from 'node:http';

export interface Answer {
  status: number;
  body: string;
}

/** Asks a server on this computer. `fetch` would decide itself what the headers say. */
export function askLocal(port: number, address: string, headers: Record<string, string>): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: 'localhost', port, path: address, headers, agent: false }, (response) => {
      let body = '';
      response.on('data', (chunk: Buffer) => (body += chunk.toString()));
      response.on('end', () => resolve({ status: response.statusCode!, body }));
      response.on('error', reject);
    });
    request.on('error', reject);
    request.end();
  });
}
