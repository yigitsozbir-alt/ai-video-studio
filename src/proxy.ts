import { NextResponse, type NextRequest } from 'next/server';
import { explainHost, isOwnHost } from '@/server/host';

/**
 * Pages show what is in the projects, so they are not for everybody either.
 * Routes of the API look for themselves: Next.js keeps the body of whatever
 * comes through here in memory, and theirs can be large.
 */
export const config = { matcher: ['/((?!api/|_next/).*)'] };

export function proxy(request: NextRequest): Response {
  const host = request.headers.get('host');
  if (host === null || isOwnHost(host)) return NextResponse.next();
  return new Response(explainHost(host), { status: 421, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
