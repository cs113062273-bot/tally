import { useEffect, useState } from 'react';
import { Logo } from './components/Logo';
import { Evidence } from './pages/Evidence';
import { Measure } from './pages/Measure';
import { Method } from './pages/Method';

const ROUTES = [
  { id: 'measure', label: 'Count' },
  { id: 'evidence', label: 'Evidence' },
  { id: 'method', label: 'How it works' },
] as const;
type Route = (typeof ROUTES)[number]['id'];

const current = (): Route => {
  const h = location.hash.slice(1);
  return (ROUTES.find((r) => r.id === h)?.id ?? 'measure') as Route;
};

export default function App() {
  const [route, setRoute] = useState<Route>(current);
  useEffect(() => {
    const on = () => { setRoute(current()); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return (
    <>
      <header className="top">
        <div className="shell">
          <Logo />
          <nav className="nav">
            {ROUTES.map((r) => (
              <a key={r.id} href={`#${r.id}`} aria-current={route === r.id ? 'page' : undefined}>{r.label}</a>
            ))}
          </nav>
          <span className="note"><i />Runs on this device. Nothing is uploaded.</span>
        </div>
      </header>
      {route === 'measure' && <Measure />}
      {route === 'evidence' && <Evidence />}
      {route === 'method' && <Method />}
      <footer className="foot">
        <div className="shell">
          <span>Tally · open-source research software, not a certified medical device</span>
          <span>MIT licence</span>
        </div>
      </footer>
    </>
  );
}
