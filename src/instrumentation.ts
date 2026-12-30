/** Next.js calls this once when the server starts, and also while it builds. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NEXT_PHASE === 'phase-production-build') return;
  const { resumeWork } = await import('./server/startup.ts');
  // The server does not have to wait for it.
  resumeWork().catch((error: unknown) => console.error('Could not go on with interrupted work:', error));
}
