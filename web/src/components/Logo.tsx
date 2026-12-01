// Four tally strokes closed by a breath: the fifth stroke is one respiratory cycle.
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="var(--ink)" />
      {[8.5, 13, 17.5, 22].map((x) => (
        <line key={x} x1={x} y1="8" x2={x} y2="24" stroke="var(--paper)" strokeWidth="2.2" strokeLinecap="round" />
      ))}
      <path d="M5.5 21.5 C 9 21.5, 10.5 14, 15.5 15.5 S 22 10, 26.5 10.5" fill="none" stroke="var(--accent)"
        strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

export function Logo() {
  return (
    <a className="brand" href="#measure" aria-label="Tally home">
      <Mark />
      <b>Tally</b>
    </a>
  );
}
