import { ensureBrowser } from '@remotion/renderer';
import { ensureBundle } from '../src/worker/bundle.ts';

/**
 * Prepares what an export needs: the composition bundle and Chrome Headless
 * Shell. The first export would do the same, only slower for whoever waits.
 */

const seconds = (since: number) => `${((performance.now() - since) / 1000).toFixed(1)} s`;

let started = performance.now();
await ensureBundle();
console.info(`Remotion bundle is ready (${seconds(started)})`);

const custom = process.env.RENDER_BROWSER_EXECUTABLE;
if (custom) {
  console.info(`Exports will use ${custom}`);
} else {
  started = performance.now();
  try {
    await ensureBrowser({ logLevel: 'warn' });
    console.info(`Chrome Headless Shell is ready (${seconds(started)})`);
  } catch (error) {
    // Everything except exporting works without it, so the build goes on.
    console.warn(`Chrome Headless Shell could not be downloaded, the first export will try again.\n${error}`);
  }
}
