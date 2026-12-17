import { useEffect, useMemo, useRef, useState } from 'react';
import LineChart, { fmt } from '../components/LineChart.jsx';
import { Card, Kpi, Status, Switch } from '../components/ui.jsx';
import { ASSUMPTIONS } from '../paper.js';
import { DEFAULT_ASM, PRESETS, deriveConfig, methodMatrix } from '../lib/config.js';
import {
  adKraus, c1Exact, fidelityEq41, gadKraus, integrateTCL, kernelFn, linspace, observables, solveAux,
  solveVolterra, spectralFn, tclRates, thermalTCL2, tMaxForR,
} from '../lib/model.js';

const N = 801;
const STATE_KIND = { ok: 'ok', mod: 'warn', no: 'bad', approx: 'info' };
const STATE_TXT = { ok: 'Applies', mod: 'With change', no: 'Not applicable', approx: 'Approximate' };
const KERNELS = [
  { value: 'gaussian', label: 'Gaussian (App. B)' },
  { value: 'bilorentzian', label: 'Bi-Lorentzian' },
];

function Range({ label, value, min, max, step, onChange, fmtV }) {
  return (
    <label className="mini-range">
      <span>{label}<output>{fmtV ? fmtV(value) : value}</output></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(+e.target.value)} />
    </label>
  );
}

function RelaxControls({ id, asm, setParam }) {
  if (id === 'A6') return (
    <div className="relax-ctl">
      <div className="seg" role="group" aria-label="Kernel">
        {KERNELS.map((k) => <button type="button" key={k.value} className="chip" aria-pressed={asm.kernel === k.value} onClick={() => setParam('kernel', k.value)}>{k.label}</button>)}
      </div>
      {asm.kernel === 'bilorentzian' && (
        <>
          <Range label="Weight of mode 2" value={asm.w2} min={0.05} max={0.95} step={0.05} onChange={(v) => setParam('w2', v)} fmtV={(v) => v.toFixed(2)} />
          <Range label="Width ratio λ₂/λ" value={asm.lam2} min={0.2} max={10} step={0.1} onChange={(v) => setParam('lam2', v)} fmtV={(v) => v.toFixed(1)} />
        </>
      )}
    </div>
  );
  if (id === 'A7') return <div className="relax-ctl"><Range label="Detuning δ (units of λ)" value={asm.delta} min={-3} max={3} step={0.05} onChange={(v) => setParam('delta', v)} fmtV={(v) => v.toFixed(2)} /></div>;
  if (id === 'A8') return <div className="relax-ctl"><Range label="Initial state cos α|00⟩ + sin α|11⟩" value={asm.alpha} min={0} max={Math.PI / 2} step={0.01} onChange={(v) => setParam('alpha', v)} fmtV={(v) => `α = ${((v * 180) / Math.PI).toFixed(0)}° (Bell: 45°)`} /></div>;
  if (id === 'A2') return <div className="relax-ctl"><Range label="Mean thermal photon number n̄" value={asm.nbar} min={0} max={3} step={0.05} onChange={(v) => setParam('nbar', v)} fmtV={(v) => v.toFixed(2)} /></div>;
  return null;
}

function usePinn(spec, tMax, mode) {
  const [st, setSt] = useState({ state: 'idle' });
  const w = useRef(null);
  const key = JSON.stringify([spec, tMax]);
  useEffect(() => { w.current?.terminate(); w.current = null; setSt({ state: 'idle' }); }, [key, mode]);
  useEffect(() => () => w.current?.terminate(), []);
  const start = (iterations) => {
    w.current?.terminate();
    const wk = new Worker(new URL('../workers/pinnWorker.js', import.meta.url), { type: 'module' });
    w.current = wk;
    const t0 = performance.now();
    wk.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'init') setSt({ state: 'running', iter: 0, total: iterations, cr: m.cr, ci: m.ci, nParams: m.nParams, complex: m.complex });
      if (m.type === 'progress') setSt((s) => ({ ...s, ...m, state: 'running', rate: m.iter / ((performance.now() - t0) / 1000) }));
      if (m.type === 'done') setSt((s) => ({ ...s, state: 'done' }));
    };
    wk.postMessage({ type: 'start', config: { spec, tMax, iterations } });
  };
  const stop = () => { w.current?.terminate(); w.current = null; setSt((s) => ({ ...s, state: s.cr ? 'done' : 'idle' })); };
  return [st, start, stop];
}

