// In-browser integro-differential PINN (float64, hand-written backprop), extended to complex c1.
// Paper formulation (Eqs. 24, 27, 29): c1(tau) = 1 + tau * NN(tau), loss = mean |dc1/dt + (WF) c1|^2.
// With A7 relaxed (detuning) the kernel is complex and the network gets two outputs:
//   c1 = 1 + tau * (N_re + i N_im).
// Browser-scale choices: small tanh net, central differences for dc1/dt, collocation points on even
// quadrature nodes (exact Simpson coverage), Adam warm-up then L-BFGS.
import { linspace, kernelFn } from './model.js';
import { mulberry32 } from './qsim.js';

function gaussRand(rng) {
  const u = Math.max(rng(), 1e-12), v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Composite-Simpson lower-triangular weights (port of build_simpson_weights). */
export function simpsonWeights(tC, tQ) {
  const Nc = tC.length, Nq = tQ.length, dt = tQ[1] - tQ[0];
  const W = Array.from({ length: Nc }, () => new Float64Array(Nq));
  for (let i = 0; i < Nc; i++) {
    let n = 0;
    for (let j = 0; j < Nq; j++) if (tQ[j] <= tC[i] + 1e-10) n++;
    if (n < 2) continue;
    if (n < 3) { W[i][0] = dt / 2; W[i][1] = dt / 2; continue; }
    if (n % 2 === 1) for (let j = 0; j < n; j++) W[i][j] = (j === 0 || j === n - 1 ? 1 : j % 2 ? 4 : 2) * (dt / 3);
    else {
      W[i][0] = dt / 3;
      for (let j = 1; j < n - 2; j++) W[i][j] = (j % 2 ? 4 : 2) * (dt / 3);
      W[i][n - 2] = dt / 3 + dt / 2; W[i][n - 1] = dt / 2;
    }
  }
  return W;
}

export function createPINN({ spec, tMax, width = 24, depth = 2, nColloc = 60, adamEpochs = 500, lr = 1e-2, seed = 7, eps = 1e-3, lbfgsMemory = 12 }) {
  const complex = Math.abs(spec.delta || 0) > 0;
  const NO = complex ? 2 : 1;
  const rng = mulberry32(seed);
  const sizes = [1, ...Array(depth).fill(width), NO];
  const L = sizes.length - 1;
  const offsets = [];
  let nParams = 0;
  for (let l = 0; l < L; l++) { const nw = sizes[l] * sizes[l + 1]; offsets.push({ w: nParams, b: nParams + nw }); nParams += nw + sizes[l + 1]; }
  const theta = new Float64Array(nParams);
  for (let l = 0; l < L; l++) {
    const s = Math.sqrt(2 / (sizes[l] + sizes[l + 1]));
    for (let i = 0; i < sizes[l] * sizes[l + 1]; i++) theta[offsets[l].w + i] = s * gaussRand(rng);
  }

  const tauQ = linspace(0, 1, 2 * nColloc + 1);
  const tauC = Float64Array.from({ length: nColloc }, (_, k) => tauQ[2 * (k + 1)]);
  const nQuad = tauQ.length;
  const tQ = tauQ.map((x) => x * tMax), tC = tauC.map((x) => x * tMax);
  const Ws = simpsonWeights(tC, tQ);
  const f = kernelFn(spec);
  const WFr = Ws.map((row, i) => row.map((w, j) => (w ? w * f(tC[i] - tQ[j])[0] : 0)));
  const WFi = Ws.map((row, i) => row.map((w, j) => (w ? w * f(tC[i] - tQ[j])[1] : 0)));

  const P = nQuad + 2 * nColloc;
  const X = new Float64Array(P);
  X.set(tauQ, 0);
  for (let i = 0; i < nColloc; i++) { X[nQuad + i] = tauC[i] + eps; X[nQuad + nColloc + i] = tauC[i] - eps; }

  function forward(th, taus) {
    const xs = Float64Array.from(taus, (t) => 2 * t - 1);
    const acts = [xs];
    let h = xs;
    for (let l = 0; l < L; l++) {
      const nin = sizes[l], nout = sizes[l + 1], wo = offsets[l].w, bo = offsets[l].b, n = h.length / nin;
      const out = new Float64Array(n * nout);
      for (let p = 0; p < n; p++) for (let o = 0; o < nout; o++) {
        let s = th[bo + o];
        for (let k = 0; k < nin; k++) s += h[p * nin + k] * th[wo + k * nout + o];
        out[p * nout + o] = l < L - 1 ? Math.tanh(s) : s;
      }
      acts.push(out);
      h = out;
    }
    return acts;
  }

  function lossGrad(th) {
    const acts = forward(th, X), N = acts[L];
    const cr = Float64Array.from(X, (tau, p) => 1 + tau * N[p * NO]);
    const ci = complex ? Float64Array.from(X, (tau, p) => tau * N[p * NO + 1]) : new Float64Array(P);
    const rr = new Float64Array(nColloc), ri = new Float64Array(nColloc);
    let loss = 0, maxRes = 0;
    for (let i = 0; i < nColloc; i++) {
      let Ir = 0, Ii = 0;
      const a = WFr[i], b = WFi[i];
      for (let j = 0; j < nQuad; j++) { Ir += a[j] * cr[j] - b[j] * ci[j]; Ii += a[j] * ci[j] + b[j] * cr[j]; }
      const k = 2 * eps * tMax;
      rr[i] = (cr[nQuad + i] - cr[nQuad + nColloc + i]) / k + Ir;
      ri[i] = (ci[nQuad + i] - ci[nQuad + nColloc + i]) / k + Ii;
      const m2 = rr[i] * rr[i] + ri[i] * ri[i];
      loss += m2; maxRes = Math.max(maxRes, Math.sqrt(m2));
    }
    loss /= nColloc;
    const gr = new Float64Array(P), gi = new Float64Array(P);
    for (let i = 0; i < nColloc; i++) {
      const ar = (2 * rr[i]) / nColloc, ai = (2 * ri[i]) / nColloc, k = 2 * eps * tMax;
      gr[nQuad + i] += ar / k; gr[nQuad + nColloc + i] -= ar / k;
      gi[nQuad + i] += ai / k; gi[nQuad + nColloc + i] -= ai / k;
      const a = WFr[i], b = WFi[i];
      for (let j = 0; j < nQuad; j++) { gr[j] += ar * a[j] + ai * b[j]; gi[j] += -ar * b[j] + ai * a[j]; }
    }
    const g = new Float64Array(nParams);
    let delta = new Float64Array(P * NO);
    for (let p = 0; p < P; p++) { delta[p * NO] = gr[p] * X[p]; if (complex) delta[p * NO + 1] = gi[p] * X[p]; }
    for (let l = L - 1; l >= 0; l--) {
      const nin = sizes[l], nout = sizes[l + 1], hin = acts[l], wo = offsets[l].w, bo = offsets[l].b;
      for (let p = 0; p < P; p++) for (let o = 0; o < nout; o++) {
        const d = delta[p * nout + o];
        g[bo + o] += d;
        for (let k = 0; k < nin; k++) g[wo + k * nout + o] += d * hin[p * nin + k];
      }
      if (l > 0) {
        const nd = new Float64Array(P * nin);
        for (let p = 0; p < P; p++) for (let k = 0; k < nin; k++) {
          let s = 0;
          for (let o = 0; o < nout; o++) s += delta[p * nout + o] * th[wo + k * nout + o];
          const a = hin[p * nin + k];
          nd[p * nin + k] = s * (1 - a * a);
        }
        delta = nd;
      }
    }
    return { loss, maxRes, grad: g };
  }

  const m = new Float64Array(nParams), v = new Float64Array(nParams);
  let iter = 0, adamT = 0, cur = null;
  const S = [], Y = [];
  const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

  function adamStep() {
    const { loss, maxRes, grad } = lossGrad(theta);
    adamT++;
    const lrNow = lr * (0.1 + 0.45 * (1 + Math.cos((Math.PI * adamT) / adamEpochs)));
    const bc1 = 1 - 0.9 ** adamT, bc2 = 1 - 0.999 ** adamT;
    for (let i = 0; i < nParams; i++) {
      m[i] = 0.9 * m[i] + 0.1 * grad[i];
      v[i] = 0.999 * v[i] + 0.001 * grad[i] * grad[i];
      theta[i] -= (lrNow * (m[i] / bc1)) / (Math.sqrt(v[i] / bc2) + 1e-8);
    }
    return { loss, maxRes };
  }
  function lbfgsStep() {
    if (!cur) cur = lossGrad(theta);
    const g = cur.grad, q = Float64Array.from(g), alpha = new Array(S.length);
    for (let k = S.length - 1; k >= 0; k--) { const a = dot(S[k], q) / dot(Y[k], S[k]); alpha[k] = a; for (let i = 0; i < nParams; i++) q[i] -= a * Y[k][i]; }
    const scale = S.length ? dot(S.at(-1), Y.at(-1)) / dot(Y.at(-1), Y.at(-1)) : 0.1 / Math.sqrt(dot(g, g) + 1e-300);
    for (let i = 0; i < nParams; i++) q[i] *= scale;
    for (let k = 0; k < S.length; k++) { const b = dot(Y[k], q) / dot(Y[k], S[k]); for (let i = 0; i < nParams; i++) q[i] += S[k][i] * (alpha[k] - b); }
    const d = q.map((x) => -x);
    let gd = dot(g, d);
    if (!(gd < 0)) { S.length = 0; Y.length = 0; const sc = 0.1 / Math.sqrt(dot(g, g) + 1e-300); for (let i = 0; i < nParams; i++) d[i] = -sc * g[i]; gd = dot(g, d); }
    let step = 1, next = null, trial = null;
    for (let ls = 0; ls < 20; ls++) {
      trial = theta.map((x, i) => x + step * d[i]);
      const c = lossGrad(trial);
      if (Number.isFinite(c.loss) && c.loss <= cur.loss + 1e-4 * step * gd) { next = c; break; }
      step *= 0.5;
    }
    if (!next) { S.length = 0; Y.length = 0; return { loss: cur.loss, maxRes: cur.maxRes }; }
    const s = trial.map((x, i) => x - theta[i]), y = next.grad.map((x, i) => x - g[i]);
    if (dot(s, y) > 1e-10 * Math.sqrt(dot(s, s) * dot(y, y))) { S.push(s); Y.push(y); if (S.length > lbfgsMemory) { S.shift(); Y.shift(); } }
    theta.set(trial);
    cur = next;
    return { loss: cur.loss, maxRes: cur.maxRes };
  }
  function step() { iter++; const ph = iter <= adamEpochs ? 'adam' : 'lbfgs'; return { ...(ph === 'adam' ? adamStep() : lbfgsStep()), iter, phase: ph }; }
  function c1At(taus) {
    const out = forward(theta, taus)[L];
    return { cr: Float64Array.from(taus, (t, i) => 1 + t * out[i * NO]), ci: Float64Array.from(taus, (t, i) => (complex ? t * out[i * NO + 1] : 0)) };
  }
  return { step, c1At, nParams, nQuad, nColloc, complex, get iter() { return iter; } };
}
