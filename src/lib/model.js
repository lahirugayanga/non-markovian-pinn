// Physics core for the assumption explorer.
// Units: lambda = 1 (time in 1/lambda). Complex numbers are [re, im] pairs or split arrays.
// Equation numbers refer to the IEEE TNSE manuscript.

export const linspace = (a, b, n) => Float64Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));

// ---------- closed forms (A1–A7 all hold) ----------
/** Eq. (14)/(15)/(46): exact resonant amplitude for the Lorentzian bath. */
export function c1Exact(t, R, lam = 1) {
  const q = 1 - 2 * R;
  const e = Math.exp((-lam * t) / 2);
  if (Math.abs(q) < 1e-12) return e * (1 + (lam * t) / 2);
  if (q > 0) { const D = Math.sqrt(q), x = (lam * t * D) / 2; return e * (Math.cosh(x) + Math.sinh(x) / D); }
  const d = Math.sqrt(-q), x = (lam * t * d) / 2;
  return e * (Math.cos(x) + Math.sin(x) / d);
}
/** Zeros of c1 for R > 1/2 (corrected form of Eq. (23): arctan(sqrt(2R-1))). */
export function c1Zeros(R, tMax) {
  if (R <= 0.5) return [];
  const d = Math.sqrt(2 * R - 1), out = [];
  for (let n = 1; n < 500; n++) { const t = (2 / d) * (n * Math.PI - Math.atan(d)); if (t > tMax) break; out.push(t); }
  return out;
}
export const tMaxForR = (R) => Math.max(20, Math.min((6 * Math.PI) / Math.sqrt(Math.abs(2 * R - 1)), 50));

// ---------- memory kernels f(tau), complex with detuning (A6 / A7 relaxed) ----------
/**
 * kernel spec: { kind: 'lorentzian'|'gaussian'|'bilorentzian', R, delta, w2, lam2 }
 *  - Lorentzian (Eq. 13):   f = (g0 lam/2) e^{-(lam - i delta) tau}
 *  - Gaussian (App. B):     f = A e^{-s^2 tau^2/2} e^{i delta tau}, A = g0 lam/2, s = lam sqrt(pi/2)
 *  - bi-Lorentzian:         two exponentials, total integrated memory kept at g0/2
 */
export function kernelFn({ kind = 'lorentzian', R, delta = 0, w2 = 0.5, lam2 = 4 }) {
  const g0 = R;
  if (kind === 'gaussian') {
    const A = g0 / 2, s2 = Math.PI / 2;
    return (tau) => { const m = A * Math.exp((-s2 * tau * tau) / 2); return [m * Math.cos(delta * tau), m * Math.sin(delta * tau)]; };
  }
  if (kind === 'bilorentzian') {
    const a1 = (g0 * (1 - w2)) / 2, a2 = (g0 * w2 * lam2) / 2;
    return (tau) => { const m = a1 * Math.exp(-tau) + a2 * Math.exp(-lam2 * tau); return [m * Math.cos(delta * tau), m * Math.sin(delta * tau)]; };
  }
  return (tau) => { const m = (g0 / 2) * Math.exp(-tau); return [m * Math.cos(delta * tau), m * Math.sin(delta * tau)]; };
}
/** Spectral density J(omega) as a function of detuning from the cavity centre (real). */
export function spectralFn({ kind = 'lorentzian', R, w2 = 0.5, lam2 = 4 }) {
  const g0 = R;
  if (kind === 'gaussian') { const A = g0 / 2, s = Math.sqrt(Math.PI / 2); return (d) => (A / (s * Math.sqrt(2 * Math.PI))) * Math.exp((-d * d) / (2 * s * s)); }
  if (kind === 'bilorentzian') return (d) => ((g0 * (1 - w2)) / (2 * Math.PI)) / (d * d + 1) + ((g0 * w2 * lam2 * lam2) / (2 * Math.PI)) / (d * d + lam2 * lam2);
  return (d) => (g0 / (2 * Math.PI)) / (d * d + 1);
}

