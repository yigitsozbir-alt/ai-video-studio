import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { defineConfig } from 'vite';
import { compositionFingerprint } from '../src/worker/bundle.ts';
import { writeInstruments } from './instruments.ts';
import { standIns } from './stand-ins.ts';

const root = path.resolve(import.meta.dirname, '..');
await writeInstruments(path.join(import.meta.dirname, 'instruments'));
const composition = await compositionFingerprint();
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as { version: string };

/** Builds the app for phones: a page that needs no server. */
export default defineConfig(({ mode }) => ({
  root: import.meta.dirname,
  // The page may be anywhere, also inside of another one.
  base: './',
  publicDir: path.join(root, 'public'),
  resolve: { alias: { '@': path.join(root, 'src') } },
  plugins: [standIns()],
  worker: { format: 'es', plugins: () => [standIns()] },
  oxc: { jsx: { runtime: 'automatic' } },
  css: { postcss: root },
  define: {
    'process.platform': JSON.stringify('browser'),
    'process.env.NODE_ENV': JSON.stringify(mode === 'development' ? 'development' : 'production'),
    'process.env': '{}',
    COMPOSITION: JSON.stringify(composition),
    VERSION: JSON.stringify(version),
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: ['safari16.4', 'chrome111'],
    chunkSizeWarningLimit: 4096,
    rolldownOptions: {
      onLog(level, log, handle) {
        // Next.js reads 'use client'. There is nothing else than a client here.
        if (log.code !== 'MODULE_LEVEL_DIRECTIVE') handle(level, log);
      },
    },
  },
  server: { host: '127.0.0.1', fs: { allow: [root] } },
}));
