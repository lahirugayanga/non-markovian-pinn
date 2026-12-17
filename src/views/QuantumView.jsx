import { useEffect, useMemo, useState } from 'react';
import LineChart, { fmt } from '../components/LineChart.jsx';
import CircuitDiagram from '../components/CircuitDiagram.jsx';
import { Card, Kpi, Status } from '../components/ui.jsx';
import results from '../data/results.json';
import { HARDWARE } from '../paper.js';
import { deriveConfig } from '../lib/config.js';
import { HW, analyseRun, hwRun, noiseFloorTable } from '../lib/hardware.js';
import { fidelityEq41, linspace, solveVolterra, c1Exact } from '../lib/model.js';
import { buildCircuit, mulberry32, parity, runCircuit, sampleCounts, witness } from '../lib/qsim.js';

const BASES = [{ id: 'xx', label: '⟨σx⊗σx⟩' }, { id: 'yy', label: '⟨σy⊗σy⟩' }, { id: 'zz', label: '⟨σz⊗σz⟩' }];
const pct = (v) => `${(v * 100).toFixed(2)}%`;

// PINN error vs hardware noise floor: within ±MARGIN of the hardware value counts as a close call.
const MARGIN = 0.1;
const grade = (v, lim) => (v > lim * (1 + MARGIN) ? 'bad' : v >= lim * (1 - MARGIN) ? 'warn' : 'ok');
const relGap = (v, lim) => { const d = (v / lim - 1) * 100; return `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(1)}%`; };
const VERDICT_WORD = { ok: 'within', warn: 'marginal vs', bad: 'exceeds' };
function verdict(r) {
  const checks = [
    ['sweep RMSE', r.pinnRmseF, r.hwRmse],
    ['sweep max', r.pinnMaxF, r.hwMax],
    ...(r.seedMaxF ? [['seed-mean max', r.seedMaxF, r.hwMax]] : []),
  ].map(([name, v, lim]) => ({ name, g: grade(v, lim), label: `${name} (${relGap(v, lim)})` }));
  const bad = checks.filter((c) => c.g === 'bad').map((c) => c.label);
  const warn = checks.filter((c) => c.g === 'warn').map((c) => c.label);
  if (bad.length) return <Status kind="bad">Exceeds: {bad.join(', ')}{warn.length ? `; marginal: ${warn.join(', ')}` : ''}</Status>;
  if (warn.length) return <Status kind="warn">Marginal: {warn.join(', ')}</Status>;
  return <Status kind="ok">Within</Status>;
}