// ---------- solvers ----------
/** Direct Volterra solve of Eq. (11), complex kernel, trapezoid in memory + time. Returns c and dc/dt = -I. */
export function solveVolterra(spec, tMax, n) {
  const f = kernelFn(spec);
  const h = tMax / (n - 1);
  const fr = new Float64Array(n), fi = new Float64Array(n);
  for (let k = 0; k < n; k++) { const v = f(k * h); fr[k] = v[0]; fi[k] = v[1]; }
  const cr = new Float64Array(n), ci = new Float64Array(n), dr = new Float64Array(n), di = new Float64Array(n);
  cr[0] = 1;
  let Ir = 0, Ii = 0;
  const f0 = fr[0]; // real
  for (let m = 0; m < n - 1; m++) {
    const p = m + 1;
    let Sr = 0.5 * (fr[p] * cr[0] - fi[p] * ci[0]), Si = 0.5 * (fr[p] * ci[0] + fi[p] * cr[0]);
    for (let k = 1; k <= m; k++) {
      const a = fr[p - k], b = fi[p - k];
      Sr += a * cr[k] - b * ci[k];
      Si += a * ci[k] + b * cr[k];
    }
    Sr *= h; Si *= h;
    const den = 1 + (h * h * f0) / 4;
    cr[p] = (cr[m] - (h / 2) * (Ir + Sr)) / den;
    ci[p] = (ci[m] - (h / 2) * (Ii + Si)) / den;
    dr[m] = -Ir; di[m] = -Ii;
    Ir = Sr + (h / 2) * f0 * cr[p];
    Ii = Si + (h / 2) * f0 * ci[p];
  }
  dr[n - 1] = -Ir; di[n - 1] = -Ii;
  return { t: linspace(0, tMax, n), cr, ci, dr, di };
}

/**
 * Auxiliary-ODE (pseudomode) system, Eq. (20), generalised to complex detuning and to
 * K exponentials: c' = -sum_k a_k v_k,  v_k' = c - (lam_k - i delta) v_k.  RK4.
 * Returns null when the kernel has no finite pseudomode embedding (Gaussian).
 */
export function solveAux(spec, tMax, n) {
  const { kind = 'lorentzian', R, delta = 0, w2 = 0.5, lam2 = 4 } = spec;
  let modes;
  if (kind === 'lorentzian') modes = [{ a: R / 2, lam: 1 }];
  else if (kind === 'bilorentzian') modes = [{ a: (R * (1 - w2)) / 2, lam: 1 }, { a: (R * w2 * lam2) / 2, lam: lam2 }];
  else return null;
  const K = modes.length, dim = 2 + 2 * K;
  const h = tMax / (n - 1);
  const rhs = (y) => {
    const out = new Float64Array(dim);
    for (let k = 0; k < K; k++) {
      const vr = y[2 + 2 * k], vi = y[3 + 2 * k], { a, lam } = modes[k];
      out[0] -= a * vr; out[1] -= a * vi;
      // v' = c - (lam - i delta) v
      out[2 + 2 * k] = y[0] - (lam * vr + delta * vi);
      out[3 + 2 * k] = y[1] - (lam * vi - delta * vr);
    }
    return out;
  };
  const cr = new Float64Array(n), ci = new Float64Array(n);
  let y = new Float64Array(dim); y[0] = 1;
  cr[0] = 1;
  const axpy = (a, x, s) => a.map((v, i) => v + s * x[i]);
  for (let i = 0; i < n - 1; i++) {
    const k1 = rhs(y), k2 = rhs(axpy(y, k1, h / 2)), k3 = rhs(axpy(y, k2, h / 2)), k4 = rhs(axpy(y, k3, h));
    y = y.map((v, j) => v + (h / 6) * (k1[j] + 2 * k2[j] + 2 * k3[j] + k4[j]));
    cr[i + 1] = y[0]; ci[i + 1] = y[1];
  }
  return { t: linspace(0, tMax, n), cr, ci, nvars: 1 + K };
}

