/** Only addresses within this app, so a crafted link cannot send people elsewhere. */
export function localPath(value: string | null | undefined): string | null {
  const base = 'http://app.invalid';
  if (!value?.startsWith('/') || !URL.canParse(value, base)) return null;
  // Read the way a browser reads it: "/\elsewhere.com" is another website.
  const { origin, pathname, search, hash } = new URL(value, base);
  // "/.//elsewhere.com" becomes "//elsewhere.com", and so is that.
  return origin === base && !pathname.startsWith('//') ? pathname + search + hash : null;
}