export default function QuantumView({ R, asm, goAssumptions }) {
  const run = hwRun(R);
  const a = useMemo(() => analyseRun(run), [run]);
  const cfg = deriveConfig(asm, R);
  const circuitOk = cfg.mode === 'exact';
  const tMax = run.t.at(-1);
  const [cursor, setCursor] = useState(30);
  const [basis, setBasis] = useState('xx');
  const GLOBAL_FIT = { p2: 0.015, readout: 0.0025 }; // least-squares fit of XX/YY/ZZ over all 20 runs
  const [noise, setNoise] = useState(GLOBAL_FIT);
  const [fitting, setFitting] = useState(false);
  const [fitInfo, setFitInfo] = useState(null);
  useEffect(() => { setFitInfo(null); }, [R]);

  // Ideal c1 on the hardware grid for the current switches (paper config -> Eq. 14)
  const c1hw = useMemo(() => {
    if (!circuitOk) return null;
    if (cfg.paper || (cfg.spec.kind === 'lorentzian' && !cfg.spec.delta)) return { cr: run.t.map((t) => c1Exact(t, R)), ci: run.t.map(() => 0) };
    const n = 1001, v = solveVolterra(cfg.spec, tMax, n), h = tMax / (n - 1);
    const at = (arr, t) => { const s = t / h, i = Math.min(n - 2, Math.floor(s)), w = s - i; return arr[i] * (1 - w) + arr[i + 1] * w; };
    return { cr: run.t.map((t) => at(v.cr, t)), ci: run.t.map((t) => at(v.ci, t)) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [R, circuitOk, JSON.stringify(cfg.spec), cfg.paper]);

  const circFor = (i, b) => buildCircuit({ cr: c1hw.cr[i], ci: c1hw.ci[i], alpha: cfg.alpha, bell: asm.on.A8, dual: cfg.dual, basis: b });

  // Emulated hardware: noisy density-matrix simulation + 8192-shot sampling
  const emu = useMemo(() => {
    if (!c1hw) return null;
    const rng = mulberry32(1234 + Math.round(R * 100));
    const out = { ideal: { xx: [], yy: [], zz: [] }, noisy: { xx: [], yy: [], zz: [] }, shots: { xx: [], yy: [], zz: [] }, probs: { xx: [], yy: [], zz: [] }, counts: { xx: [], yy: [], zz: [] } };
    for (let i = 0; i < run.t.length; i++) {
      for (const { id } of BASES) {
        const c = circFor(i, id);
        const pi = runCircuit(c), pn = runCircuit(c, noise);
        const n = sampleCounts(pn, HW.shots, rng);
        out.ideal[id].push(parity(pi)); out.noisy[id].push(parity(pn)); out.shots[id].push(parity(n));
        out.probs[id].push(pi); out.counts[id].push(n);
      }
    }
    const w = (o) => o.xx.map((x, i) => witness(x, o.yy[i], o.zz[i]));
    return { ...out, fIdeal: w(out.ideal), fNoisy: w(out.noisy), fShots: w(out.shots) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c1hw, noise.p2, noise.readout, cfg.alpha, cfg.dual, asm.on.A8]);

  const fit = () => {
    setFitting(true);
    setTimeout(() => {
      const idx = run.t.map((_, i) => i).filter((i) => i % 4 === 0);
      let best = null;
      for (let p2 = 0; p2 <= 0.1001; p2 += 0.01) for (let ro = 0; ro <= 0.0501; ro += 0.005) {
        let sse = 0;
        for (const i of idx) for (const { id } of BASES) {
          const d = parity(runCircuit(buildCircuit({ cr: a.c1[i], basis: id }), { p2, readout: ro })) - a[id][i];
          sse += d * d;
        }
        if (!best || sse < best.sse) best = { sse, p2: +p2.toFixed(3), readout: +ro.toFixed(4) };
      }
      setNoise({ p2: best.p2, readout: best.readout });
      setFitInfo({ ...best, rms: Math.sqrt(best.sse / (idx.length * 3)) });
      setFitting(false);
    }, 30);
  };

  const floor = noiseFloorTable();
  const row = floor.find((r) => r.R === R);
  const kpiVerdict = (v, lim, what) => { const g = grade(v, lim); return <Status kind={g}>{VERDICT_WORD[g]} {what}{g === 'warn' ? ` (${relGap(v, lim)})` : ''}</Status>; };
  const pinnCase = results.cases.find((c) => c.R === R);
  const tFine = useMemo(() => linspace(0, tMax, 400), [tMax]);
  const Ffine = useMemo(() => tFine.map((t) => fidelityEq41(c1Exact(t, R))), [tFine, R]);
  const pinnF = pinnCase.curve.pinn.map(fidelityEq41);

  const i = Math.min(cursor, run.t.length - 1);
  const tCur = run.t[i];
  const circ = circuitOk ? circFor(i, basis) : null;

  const showHw = cfg.paper;
  const witnessSeries = [
    ...(showHw ? [
      { id: 'exact', label: 'Exact, Eq. (41)', color: 'var(--s1)', x: tFine, y: Ffine },
      { id: 'pinn', label: 'PINN (paper sweep)', color: 'var(--s2)', dash: '7 4', x: pinnCase.curve.t, y: pinnF },
      { id: 'hw', label: 'Heron-r2 measured ± 1σ shot noise', color: 'var(--s5)', type: 'dots', r: 3, x: run.t, y: a.f, yErr: a.sf },
    ] : []),
    ...(emu ? [
      { id: 'ideal', label: showHw ? 'Circuit, ideal' : 'Modified circuit, ideal', color: showHw ? 'var(--muted)' : 'var(--s1)', dash: showHw ? '2 3' : undefined, x: run.t, y: emu.fIdeal, hideInLegend: showHw, hideInTip: showHw },
      { id: 'emu', label: 'Emulated hardware (noise + 8192 shots)', color: 'var(--s3)', x: run.t, y: emu.fShots, width: 1.5 },
    ] : []),
  ];
  const corrSeries = BASES.flatMap(({ id, label }, k) => {
    const color = ['var(--s1)', 'var(--s2)', 'var(--s3)'][k];
    const ideal = emu ? emu.ideal[id] : null;
    return [
      ...(ideal ? [{ id: `${id}i`, label: `${label} ideal`, color, x: run.t, y: ideal }] : []),
      ...(showHw ? [{ id: `${id}h`, label: `${label} hardware`, color, type: 'dots', r: 2.5, x: run.t, y: a[id] }] : []),
      ...(emu && !showHw ? [{ id: `${id}e`, label: `${label} emulated`, color, dash: '3 3', x: run.t, y: emu.shots[id] }] : []),
    ];
  });

  return (
    <>
      <div className="kpis span-12">
        <Kpi k="Processor" v="Heron r2" d={`${HW.backend.split(' ')[0]} · ${HW.shots} shots × 100 t`} />
        <Kpi k="HW RMSE of f_Φ" v={pct(a.rmse)} d={`vs exact, R = ${R}`} accent />
        <Kpi k="HW max |Δf|" v={pct(a.max)} d={`mean bias ${a.bias >= 0 ? '+' : ''}${pct(a.bias)}`} />
        <Kpi k="Shot noise (1σ)" v={pct(a.meanSigma)} d="mean over time points" />
        <Kpi k="PINN max |ΔF|" v={pct(row.pinnMaxF)} d={kpiVerdict(row.pinnMaxF, row.hwMax, 'HW max')} />
        <Kpi k="PINN RMSE(F)" v={pct(row.pinnRmseF)} d={kpiVerdict(row.pinnRmseF, row.hwRmse, 'HW RMSE')} />
      </div>

      {!cfg.paper && (
        <div className="banner span-12">
          <Status kind="warn">Assumptions relaxed: {Object.entries(asm.on).filter(([, v]) => !v).map(([k]) => k).join(', ')}</Status>
          <span>The Heron-r2 data were taken in the paper’s configuration, so they are hidden. The circuit and emulator below follow your switches.</span>
          <button type="button" className="btn small" onClick={goAssumptions}>Edit assumptions</button>
        </div>
      )}

      <Card span={8} title="Bell witness f_Φ(t) = ¼(1 + ⟨XX⟩ − ⟨YY⟩ + ⟨ZZ⟩)" sub={showHw ? 'Eq. (35). Measured points carry ±1σ shot-noise bars. Equal to the Bell fidelity by Proposition 1.' : 'Eq. (35) for the modified circuit.'}>
        {circuitOk ? (
          <LineChart series={witnessSeries} xLabel="λt (µs)" yLabel="f_Φ" yDomain={[0, 1.05]} hlines={[{ y: 0.25, dash: '2 4' }]}
            vlines={[{ x: tCur, color: 'var(--accent)', dash: '' }]} onPick={(x) => setCursor(run.t.reduce((b, t, k) => (Math.abs(t - x) < Math.abs(run.t[b] - x) ? k : b), 0))} aspect={0.52} />
        ) : <p className="card-sub">The witness circuit needs the single-excitation, zero-temperature model (A1–A5). Turn those assumptions back on.</p>}
      </Card>
      <Card span={4} title="Emulator noise" sub="Density-matrix simulation of the logical circuit, with two-qubit depolarising error after each CU/CX and symmetric readout error, then 8192-shot sampling. Default: global fit over all 20 runs (correlator RMS 2.1% vs 2.7% noiseless). The model captures only part of the device error.">
        <label className="mini-range"><span>2-qubit depolarising p<output>{noise.p2.toFixed(3)}</output></span>
          <input type="range" min={0} max={0.1} step={0.001} value={noise.p2} onChange={(e) => setNoise((n) => ({ ...n, p2: +e.target.value }))} /></label>
        <label className="mini-range"><span>Readout error<output>{noise.readout.toFixed(3)}</output></span>
          <input type="range" min={0} max={0.05} step={0.001} value={noise.readout} onChange={(e) => setNoise((n) => ({ ...n, readout: +e.target.value }))} /></label>
        <div className="row-gap">
          <button type="button" className="btn small primary" disabled={!showHw || fitting} onClick={fit}>{fitting ? 'Fitting…' : 'Fit to this R'}</button>
          <button type="button" className="btn small" onClick={() => { setNoise(GLOBAL_FIT); setFitInfo(null); }}>Global fit</button>
          <button type="button" className="btn small" onClick={() => setNoise({ p2: 0, readout: 0 })}>Noiseless</button>
        </div>
        {fitInfo && <p className="card-sub">Best fit p = {fitInfo.p2}, readout = {fitInfo.readout}; residual RMS of correlators {fmt(fitInfo.rms, 2)}. Residual structure beyond this model (drift, crosstalk, T₁/T₂ idling) remains.</p>}
        {emu && showHw && (
          <div className="kpis two" style={{ marginTop: 10 }}>
            <Kpi k="Emulated RMSE vs exact" v={pct(Math.sqrt(emu.fShots.reduce((s, f, k) => s + (f - a.F[k]) ** 2, 0) / a.F.length))} />
            <Kpi k="Measured RMSE vs exact" v={pct(a.rmse)} />
          </div>
        )}
      </Card>

      <Card span={6} title="Pauli correlators" sub={showHw ? 'Ideal: ⟨XX⟩ = Re c₁, ⟨YY⟩ = −Re c₁, ⟨ZZ⟩ = |c₁|² (Eqs. 51–55). Dots: hardware.' : 'Ideal and emulated correlators of the modified circuit.'}>
        {circuitOk ? <LineChart series={corrSeries} xLabel="λt" yLabel="⟨σ⊗σ⟩" yDomain={[-1.05, 1.05]} hlines={[{ y: 0 }]} aspect={0.62} /> : <p className="card-sub">Not available for this configuration.</p>}
      </Card>
      <Card span={6} title="Residual f_Φ − F_exact" sub={showHw ? 'Band: ±2σ shot noise. A systematic offset beyond the band is device noise, not sampling.' : 'Emulated residual of the modified circuit against its ideal value.'}>
        {circuitOk && (
          <LineChart series={showHw ? [
            { id: 'band', label: '±2σ shot noise', color: 'var(--s5)', type: 'band', x: run.t, lo: a.sf.map((s) => -2 * s), hi: a.sf.map((s) => 2 * s) },
            { id: 'res', label: 'Hardware − exact', color: 'var(--s5)', x: run.t, y: a.dev },
            ...(emu ? [{ id: 'eres', label: 'Emulated − exact', color: 'var(--s3)', dash: '4 3', x: run.t, y: emu.fShots.map((f, k) => f - a.F[k]) }] : []),
            { id: 'pres', label: 'PINN − exact', color: 'var(--s2)', x: pinnCase.curve.t, y: pinnF.map((f, k) => f - fidelityEq41(pinnCase.curve.exact[k])) },
          ] : [
            { id: 'eres', label: 'Emulated − ideal', color: 'var(--s3)', x: run.t, y: emu.fShots.map((f, k) => f - emu.fIdeal[k]) },
          ]} xLabel="λt" yLabel="Δf" yDomain={[-0.08, 0.08]} hlines={[{ y: 0 }]} aspect={0.62} />
        )}
      </Card>

      <Card span={12} title={`Circuit at λt = ${tCur.toFixed(3)} (time point ${i + 1} of 100)`}
        sub={circ ? (Math.abs(c1hw.ci[i]) > 1e-9
          ? `c₁ = ${c1hw.cr[i].toFixed(4)} ${c1hw.ci[i] >= 0 ? '+' : '−'} ${Math.abs(c1hw.ci[i]).toFixed(4)}i → Qiskit cu(θ = 2·arccos|c₁| = ${circ.theta.toFixed(4)}, 0, 0, γ = arg c₁ = ${circ.gamma.toFixed(3)}). Generalises the paper’s CU(θ, 0, 0, 0) to complex c₁ (A7 off).`
          : `c₁ = ${c1hw.cr[i].toFixed(4)} → Qiskit cu(θ = 2·arccos c₁ = ${circ.theta.toFixed(4)}, 0, 0, 0), as in the submission code. The paper writes θ = arccos c₁ with a cos θ convention (Eq. 32).`) : ''}>
        {circ && (
          <>
            <div className="row-gap" style={{ marginBottom: 8 }}>
              <div className="seg" role="group" aria-label="Measurement basis">
                {BASES.map((b) => <button type="button" key={b.id} className="chip" aria-pressed={basis === b.id} onClick={() => setBasis(b.id)}>{b.label}</button>)}
              </div>
              <label className="mini-range grow"><span>Time point<output>{i + 1}</output></span>
                <input type="range" min={0} max={run.t.length - 1} step={1} value={i} onChange={(e) => setCursor(+e.target.value)} /></label>
            </div>
            <CircuitDiagram circ={circ} />
            <div className="table-wrap">
              <table>
                <thead><tr><th>Basis</th><th className="num">Ideal P(00/01/10/11)</th>{showHw && <th className="num">Hardware counts</th>}<th className="num">Emulated counts</th><th className="num">Ideal ⟨σσ⟩</th>{showHw && <th className="num">Hardware ⟨σσ⟩</th>}</tr></thead>
                <tbody>
                  {BASES.map(({ id, label }) => (
                    <tr key={id}>
                      <td>{label}</td>
                      <td className="num">{emu.probs[id][i].map((p) => p.toFixed(3)).join(' / ')}</td>
                      {showHw && <td className="num">{run[id][i].join(' / ')}</td>}
                      <td className="num">{emu.counts[id][i].join(' / ')}</td>
                      <td className="num">{emu.ideal[id][i].toFixed(4)}</td>
                      {showHw && <td className="num">{a[id][i].toFixed(4)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="card-sub">Counts are keyed as in the hardware CSV (bitstring c₁c₀ = anc, sys). Parity ⟨σσ⟩ = (N₀₀ + N₁₁ − N₀₁ − N₁₀)/N (Eq. 38). Job {a.job}.</p>
          </>
        )}
      </Card>

      <Card span={12} title="Is the PINN within the hardware noise floor?" sub="The abstract claims maximum fidelity error and RMSE stay within the Heron-r2 noise floor for every R. Hardware deviation is measured against the exact solution.">
        <LineChart series={[
          { id: 'hr', label: 'Hardware RMSE', color: 'var(--s1)', x: floor.map((r) => r.R), y: floor.map((r) => r.hwRmse) },
          { id: 'hm', label: 'Hardware max |Δf|', color: 'var(--s1)', dash: '7 4', x: floor.map((r) => r.R), y: floor.map((r) => r.hwMax) },
          { id: 'pr', label: 'PINN RMSE(F), sweep', color: 'var(--s2)', x: floor.map((r) => r.R), y: floor.map((r) => r.pinnRmseF) },
          { id: 'pm', label: 'PINN max |ΔF|, sweep', color: 'var(--s2)', dash: '7 4', x: floor.map((r) => r.R), y: floor.map((r) => r.pinnMaxF) },
          { id: 'sm', label: 'PINN max |ΔF|, 10-seed mean', color: 'var(--s7)', type: 'dots', r: 4, x: floor.filter((r) => r.seedMaxF).map((r) => r.R), y: floor.filter((r) => r.seedMaxF).map((r) => r.seedMaxF) },
        ]} xLabel="R" yLabel="error" xLog yLog xDomain={[0.08, 12]} yDomain={[1e-3, 1e-1]} vlines={[{ x: 0.5, label: 'R = ½' }, { x: R, color: 'var(--accent)', dash: '' }]} aspect={0.42} />
        <div className="table-wrap">
          <table>
            <thead><tr><th className="num">R</th><th className="num">HW RMSE</th><th className="num">HW max</th><th className="num">PINN RMSE(F)</th><th className="num">PINN max|ΔF|</th><th className="num">Seed-mean max|ΔF|</th><th>Verdict</th></tr></thead>
            <tbody>{floor.map((r) => {
              return (
                <tr key={r.R} className={r.R === R ? 'focus' : ''}>
                  <td className="num">{r.R}</td><td className="num">{pct(r.hwRmse)}</td><td className="num">{pct(r.hwMax)}</td>
                  <td className="num">{pct(r.pinnRmseF)}</td><td className="num">{pct(r.pinnMaxF)}</td><td className="num">{r.seedMaxF ? pct(r.seedMaxF) : '—'}</td>
                  <td>{verdict(r)}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
        <p className="card-sub">Verdict: each PINN error is compared with the matching hardware value (RMSE with RMSE, max with max). Within: more than {MARGIN * 100}% below the hardware value. Marginal: within ±{MARGIN * 100}% of it, a close call either way. Exceeds: more than {MARGIN * 100}% above it. Percentages give the PINN error relative to the hardware value.</p>
        <p className="card-sub">Protocol (Sec. III-B4, IV-A3): {HARDWARE.qubits}; {HARDWARE.timepoints} time points × 3 observables × {HARDWARE.shots} shots per R. Code: {HW.transpile}; physical qubits {HW.layout.sys}, {HW.layout.env}, {HW.layout.anc}.</p>
      </Card>
    </>
  );
}