/** Time-local generator, Eq. (21): gamma = -2 Re(c'/c), S = -2 Im(c'/c). */
export function tclRates(cr, ci, dr, di) {
  const n = cr.length, g = new Float64Array(n), S = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const m = cr[i] * cr[i] + ci[i] * ci[i];
    const qr = (dr[i] * cr[i] + di[i] * ci[i]) / m, qi = (di[i] * cr[i] - dr[i] * ci[i]) / m;
    g[i] = m > 1e-300 ? -2 * qr : NaN; S[i] = m > 1e-300 ? -2 * qi : NaN;
  }
  return { gamma: g, S };
}

/**
 * Integrate the time-local equation for the amplitude, c' = -(gamma + iS)/2 * c, with fixed-step RK4
 * using tabulated rates (linear interpolation). This is what a TCL-based solver/PINN residual sees;
 * it breaks down at the poles of gamma (assumption A10).
 */
export function integrateTCL(t, gamma, S) {
  const n = t.length, h = t[1] - t[0];
  const at = (arr, x) => { const s = x / h, i = Math.min(n - 2, Math.max(0, Math.floor(s))), w = s - i; return arr[i] * (1 - w) + arr[i + 1] * w; };
  const cr = new Float64Array(n), ci = new Float64Array(n);
  cr[0] = 1;
  let yr = 1, yi = 0, broken = false;
  const f = (x, a, b) => { const gr = -at(gamma, x) / 2, gi = -at(S, x) / 2; return [gr * a - gi * b, gr * b + gi * a]; };
  for (let i = 0; i < n - 1; i++) {
    if (broken) { cr[i + 1] = NaN; ci[i + 1] = NaN; continue; }
    const x = t[i];
    const k1 = f(x, yr, yi), k2 = f(x + h / 2, yr + (h / 2) * k1[0], yi + (h / 2) * k1[1]);
    const k3 = f(x + h / 2, yr + (h / 2) * k2[0], yi + (h / 2) * k2[1]), k4 = f(x + h, yr + h * k3[0], yi + h * k3[1]);
    yr += (h / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
    yi += (h / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
    if (!Number.isFinite(yr) || !Number.isFinite(yi) || Math.hypot(yr, yi) > 10) broken = true;
    cr[i + 1] = broken ? NaN : yr; ci[i + 1] = broken ? NaN : yi;
  }
  return { cr, ci };
}

/**
 * Finite temperature (A2 relaxed): second-order TCL (Born) with thermal rates
 * gamma_down = (n+1) gamma2(t), gamma_up = n gamma2(t), gamma2(t) = 2 Re int_0^t f.
 * Valid only for weak coupling; gamma2 >= 0 so it cannot show revivals.
 * Returns eta(t) = exp(-(2n+1) Gamma(t)) and the steady excited fraction pInf.
 */
export function thermalTCL2(spec, tMax, n, nbar) {
  const f = kernelFn(spec);
  const t = linspace(0, tMax, n), h = t[1] - t[0];
  const g2 = new Float64Array(n), Gam = new Float64Array(n);
  let cum = 0;
  for (let i = 1; i < n; i++) {
    const a = f(t[i - 1])[0], b = f(t[i])[0];
    cum += (h / 2) * (a + b);
    g2[i] = 2 * cum;
    Gam[i] = Gam[i - 1] + (h / 2) * (g2[i - 1] + g2[i]);
  }
  const eta = Gam.map((G) => Math.exp(-(2 * nbar + 1) * G));
  return { t, eta, gamma2: g2, pInf: nbar / (2 * nbar + 1) };
}

// ---------- two-qubit observables (A8 / A9 relaxed) ----------
// 4x4 complex density matrices as { re: Float64Array(16), im: Float64Array(16) }, basis |00>,|01>,|10>,|11>
// with qubit A (system, first) and B (ancilla, second).
const idx = (a, b) => 2 * a + b;

/** Single-qubit Kraus operators: amplitude damping with complex c1 (Eq. 16 dilation). */
export function adKraus(cr, ci) {
  const s = Math.sqrt(Math.max(0, 1 - (cr * cr + ci * ci)));
  return [
    { re: [1, 0, 0, cr], im: [0, 0, 0, ci] },
    { re: [0, s, 0, 0], im: [0, 0, 0, 0] },
  ];
}
/** Generalised amplitude damping (Nielsen & Chuang) with coherence factor sqrt(eta) and excited steady fraction pInf. */
export function gadKraus(eta, pInf) {
  const p = 1 - pInf, g = 1 - eta, a = Math.sqrt(p), b = Math.sqrt(1 - p);
  return [
    { re: [a, 0, 0, a * Math.sqrt(1 - g)], im: [0, 0, 0, 0] },
    { re: [0, a * Math.sqrt(g), 0, 0], im: [0, 0, 0, 0] },
    { re: [b * Math.sqrt(1 - g), 0, 0, b], im: [0, 0, 0, 0] },
    { re: [0, 0, b * Math.sqrt(g), 0], im: [0, 0, 0, 0] },
  ];
}
function initialState(alpha) {
  const re = new Float64Array(16), im = new Float64Array(16);
  const v = [Math.cos(alpha), 0, 0, Math.sin(alpha)];
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) re[4 * i + j] = v[i] * v[j];
  return { re, im };
}
/** Apply a single-qubit channel (Kraus list) to qubit q (0 = A, 1 = B) of a 4x4 state. */
function applyChannel(rho, kraus, q) {
  const re = new Float64Array(16), im = new Float64Array(16);
  for (const K of kraus) {
    // full operator on 2 qubits
    const Fr = new Float64Array(16), Fi = new Float64Array(16);
    for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) for (let c = 0; c < 2; c++) for (let d = 0; d < 2; d++) {
      const row = q === 0 ? idx(a, b) : idx(b, a), col = q === 0 ? idx(c, d) : idx(d, c);
      if (b !== d) continue;
      Fr[4 * row + col] = K.re[2 * a + c]; Fi[4 * row + col] = K.im[2 * a + c];
    }
    // F rho F^dagger
    const Tr = new Float64Array(16), Ti = new Float64Array(16);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      let sr = 0, si = 0;
      for (let k = 0; k < 4; k++) {
        const ar = Fr[4 * i + k], ai = Fi[4 * i + k], br = rho.re[4 * k + j], bi = rho.im[4 * k + j];
        sr += ar * br - ai * bi; si += ar * bi + ai * br;
      }
      Tr[4 * i + j] = sr; Ti[4 * i + j] = si;
    }
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      let sr = 0, si = 0;
      for (let k = 0; k < 4; k++) {
        const ar = Tr[4 * i + k], ai = Ti[4 * i + k], br = Fr[4 * j + k], bi = -Fi[4 * j + k]; // conj(F)^T
        sr += ar * br - ai * bi; si += ar * bi + ai * br;
      }
      re[4 * i + j] += sr; im[4 * i + j] += si;
    }
  }
  return { re, im };
}
/**
 * Observables at one time: fidelity with the initial state, Bell-projector witness f_Phi (Eq. 33,
 * what the hardware measures), concurrence, and the three Pauli correlators (Eqs. 50-55).
 */
export function observables(kraus, alpha, dual) {
  let rho = applyChannel(initialState(alpha), kraus, 0);
  if (dual) rho = applyChannel(rho, kraus, 1);
  const r = rho.re, m = rho.im;
  const ca = Math.cos(alpha), sa = Math.sin(alpha);
  const Finit = ca * ca * r[0] + sa * sa * r[15] + 2 * ca * sa * r[3];
  const fPhi = 0.5 * (r[0] + r[15] + 2 * r[3]);
  const c03 = Math.hypot(r[3], m[3]), c12 = Math.hypot(r[6], m[6]);
  const C = 2 * Math.max(0, c03 - Math.sqrt(Math.max(0, r[5] * r[10])), c12 - Math.sqrt(Math.max(0, r[0] * r[15])));
  const XX = 2 * (r[3] + r[6]), YY = 2 * (r[6] - r[3]), ZZ = r[0] - r[5] - r[10] + r[15];
  return { Finit, fPhi, C, XX, YY, ZZ, rho };
}

/** Bell fidelity under the paper's assumptions, Eq. (41). */
export const fidelityEq41 = (c) => ((1 + c) * (1 + c)) / 4;
