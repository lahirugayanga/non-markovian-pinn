import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import data from './data/results.json';
import { Seg, Select, Tabs, store } from './components/ui.jsx';
import { DEFAULT_ASM } from './lib/config.js';
import { METRICS } from './views/ResultsView.jsx';
import ResultsView from './views/ResultsView.jsx';

const AssumptionsView = lazy(() => import('./views/AssumptionsView.jsx'));
const QuantumView = lazy(() => import('./views/QuantumView.jsx'));

const TABS = [
  { id: 'results', label: 'Results' },
  { id: 'assumptions', label: 'Assumptions' },
  { id: 'quantum', label: 'Quantum hardware' },
];

function useTheme() {
  const [theme, setTheme] = useState(() => store.get('theme', null));
  useEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
    store.set('theme', theme);
  }, [theme]);
  const sysDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  const dark = theme ? theme === 'dark' : sysDark;
  return [dark, () => setTheme(dark ? 'light' : 'dark')];
}

function useHashTab() {
  const parse = () => { const h = window.location.hash.replace(/^#\/?/, ''); return TABS.some((t) => t.id === h) ? h : 'results'; };
  const [tab, setTab] = useState(parse);
  useEffect(() => { const on = () => setTab(parse()); window.addEventListener('hashchange', on); return () => window.removeEventListener('hashchange', on); }, []);
  return [tab, (id) => { window.location.hash = `/${id}`; }];
}

export default function App() {
  const [dark, toggleTheme] = useTheme();
  const [tab, setTab] = useHashTab();
  const [regime, setRegime] = useState(() => store.get('dash:regime', 'all'));
  const [metric, setMetric] = useState(() => store.get('dash:metric', 'maxC'));
  const [focusR, setFocusR] = useState(() => store.get('dash:focus', 2));
  const [asm, setAsm] = useState(() => {
    const s = store.get('dash:asm', null);
    return s && s.on ? { ...DEFAULT_ASM, ...s, on: { ...DEFAULT_ASM.on, ...s.on } } : DEFAULT_ASM;
  });
  useEffect(() => { store.set('dash:regime', regime); store.set('dash:metric', metric); store.set('dash:focus', focusR); }, [regime, metric, focusR]);
  useEffect(() => { store.set('dash:asm', asm); }, [asm]);
  useEffect(() => { window.scrollTo({ top: 0 }); }, [tab]);

  const cases = useMemo(() => data.cases.filter((c) => regime === 'all' || c.regime === regime), [regime]);
  const offCount = Object.values(asm.on).filter((v) => !v).length;
  const tabs = TABS.map((t) => (t.id === 'assumptions' && offCount ? { ...t, badge: `${offCount} off` } : t));

  return (
    <>
      <header className="topbar">
        <div className="brand">
          <b>PINN Results Dashboard</b>
          <span>Integro-differential PINN · non-Markovian Bell-state decay · IBM Heron-r2</span>
        </div>
        <button type="button" className="icon-btn" aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'} onClick={toggleTheme}>
          {dark
            ? <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
            : <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>}
        </button>
      </header>

      <div className="filters-wrap">
        <Tabs tabs={tabs} value={tab} onChange={setTab} />
        {(tab === 'results' || tab === 'quantum') && (
          <div className="filters" role="toolbar" aria-label="Dashboard filters">
            {tab === 'results' && (
              <>
                <Select label="Focus R" value={focusR} onChange={setFocusR} options={cases.map((c) => ({ value: c.R, label: String(c.R) }))} />
                <Seg label="Regime" value={regime} onChange={setRegime}
                  options={[{ value: 'all', label: 'All' }, { value: 'weak', label: 'R < ½' }, { value: 'strong', label: 'R > ½' }]} />
                <Select label="Metric" value={metric} onChange={setMetric} options={Object.entries(METRICS).map(([k, v]) => ({ value: k, label: v.label }))} />
              </>
            )}
            {tab === 'quantum' && (
              <Select label="Coupling ratio R" value={focusR} onChange={setFocusR} options={data.cases.map((c) => ({ value: c.R, label: String(c.R) }))} />
            )}
          </div>
        )}
      </div>

      <main className="dash">
        <Suspense fallback={<p className="card-sub span-12">Loading…</p>}>
          {tab === 'results' && <ResultsView regime={regime} metric={metric} focusR={focusR} setFocusR={setFocusR} />}
          {tab === 'assumptions' && <AssumptionsView asm={asm} setAsm={setAsm} />}
          {tab === 'quantum' && <QuantumView R={focusR} asm={asm} goAssumptions={() => setTab('assumptions')} />}
        </Suspense>
      </main>
    </>
  );
}
