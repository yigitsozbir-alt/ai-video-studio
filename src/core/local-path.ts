/** Only addresses within this app, so a crafted link cannot send people elsewhere. */
export function localPath(value: string | null | undefined): string | null {
  return value && /^\/(?![/\\])[^\\\u0000-\u001f]*$/.test(value) ? value : null;
}
