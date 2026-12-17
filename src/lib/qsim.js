// Small density-matrix simulator for the hardware circuits of Sec. III-B4 (<= 4 qubits).
// Qubit q is bit q of the basis index (Qiskit little-endian). Gate conventions follow Qiskit:
// U(theta, phi, lam) = [[cos(theta/2), -e^{i lam} sin(theta/2)], [e^{i phi} sin(theta/2), e^{i(phi+lam)} cos(theta/2)]],
// cu(theta, phi, lam, gamma) = controlled-(e^{i gamma} U).

const C = (re, im = 0) => [re, im];
const s2 = Math.SQRT1_2;
export const GATES = {
  H: () => [[C(s2), C(s2)], [C(s2), C(-s2)]],
  X: () => [[C(0), C(1)], [C(1), C(0)]],
  SDG: () => [[C(1), C(0)], [C(0), C(0, -1)]],
  RY: (th) => [[C(Math.cos(th / 2)), C(-Math.sin(th / 2))], [C(Math.sin(th / 2)), C(Math.cos(th / 2))]],
  U: (th, ph, la) => [
    [C(Math.cos(th / 2)), C(-Math.cos(la) * Math.sin(th / 2), -Math.sin(la) * Math.sin(th / 2))],
    [C(Math.cos(ph) * Math.sin(th / 2), Math.sin(ph) * Math.sin(th / 2)), C(Math.cos(ph + la) * Math.cos(th / 2), Math.sin(ph + la) * Math.cos(th / 2))],
  ],
};
const cmul = (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];

/** Controlled version (control = first qubit in the op's qubit list) of a 2x2 matrix with global phase gamma. */
function controlled(U, gamma = 0) {
  const ph = [Math.cos(gamma), Math.sin(gamma)];
  // basis order of the op's local index: bit0 = control, bit1 = target
  const M = Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => C(0)));
  M[0][0] = C(1); M[2][2] = C(1); // control = 0 (local idx 0: c=0,t=0; idx 2: c=0,t=1)
  // control = 1: local idx 1 (t=0) and 3 (t=1)
  M[1][1] = cmul(ph, U[0][0]); M[1][3] = cmul(ph, U[0][1]);
  M[3][1] = cmul(ph, U[1][0]); M[3][3] = cmul(ph, U[1][1]);
  return M;
}

export function createState(n) {
  const d = 1 << n;
  const re = new Float64Array(d * d), im = new Float64Array(d * d);
  re[0] = 1;
  return { n, d, re, im };
}

/** rho -> U rho U^dagger for a k-qubit matrix U acting on `qubits` (local bit i <-> qubits[i]). */
function applyOp(st, U, qubits) {
  const { d, re, im } = st;
  const k = qubits.length, m = 1 << k;
  const mask = qubits.reduce((a, q) => a | (1 << q), 0);
  const local = (i) => qubits.reduce((a, q, b) => a | (((i >> q) & 1) << b), 0);
  const spread = (base, l) => qubits.reduce((a, q, b) => a | (((l >> b) & 1) << q), base);
  const bases = [];
  for (let i = 0; i < d; i++) if ((i & mask) === 0) bases.push(i);
  const tr = new Float64Array(d * d), ti = new Float64Array(d * d);
  // left multiply: rows
  for (const b of bases) {
    const rows = Array.from({ length: m }, (_, l) => spread(b, l));
    for (let col = 0; col < d; col++) {
      for (let a = 0; a < m; a++) {
        let sr = 0, si = 0;
        for (let c = 0; c < m; c++) {
          const u = U[a][c], r = rows[c] * d + col;
          sr += u[0] * re[r] - u[1] * im[r]; si += u[0] * im[r] + u[1] * re[r];
        }
        tr[rows[a] * d + col] = sr; ti[rows[a] * d + col] = si;
      }
    }
  }
  // right multiply by U^dagger: columns
  for (const b of bases) {
    const cols = Array.from({ length: m }, (_, l) => spread(b, l));
    for (let row = 0; row < d; row++) {
      for (let a = 0; a < m; a++) {
        let sr = 0, si = 0;
        for (let c = 0; c < m; c++) {
          const u = U[a][c]; // (U^dagger)_{c,a} = conj(U_{a,c})
          const r = row * d + cols[c];
          sr += tr[r] * u[0] + ti[r] * u[1]; si += ti[r] * u[0] - tr[r] * u[1];
        }
        re[row * d + cols[a]] = sr; im[row * d + cols[a]] = si;
      }
    }
  }
  void local;
}

/** Two-qubit depolarizing: rho -> (1-p) rho + p (I/4 (x) Tr_ab rho). */
function depolarize2(st, p, a, b) {
  if (p <= 0) return;
  const { d, re, im } = st;
  const mask = (1 << a) | (1 << b);
  const outR = new Float64Array(d * d), outI = new Float64Array(d * d);
  for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) {
    const k = i * d + j;
    outR[k] = (1 - p) * re[k]; outI[k] = (1 - p) * im[k];
    if ((i & mask) !== (j & mask)) continue;
    const bi = i & ~mask, bj = j & ~mask;
    let sr = 0, si = 0;
    for (const l of [0, 1 << a, 1 << b, mask]) { sr += re[(bi | l) * d + (bj | l)]; si += im[(bi | l) * d + (bj | l)]; }
    outR[k] += (p / 4) * sr; outI[k] += (p / 4) * si;
  }
  st.re.set(outR); st.im.set(outI);
}

