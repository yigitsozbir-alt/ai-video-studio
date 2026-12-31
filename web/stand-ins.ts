import { existsSync } from 'node:fs';
import path from 'node:path';
import { normalizePath, type Plugin } from 'vite';

/**
 * The app for phones is built from the same code as the one with a server.
 * What needs a server, FFmpeg or Node.js is replaced on the way: a file in
 * src/phone/instead takes the place of the one with the same path in src.
 */

const root = path.resolve(import.meta.dirname, '..');
const source = path.join(root, 'src');
const instead = path.join(source, 'phone/instead');
/** Does in a thread what stand-ins hand over to it, so it gets what they stand for. */
const tasks = path.join(source, 'phone/tasks.ts');

const PACKAGES: Record<string, string> = {
  'node:crypto': 'src/phone/node/crypto.ts',
  'node:fs/promises': 'src/phone/node/fs.ts',
  'node:os': 'src/phone/node/os.ts',
  'node:path': 'src/phone/node/path.ts',
  'node:timers/promises': 'src/phone/node/timers.ts',
  'next/dynamic': 'src/phone/next/dynamic.tsx',
  'next/link': 'src/phone/next/link.tsx',
  'next/navigation': 'src/phone/next/navigation.ts',
  // Otherwise it is taken for the module of Node.js with the same name.
  buffer: 'node_modules/buffer/index.js',
};

export function standIns(): Plugin {
  return {
    name: 'stand-ins',
    enforce: 'pre',
    async resolveId(name, importer, options) {
      const other = PACKAGES[name];
      if (other) return normalizePath(path.join(root, other));
      if (name.startsWith('node:')) this.error(`${name} is not there in a browser. ${importer} needs it.`);

      const resolved = await this.resolve(name, importer, { ...options, skipSelf: true });
      if (!resolved || resolved.external) return resolved;
      const inside = path.relative(source, resolved.id.replace(/\?.*$/, ''));
      if (inside.startsWith('..') || path.isAbsolute(inside) || inside.startsWith(`phone${path.sep}`)) return resolved;
      const standIn = path.join(instead, inside);
      // A stand-in may use what it stands for.
      if (!existsSync(standIn) || (importer && [standIn, tasks].includes(path.normalize(importer)))) return resolved;
      return { ...resolved, id: normalizePath(standIn) };
    },
  };
}
