/** What the app needs of Node's `path`, for paths that begin with a slash. */

function join(...parts: string[]): string {
  const joined = parts.filter(Boolean).join('/');
  const names: string[] = [];
  for (const name of joined.split('/')) {
    if (name === '' || name === '.') continue;
    if (name === '..' && names.length > 0 && names.at(-1) !== '..') names.pop();
    else if (name !== '..' || !joined.startsWith('/')) names.push(name);
  }
  const path = names.join('/');
  return joined.startsWith('/') ? `/${path}` : path || '.';
}

/** There is no current folder here, so everything that does not begin with a slash is meant from the top. */
function resolve(...parts: string[]): string {
  const from = parts.findLastIndex((part) => part.startsWith('/'));
  return join('/', ...parts.slice(Math.max(0, from)));
}

function dirname(path: string): string {
  const end = path.replace(/\/+$/, '').lastIndexOf('/');
  if (end === -1) return path.startsWith('/') ? '/' : '.';
  return path.slice(0, end) || '/';
}

function basename(path: string, ending = ''): string {
  const name = path.replace(/\/+$/, '').split('/').at(-1)!;
  return ending && name !== ending && name.endsWith(ending) ? name.slice(0, -ending.length) : name;
}

function extname(path: string): string {
  const name = basename(path);
  const at = name.lastIndexOf('.');
  return at <= 0 || name === '..' ? '' : name.slice(at);
}

const path = { join, resolve, dirname, basename, extname };
export default path;