export default function AssumptionsView({ asm, setAsm }) {
  const toggle = (id) => setAsm((a) => ({ ...a, on: { ...a.on, [id]: !a.on[id] } }));
  const setParam = (k, v) => setAsm((a) => ({ ...a, [k]: v }));
  const applyPreset = (p) => setAsm((a) => ({ ...a, ...DEFAULT_ASM, ...p.params, on: { ...DEFAULT_ASM.on, ...p.set } }));
  const [iters, setIters] = useState(2000);

  const R = asm.R;
  const cfg = deriveConfig(asm, R);
  const tMax = tMaxForR(R);
  const specKey = JSON.stringify(cfg.spec);

  const sol = useMemo(() => {
    if (cfg.mode === 'outside') return null;
    const vol = solveVolterra(cfg.spec, tMax, N);
    const aux = solveAux(cfg.spec, tMax, N);
    const exact = cfg.spec.kind === 'lorentzian' && !cfg.spec.delta ? Float64Array.from(vol.t, (t) => c1Exact(t, R)) : null;
    const rates = tclRates(vol.cr, vol.ci, vol.dr, vol.di);
    const tcl = integrateTCL(vol.t, rates.gamma, rates.S);
    // A10 diagnostics: zero crossings (real case) or near-zeros of |c1| (complex case)
    const zeros = [];
    let minAbs = Infinity;
    for (let i = 1; i < N; i++) {
      const a = Math.hypot(vol.cr[i], vol.ci[i]);
      minAbs = Math.min(minAbs, a);
      if (!cfg.spec.delta && Math.sign(vol.cr[i]) !== Math.sign(vol.cr[i - 1]) && vol.cr[i - 1] !== 0) zeros.push(vol.t[i]);
      if (cfg.spec.delta && i < N - 1 && a < 1e-3 && a <= Math.hypot(vol.cr[i - 1], vol.ci[i - 1]) && a <= Math.hypot(vol.cr[i + 1], vol.ci[i + 1])) zeros.push(vol.t[i]);
    }
    const thermal = cfg.mode === 'thermal' ? thermalTCL2(cfg.spec, tMax, N, cfg.nbar) : null;
    const thermal0 = cfg.mode === 'thermal' ? thermalTCL2(cfg.spec, tMax, N, 0) : null;
    return { vol, aux, exact, rates, tcl, a10: { zeros, minAbs, violated: zeros.length > 0 }, thermal, thermal0 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [specKey, cfg.mode, cfg.nbar, tMax]);

  const obs = useMemo(() => {
    if (!sol) return null;
    const o = { F: [], W: [], C: [], P: [] };
    for (let i = 0; i < N; i++) {
      let K, cEff;
      if (sol.thermal) { K = gadKraus(sol.thermal.eta[i], sol.thermal.pInf); cEff = Math.sqrt(sol.thermal.eta[i]); }
      else { K = adKraus(sol.vol.cr[i], sol.vol.ci[i]); cEff = sol.vol.cr[i]; }
      const r = observables(K, cfg.alpha, cfg.dual);
      o.F.push(r.Finit); o.W.push(r.fPhi); o.C.push(r.C); o.P.push(fidelityEq41(cEff));
    }
    return o;
  }, [sol, cfg.alpha, cfg.dual]);

  const [pinn, startPinn, stopPinn] = usePinn(cfg.spec, tMax, cfg.mode);
  const pinnT = useMemo(() => linspace(0, tMax, 201), [tMax]);
  const matrix = methodMatrix(cfg, sol?.a10);
  const complex = !!cfg.spec.delta;

  // ----- chart series -----
  const c1Series = [];
  if (sol && cfg.mode === 'exact') {
    const t = sol.vol.t;
    c1Series.push({ id: 'vol', label: complex ? 'Re c₁ · Volterra reference' : 'Volterra reference', color: 'var(--s1)', x: t, y: sol.vol.cr });
    if (complex) c1Series.push({ id: 'voli', label: 'Im c₁ · Volterra reference', color: 'var(--s1)', dash: '2 3', x: t, y: sol.vol.ci, width: 1.5 });
    if (sol.exact) c1Series.push({ id: 'exact', label: 'Exact, Eq. (14)', color: 'var(--s7)', dash: '9 5', x: t, y: sol.exact });
    if (sol.aux) c1Series.push({ id: 'aux', label: `Aux. ODE (${sol.aux.nvars} vars)`, color: 'var(--s3)', dash: '2 5', x: t, y: sol.aux.cr });
    if (cfg.assumeA10) c1Series.push({ id: 'tcl', label: 'TCL master eq. (integrated, RK4)', color: 'var(--s4)', x: t, y: sol.tcl.cr, width: 2.5 });
    if (pinn.cr) {
      c1Series.push({ id: 'pinn', label: complex ? 'Re c₁ · PINN (live)' : 'PINN (live)', color: 'var(--s2)', dash: '7 4', x: pinnT, y: pinn.cr });
      if (complex) c1Series.push({ id: 'pinni', label: 'Im c₁ · PINN (live)', color: 'var(--s2)', dash: '2 3', x: pinnT, y: pinn.ci, width: 1.5 });
    }
  } else if (sol && cfg.mode === 'thermal') {
    const t = sol.vol.t;
    c1Series.push({ id: 'vol', label: 'Exact at T = 0 (A2 on)', color: 'var(--s1)', x: t, y: sol.vol.cr, opacity: 0.55 });
    c1Series.push({ id: 'tcl20', label: 'TCL2, n̄ = 0', color: 'var(--s3)', dash: '2 4', x: t, y: sol.thermal0.eta.map(Math.sqrt) });
    c1Series.push({ id: 'tcl2', label: `TCL2 coherence √η, n̄ = ${cfg.nbar}`, color: 'var(--s2)', x: t, y: sol.thermal.eta.map(Math.sqrt) });
  }
  const zeroLines = sol && cfg.mode === 'exact' ? sol.a10.zeros.slice(0, 12).map((z) => ({ x: z, color: 'var(--crit)', dash: '3 3' })) : [];

  const tau = useMemo(() => linspace(0, 6, 241), []);
  const dl = useMemo(() => linspace(-6, 6, 241), []);
  const fK = kernelFn(cfg.spec), JK = spectralFn(cfg.spec);
  const fLor = kernelFn({ R, delta: 0 });

  // A5 illustration: Ohmic J(w) = eta w e^{-w/wc} -> |f(tau)| = eta wc^2 / (1 + wc^2 tau^2)
  const ohmic = useMemo(() => {
    const t = linspace(0, 2, 401);
    return [5, 20, 80].map((wc, k) => ({ id: `o${wc}`, label: `ω_c = ${wc}`, color: ['var(--s1)', 'var(--s2)', 'var(--s3)'][k], x: t, y: t.map((x) => (0.1 * wc * wc) / (1 + wc * wc * x * x)) }));
  }, []);

  const offIds = ASSUMPTIONS.filter((a) => !asm.on[a.id]).map((a) => a.id);
  const pinnAvailable = cfg.mode === 'exact';

  return (
    <>
      <div className="presets span-12">
        <span className="filter-label">Presets</span>
        <div className="chip-row">
          {PRESETS.map((p) => <button type="button" key={p.id} className="chip" onClick={() => applyPreset(p)}>{p.label}</button>)}
        </div>
      </div>

      <section className="card span-4 asm-list" aria-label="Assumption switches">
        <header className="card-head"><div><h2 className="card-title">Assumptions</h2><div className="card-sub">On = assumed, as in the paper. Turn one off to relax it.</div></div></header>
        {ASSUMPTIONS.map((a) => {
          const implied = a.id === 'A4' && cfg.a4Implied && asm.on.A4;
          const off = !asm.on[a.id];
          return (
            <div key={a.id} className={`asm ${off ? 'off' : ''} ${implied ? 'implied' : ''}`}>
              <div className="asm-row">
                <Switch checked={asm.on[a.id]} onChange={() => toggle(a.id)} label={`${a.id} ${a.name}`} implied={implied} />
                <div className="asm-txt">
                  <div className="asm-name"><b>{a.id}</b> {a.name}</div>
                  <div className="asm-content">{a.content} · Sec. {a.section}</div>
                </div>
              </div>
              {implied && <p className="asm-note">Implied off: A4 follows from A2 + A3, and {!asm.on.A2 ? 'A2' : 'A3'} is off.</p>}
              {off && (
                <div className="asm-off">
                  <p>{a.off}</p>
                  <RelaxControls id={a.id} asm={asm} setParam={setParam} />
                </div>
              )}
            </div>
          );
        })}
      </section>

      <div className="span-8 col-stack">
        <Card span={12} title="Configuration" sub={offIds.length ? `Relaxed: ${offIds.join(', ')}` : 'All ten assumptions hold: the paper’s setting.'}>
          <label className="mini-range wide">
            <span>Coupling ratio R = γ₀/λ<output>{R.toFixed(2)} · t_max = {tMax.toFixed(1)}/λ</output></span>
            <input type="range" min={Math.log(0.1)} max={Math.log(10)} step={0.005} value={Math.log(R)} onChange={(e) => setParam('R', +Math.exp(+e.target.value).toPrecision(3))} />
          </label>
          <div className="kpis three">
            <Kpi k="Model" v={cfg.mode === 'exact' ? 'Exact (11)' : cfg.mode === 'thermal' ? 'Approx. TCL2' : 'Outside model'} d={cfg.mode === 'outside' ? `${cfg.outsideBy.join(', ')} off` : `${{ lorentzian: 'Lorentzian', gaussian: 'Gaussian', bilorentzian: 'Bi-Lorentzian' }[cfg.spec.kind]} kernel, δ = ${cfg.spec.delta || 0}`} />
            <Kpi k="A10 on this window" v={sol && cfg.mode === 'exact' ? (sol.a10.violated ? `${sol.a10.zeros.length} zero${sol.a10.zeros.length > 1 ? 's' : ''}` : 'holds') : '—'}
              d={sol && cfg.mode === 'exact' ? `min |c₁| = ${fmt(sol.a10.minAbs, 2)}` : ''} accent={!!(sol && sol.a10.violated)} />
            <Kpi k="Witness = fidelity?" v={obs ? (() => { const d = Math.max(...obs.F.map((f, i) => Math.abs(f - obs.W[i]))); return d < 1e-9 ? 'Yes' : `No · Δ ${fmt(d, 2)}`; })() : '—'} d="max |F − f_Φ| over the window" />
          </div>
        </Card>

        <Card span={12} title="Which methods still apply?" sub="Paper Table I, evaluated for the current switches (plus the direct Volterra reference, observable mapping and hardware circuit).">
          <ul className="matrix-list">
            {matrix.map((m) => (
              <li key={m.id} className={`mrow ${m.state}`}>
                <div className="mrow-head">
                  <div><b>{m.name}</b> <span className="card-sub">{m.eq}</span></div>
                  <Status kind={STATE_KIND[m.state]}>{STATE_TXT[m.state]}</Status>
                </div>
                <div className="mrow-note">{m.note}</div>
              </li>
            ))}
          </ul>
        </Card>

        {cfg.mode === 'outside' ? (
          <Card span={12} title="No solution in this framework" sub={`Relaxing ${cfg.outsideBy.join(', ')} leaves the single-amplitude model of Eqs. (10)–(11).`}>
            {cfg.outsideBy.map((id) => {
              const a = ASSUMPTIONS.find((x) => x.id === id);
              return <p key={id}><b>{id} · {a.name}.</b> {a.off}</p>;
            })}
            {cfg.outsideBy.includes('A5') && (
              <>
                <div className="field-label">Ohmic bath J(ω) ∝ ω e^(−ω/ω_c): |f(τ)| as the cutoff grows. f(0) ∝ ω_c² → ∞.</div>
                <LineChart series={ohmic} xLabel="τ (1/λ)" yLabel="|f(τ)|" yLog aspect={0.45} maxHeight={260} />
              </>
            )}
          </Card>
        ) : (
          <>
            <Card span={12} title="Excited-state amplitude c₁(t)"
              sub={cfg.mode === 'thermal' ? 'A2 off: approximate model. The exact T = 0 curve is shown for reference.' : `Every available method for the current switches${zeroLines.length ? '. Red dashed lines mark zeros of c₁ (poles of γ).' : '.'}`}>
              <LineChart series={c1Series} xLabel="λt" yLabel="c₁" yDomain={[-0.75, 1.08]} hlines={[{ y: 0 }]} vlines={zeroLines} aspect={0.5} />
              {cfg.mode === 'exact' && (
                <div className="pinn-bar">
                  {pinn.state !== 'running'
                    ? <button type="button" className="btn small primary" disabled={!pinnAvailable} onClick={() => startPinn(iters)}>{pinn.cr ? 'Retrain PINN' : 'Train PINN live'}</button>
                    : <button type="button" className="btn small" onClick={stopPinn}>Stop</button>}
                  <div className="seg" role="group" aria-label="Iterations">
                    {[1500, 2000, 3000].map((n) => <button type="button" key={n} className="chip" aria-pressed={iters === n} onClick={() => setIters(n)}>{n} it.</button>)}
                  </div>
                  <span className="card-sub">
                    {pinn.state === 'idle' ? `2×24 tanh net, ${complex ? 'two outputs (Re, Im)' : 'one output'}; Adam → L-BFGS in a worker` :
                      `iter ${pinn.iter}/${pinn.total} · loss ${fmt(pinn.loss, 2)} · ${pinn.nParams} params${pinn.rate ? ` · ${Math.round(pinn.rate)} it/s` : ''}`}
                  </span>
                </div>
              )}
            </Card>

            <Card span={12} title="What you want vs what the hardware measures"
              sub="Fidelity with the initial state, the Bell-projector witness f_Φ (Eq. 33) and the paper’s formula (1 + c₁)²/4 coincide only when A7, A8 and A9 hold.">
              {obs && (
                <LineChart series={[
                  { id: 'F', label: 'Fidelity with initial state', color: 'var(--s1)', x: sol.vol.t, y: obs.F },
                  { id: 'W', label: 'Witness f_Φ (measured)', color: 'var(--s2)', dash: '7 4', x: sol.vol.t, y: obs.W },
                  { id: 'P', label: 'Eq. (41) from Re c₁', color: 'var(--s3)', dash: '2 4', x: sol.vol.t, y: obs.P },
                  { id: 'C', label: 'Concurrence', color: 'var(--s7)', x: sol.vol.t, y: obs.C, width: 1.5 },
                ]} xLabel="λt" yLabel="value" yDomain={[0, 1.02]} hlines={[{ y: 0.25, dash: '2 4' }, { y: 0.5, dash: '2 4' }]} aspect={0.5} />
              )}
            </Card>

            {cfg.mode === 'exact' && (
              <Card span={6} title="Time-local rates" sub="γ(t) = −2Re[ċ₁/c₁], S(t) = −2Im[ċ₁/c₁] (Eq. 21). Clipped at ±4R.">
                <LineChart series={[
                  { id: 'g', label: 'γ(t)', color: 'var(--s2)', x: sol.vol.t, y: sol.rates.gamma },
                  ...(complex ? [{ id: 's', label: 'S(t)', color: 'var(--s3)', dash: '4 3', x: sol.vol.t, y: sol.rates.S }] : []),
                ]} xLabel="λt" yLabel="rate (λ)" yDomain={[-4 * R - 0.5, 4 * R + 0.5]} hlines={[{ y: 0 }]} vlines={zeroLines} aspect={0.62} />
              </Card>
            )}
            <Card span={cfg.mode === 'exact' ? 6 : 12} title="Reservoir" sub={`Memory kernel f(τ) for the current switches${cfg.spec.kind !== 'lorentzian' ? ', against the Lorentzian at the same R' : ''}.`}>
              <LineChart series={[
                { id: 'fr', label: complex ? 'Re f(τ)' : 'f(τ)', color: 'var(--s1)', x: tau, y: tau.map((x) => fK(x)[0]) },
                ...(complex ? [{ id: 'fi', label: 'Im f(τ)', color: 'var(--s1)', dash: '2 3', x: tau, y: tau.map((x) => fK(x)[1]) }] : []),
                ...(cfg.spec.kind !== 'lorentzian' ? [{ id: 'fl', label: 'Lorentzian, same R', color: 'var(--muted)', dash: '6 4', x: tau, y: tau.map((x) => fLor(x)[0]) }] : []),
              ]} xLabel="τ (1/λ)" yLabel="f" aspect={0.62} table={false} />
              <div className="field-label">Spectral density J(ω − ω_c), qubit at δ = {cfg.spec.delta}</div>
              <LineChart series={[{ id: 'J', label: 'J', color: 'var(--s1)', x: dl, y: dl.map((d) => JK(d)) }]} xLabel="ω − ω_c (λ)" yLabel="J" aspect={0.4} maxHeight={180}
                vlines={[{ x: cfg.spec.delta, label: 'ω₀', color: 'var(--s2)', dash: '' }]} table={false} />
            </Card>
          </>
        )}
      </div>
    </>
  );
}
