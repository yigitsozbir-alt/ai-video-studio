import path from 'node:path';
import { defineConfig } from 'vite';
import { standIns } from './stand-ins.ts';

const root = path.resolve(import.meta.dirname, '..');

/** Builds the app for phones: a page that needs no server. */
export default defineConfig(({ mode }) => ({
  root: import.meta.dirname,
  // The page may be anywhere, also inside of another one.
  base: './',
  resolve: { alias: { '@': path.join(root, 'src') } },
  plugins: [standIns()],
  worker: { format: 'es', plugins: () => [standIns()] },
  oxc: { jsx: { runtime: 'automatic' } },
  css: { postcss: root },
  define: {
    'process.platform': JSON.stringify('browser'),
    'process.env.NODE_ENV': JSON.stringify(mode === 'development' ? 'development' : 'production'),
    'process.env': '{}',
  },
  build: { outDir: 'dist', emptyOutDir: true, target: ['safari16.4', 'chrome111'], chunkSizeWarningLimit: 4096 },
  server: { host: '127.0.0.1', fs: { allow: [root] } },
}));
