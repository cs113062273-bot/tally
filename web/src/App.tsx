import { useEffect, useState } from 'react';
import { Logo } from './components/Logo';
import { Evidence } from './pages/Evidence';
import { Compare } from './pages/Compare';
import { Measure } from './pages/Measure';
import { Method } from './pages/Method';

const ROUTES = [
  { id: 'measure', label: 'Count' },
  { id: 'compare', label: 'Compare' },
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
  const [offlineReady, setOfflineReady] = useState(false);
  useEffect(() => {
    const on = () => { setRoute(current()); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  useEffect(() => {
    if (!navigator.serviceWorker) return;
    const update = () => setOfflineReady(!!navigator.serviceWorker.controller);
    update();
    navigator.serviceWorker.addEventListener('controllerchange', update);
    return () => navigator.serviceWorker.removeEventListener('controllerchange', update);
  }, []);
  return (
    <>
      <header className="top">
        <div className="shell">
          <Logo />
          <nav className="nav" aria-label="Main navigation">
            {ROUTES.map((r) => (
              <a key={r.id} href={`#${r.id}`} aria-current={route === r.id ? 'page' : undefined}>{r.label}</a>
            ))}
          </nav>
        </div>
      </header>
      {route === 'measure' && <Measure />}
      {route === 'compare' && <Compare />}
      {route === 'evidence' && <Evidence />}
      {route === 'method' && <Method />}
      <footer className="foot">
        <div className="shell">
          <span>Research prototype</span>
          {offlineReady && <span>Offline ready</span>}
          <a href="https://github.com/cs113062273-bot/tally">Source code</a>
        </div>
      </footer>
    </>
  );
}
