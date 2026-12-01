// Breaths drawn the way a health worker tallies them: four strokes and a gate.
const jit = (i: number, k: number) => {
  const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
  return (x - Math.floor(x) - 0.5);
};

export function TallyMarks({ count, dim = false }: { count: number; dim?: boolean }) {
  const groups = Math.ceil(count / 5);
  return (
    <div className="tally" aria-label={`${count} breaths counted`}>
      {Array.from({ length: Math.max(groups, 1) }, (_, g) => {
        const n = Math.min(5, count - g * 5);
        return (
          <svg key={g} width="46" height="40" viewBox="0 0 46 40" aria-hidden="true">
            {Array.from({ length: Math.max(0, Math.min(n, 4)) }, (_, k) => {
              const i = g * 5 + k, x = 7 + k * 9;
              return <line key={k} className="stroke" x1={x + jit(i, 1) * 2} y1={5 + jit(i, 2) * 2} x2={x + jit(i, 3) * 2}
                y2={35 + jit(i, 4) * 2} />;
            })}
            {n === 5 && <line className="stroke gate" x1="2" y1="31" x2="43" y2="9" />}
          </svg>
        );
      })}
      <style>{`
        .tally { display: flex; flex-wrap: wrap; gap: 4px 6px; min-height: 40px; opacity: ${dim ? 0.45 : 1}; }
        .tally .stroke { stroke: var(--ink); stroke-width: 2.4; stroke-linecap: round; stroke-dasharray: 40; animation: draw .35s ease-out both; }
        .tally .gate { stroke: var(--accent); stroke-width: 2.6; stroke-dasharray: 50; }
        @keyframes draw { from { stroke-dashoffset: 40; } to { stroke-dashoffset: 0; } }
      `}</style>
    </div>
  );
}
