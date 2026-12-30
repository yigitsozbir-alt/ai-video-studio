/** Two pieces of film with a diagonal cut between them. */
export function LogoMark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden className="shrink-0 text-mark">
      <path d="M3 3.5h8.2L6.4 16.5H3a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 3 3.5Z" fill="currentColor" />
      <path d="M13.6 3.5H17A1.5 1.5 0 0 1 18.5 5v10a1.5 1.5 0 0 1-1.5 1.5H8.8l4.8-13Z" fill="currentColor" opacity=".55" />
    </svg>
  );
}

export function Logo() {
  return (
    <span className="flex items-center gap-2 text-base font-medium">
      <LogoMark />
      AI Video Studio
    </span>
  );
}
