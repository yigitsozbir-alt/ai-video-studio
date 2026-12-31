/** Two pieces of film with the cut that will join them, marked in grease pencil. */
export function Splice() {
  const frames = [0, 1, 2, 3, 4].map((index) => 4 + index * 48);
  const holes = Array.from({ length: 20 }, (_, index) => 6 + index * 12);
  return (
    <svg width="240" height="72" viewBox="0 0 240 72" fill="none" aria-hidden className="max-w-full">
      <mask id="splice-cut">
        <rect width="240" height="72" fill="#fff" />
        <path d="M139 -4 L105 76" stroke="#000" strokeWidth="8" />
      </mask>
      <g mask="url(#splice-cut)">
        <rect width="240" height="72" rx="5" className="fill-raised" />
        {frames.map((x) => (
          <rect key={x} x={x} y="14" width="40" height="44" rx="2" className="fill-bench" />
        ))}
        {holes.map((x) => (
          <g key={x} className="fill-bench">
            <rect x={x} y="4.5" width="6" height="5" rx="1.5" />
            <rect x={x} y="62.5" width="6" height="5" rx="1.5" />
          </g>
        ))}
      </g>
      <path d="M137.3 0 L106.7 72" className="stroke-mark" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
