// Hardware witness analysis (Eqs. 35, 38): correlators, shot-noise errors and deviation from theory.
import hw from '../data/hardware.json';
import results from '../data/results.json';
import { c1Exact, fidelityEq41 } from './model.js';
import { parity, witness } from './qsim.js';

export const HW = hw;
export const hwRun = (R) => hw.runs.find((r) => r.R === R);

const sigmaP = (n) => { const N = n[0] + n[1] + n[2] + n[3]; const p = parity(n); return Math.sqrt(Math.max(0, 1 - p * p) / N); };

export function analyseRun(run) {
  const n = run.t.length;
  const xx = run.xx.map(parity), yy = run.yy.map(parity), zz = run.zz.map(parity);
  const f = xx.map((x, i) => witness(x, yy[i], zz[i]));
  const sf = run.t.map((_, i) => 0.25 * Math.sqrt(sigmaP(run.xx[i]) ** 2 + sigmaP(run.yy[i]) ** 2 + sigmaP(run.zz[i]) ** 2));
  const c1 = run.t.map((t) => c1Exact(t, run.R));
  const F = c1.map(fidelityEq41);
  const dev = f.map((v, i) => v - F[i]);
  const rmse = Math.sqrt(dev.reduce((s, d) => s + d * d, 0) / n);
  const max = Math.max(...dev.map(Math.abs));
  const bias = dev.reduce((s, d) => s + d, 0) / n;
  const meanSigma = sf.reduce((s, v) => s + v, 0) / n;
  return { R: run.R, t: run.t, xx, yy, zz, f, sf, c1, F, dev, rmse, max, bias, meanSigma, job: run.job };
}

let cache = null;
/** Per-R summary: hardware deviation vs PINN error (single-run sweep and 10-seed means). */
export function noiseFloorTable() {
  if (cache) return cache;
  cache = hw.runs.map((run) => {
    const a = analyseRun(run);
    const c = results.cases.find((x) => x.R === run.R);
    const s = results.seeds.find((x) => x.R === run.R);
    return {
      R: run.R, hwRmse: a.rmse, hwMax: a.max, hwBias: a.bias, sigma: a.meanSigma,
      pinnRmseF: c.rmseF, pinnMaxF: c.maxF,
      seedRmseF: s ? s.mean.rmseF : null, seedMaxF: s ? s.mean.maxF : null,
      seedWorstMaxF: s ? Math.max(...s.runs.map((r) => r.maxF)) : null,
    };
  });
  return cache;
}
