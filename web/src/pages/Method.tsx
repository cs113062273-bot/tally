import './method.css';

const STEPS = [
  {
    title: 'Sample the video',
    body: 'Sample 10 frames per second in grayscale and resize the longer edge to 320 pixels.',
    figure: 'frames',
  },
  {
    title: 'Measure motion',
    body: 'Track horizontal motion, vertical motion and brightness in overlapping 16-pixel squares. Lucas–Kanade optical flow measures displacement against the median frame of each 10-second window.',
    figure: 'grid',
  },
  {
    title: 'Clean the signals',
    body: 'Remove abrupt frame changes and discard signals dominated by jumps. Filter to breathing frequencies and pool neighbouring spectra.',
    figure: 'clean',
  },
  {
    title: 'Rank the regions',
    body: 'A gradient-boosted model scores regions using peak sharpness, agreement with neighbouring regions, abrupt changes and harmonics.',
    figure: 'heat',
  },
  {
    title: 'Count the breaths',
    body: 'Combine the 32 highest-scoring signals and check the half-rate and double-rate alternatives. Estimate breaths per minute from the spacing between the detected peaks.',
    figure: 'wave',
  },
  {
    title: 'Check the estimate',
    body: 'Conformal calibration sets a 90% range from the signal quality. Tally withholds the estimate when its rhythm closely matches motion at the edge of the frame.',
    figure: 'range',
  },
];

function Fig({ kind }: { kind: string }) {
  const common = { width: '100%', viewBox: '0 0 200 120', 'aria-hidden': true } as const;
  switch (kind) {
    case 'frames':
      return (
        <svg {...common}>
          {[0, 1, 2, 3].map((i) => (
            <rect key={i} x={20 + i * 14} y={18 + i * 8} width="110" height="66" rx="4" className="f-frame" style={{ opacity: 0.35 + i * 0.2 }} />
          ))}
        </svg>
      );
    case 'grid':
      return (
        <svg {...common}>
          {Array.from({ length: 6 }, (_, r) => Array.from({ length: 10 }, (_, c) => (
            <rect key={`${r}-${c}`} x={10 + c * 18} y={6 + r * 18} width="16" height="16" rx="2" className="f-cell" />
          )))}
          {[[4, 2], [5, 2], [4, 3], [5, 3], [6, 3]].map(([c, r]) => (
            <g key={`${c}${r}`}>
              <line x1={18 + c * 18} y1={14 + r * 18} x2={18 + c * 18} y2={6 + r * 18} className="f-vec" />
            </g>
          ))}
        </svg>
      );
    case 'clean':
      return (
        <svg {...common}>
          <path d="M10 70 C 30 40, 40 100, 60 70 S 80 40, 90 70 L 92 20 L 94 70 C 110 100, 120 40, 140 70 S 170 100, 190 70" className="f-raw" />
          <path d="M10 70 C 30 40, 40 100, 60 70 S 80 40, 100 70 S 120 100, 140 70 S 170 40, 190 70" className="f-line" />
        </svg>
      );
    case 'heat':
      return (
        <svg {...common}>
          {Array.from({ length: 6 }, (_, r) => Array.from({ length: 10 }, (_, c) => {
            const v = Math.max(0, 1 - Math.hypot(c - 5.2, (r - 3) * 1.3) / 3.2);
            return <rect key={`${r}-${c}`} x={10 + c * 18} y={6 + r * 18} width="16" height="16" rx="2" className="f-cell" style={{ fill: v > 0.05 ? 'var(--c1)' : undefined, fillOpacity: v > 0.05 ? 0.15 + v * 0.75 : undefined }} />;
          }))}
        </svg>
      );
    case 'wave':
      return (
        <svg {...common}>
          <path d="M5 70 C 15 40, 25 40, 35 70 S 55 100, 65 70 S 85 40, 95 70 S 115 100, 125 70 S 145 40, 155 70 S 175 100, 195 70" className="f-line" />
          {[20, 80, 140].map((x) => <rect key={x} x={x - 1} y="18" width="2" height="12" className="f-tick" />)}
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <rect x="10" y="50" width="180" height="22" rx="5" className="f-cell" />
          <rect x="70" y="54" width="60" height="14" rx="3" className="f-range" />
          <rect x="98.5" y="44" width="3" height="34" rx="1.5" className="f-pin" />
        </svg>
      );
  }
}

export function Method() {
  return (
    <main className="shell method">
      <header className="e-head">
        <h1>How Tally counts breaths</h1>
      </header>

      <ol className="steps">
        {STEPS.map((s) => (
          <li key={s.title}>
            <div className="fig-cell"><Fig kind={s.figure} /></div>
            <div>
              <h2>{s.title}</h2>
              <p>{s.body}</p>
            </div>
          </li>
        ))}
      </ol>

      <section className="why">
        <h2>When to recount</h2>
        <p>Tally asks for a recount when the range is wide, crosses the age cut-off, or when a faster rhythm is detected.
          When both counts are below the cut-off, check a fresh minute before relying on that result. For infants under two months,
          an elevated reading calls for a new full-minute manual count.</p>
      </section>
    </main>
  );
}
