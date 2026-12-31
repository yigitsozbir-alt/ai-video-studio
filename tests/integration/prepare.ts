/**
 * The first export makes the bundle of the composition and fetches Chrome. That
 * would count as time of whichever tests come first, and they would give up.
 */
export async function setup(): Promise<void> {
  await import('../../scripts/prepare-export.ts');
}