/**
 * Build the witness circuit (Fig. 3) for one time point, honouring relaxed assumptions:
 *  - A8 off: RY(2 alpha) instead of H prepares cos(a)|00> + sin(a)|11>
 *  - A7 off: complex c1 -> cu(2 arccos|c1|, 0, 0, arg c1)
 *  - A9 off: a second environment qubit damps the ancilla too
 * Qubits: 0 = sys, 1 = env, 2 = anc, 3 = env_B (only when dual).
 */
export function buildCircuit({ cr, ci = 0, alpha = Math.PI / 4, bell = true, dual = false, basis = 'zz' }) {
  const mag = Math.min(1, Math.hypot(cr, ci));
  const theta = 2 * Math.acos(mag);
  const gamma = Math.abs(ci) > 1e-12 || cr < 0 ? Math.atan2(ci, cr) : 0;
  // Real negative c1 is encoded by theta in (pi, 2pi] in the paper's code (2 arccos c1); keep that form when real.
  const realC = Math.abs(ci) <= 1e-12;
  const th = realC ? 2 * Math.acos(Math.max(-1, Math.min(1, cr))) : theta;
  const g = realC ? 0 : gamma;
  const ops = [];
  ops.push(bell ? { g: 'H', q: [0], stage: 1 } : { g: 'RY', q: [0], p: [2 * alpha], stage: 1 });
  ops.push({ g: 'CX', q: [0, 2], stage: 1 });
  ops.push({ g: 'CU', q: [0, 1], p: [th, 0, 0, g], stage: 2 });
  ops.push({ g: 'CX', q: [1, 0], stage: 2 });
  if (dual) {
    ops.push({ g: 'CU', q: [2, 3], p: [th, 0, 0, g], stage: 2 });
    ops.push({ g: 'CX', q: [3, 2], stage: 2 });
  }
  if (basis === 'xx') ops.push({ g: 'H', q: [0], stage: 3 }, { g: 'H', q: [2], stage: 3 });
  if (basis === 'yy') ops.push({ g: 'SDG', q: [0], stage: 3 }, { g: 'H', q: [0], stage: 3 }, { g: 'SDG', q: [2], stage: 3 }, { g: 'H', q: [2], stage: 3 });
  return { n: dual ? 4 : 3, ops, theta: th, gamma: g, measured: [0, 2] };
}

/** Run a circuit: returns outcome probabilities over (sys, anc) as [p00, p01, p10, p11] with key = anc*2 + sys (Qiskit 'c1c0'). */
export function runCircuit(circ, noise = {}) {
  const { p2 = 0, readout = 0 } = noise;
  const st = createState(circ.n);
  for (const op of circ.ops) {
    if (op.g === 'CX') { applyOp(st, controlled(GATES.X()), op.q); depolarize2(st, p2, op.q[0], op.q[1]); }
    else if (op.g === 'CU') { const [th, ph, la, ga] = op.p; applyOp(st, controlled(GATES.U(th, ph, la), ga), op.q); depolarize2(st, p2, op.q[0], op.q[1]); }
    else if (op.g === 'RY') applyOp(st, GATES.RY(op.p[0]), op.q);
    else applyOp(st, GATES[op.g](), op.q);
  }
  const [qs, qa] = circ.measured;
  const p = [0, 0, 0, 0];
  for (let i = 0; i < st.d; i++) p[((i >> qa) & 1) * 2 + ((i >> qs) & 1)] += st.re[i * st.d + i];
  if (readout > 0) { // symmetric assignment error on each measured bit
    const q = [0, 0, 0, 0], e = readout;
    for (let k = 0; k < 4; k++) for (let o = 0; o < 4; o++) {
      const f0 = (k & 1) === (o & 1) ? 1 - e : e, f1 = (k >> 1) === (o >> 1) ? 1 - e : e;
      q[o] += p[k] * f0 * f1;
    }
    return q;
  }
  return p;
}

/** Multinomial sampling of `shots` outcomes. Counts keyed like the hardware CSV: [n00, n01, n10, n11]. */
export function sampleCounts(p, shots, rng) {
  const cdf = [p[0], p[0] + p[1], p[0] + p[1] + p[2]];
  const n = [0, 0, 0, 0];
  for (let s = 0; s < shots; s++) { const u = rng(); n[u < cdf[0] ? 0 : u < cdf[1] ? 1 : u < cdf[2] ? 2 : 3]++; }
  return n;
}
/** Parity expectation, Eq. (38). */
export const parity = (n) => (n[0] + n[3] - n[1] - n[2]) / (n[0] + n[1] + n[2] + n[3]);
/** Witness from the three correlators, Eq. (35). */
export const witness = (xx, yy, zz) => 0.25 * (1 + xx - yy + zz);

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
