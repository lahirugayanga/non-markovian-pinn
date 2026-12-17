// Turns the assumption switches into a concrete model configuration and a method-applicability matrix.
import { ASSUMPTIONS } from '../paper.js';

export const DEFAULT_ASM = {
  on: Object.fromEntries(ASSUMPTIONS.map((a) => [a.id, true])),
  kernel: 'gaussian', delta: 0.8, w2: 0.5, lam2: 4, alpha: 0.35, nbar: 0.5, R: 2,
};

export const PRESETS = [
  { id: 'paper', label: 'Paper setting', set: {} },
  { id: 'detuned', label: 'Detuned bath (A7 off)', set: { A7: false }, params: { delta: 0.8 } },
  { id: 'gauss', label: 'Gaussian bath (A6 off)', set: { A6: false }, params: { kernel: 'gaussian' } },
  { id: 'partial', label: 'Partially entangled (A8 off)', set: { A8: false }, params: { alpha: 0.35 } },
  { id: 'dual', label: 'Both qubits damped (A9 off)', set: { A9: false } },
  { id: 'thermal', label: 'Thermal bath (A2 off)', set: { A2: false }, params: { nbar: 0.5, R: 0.2 } },
  { id: 'tcl', label: 'TCL breakdown', set: {}, params: { R: 2 } },
];

export function deriveConfig(asm, R = asm.R) {
  const on = asm.on;
  const scopeBreak = ['A1', 'A3', 'A5'].filter((k) => !on[k]);
  const a4Implied = !on.A2 || !on.A3; // A4 follows from A2 + A3
  let mode = 'exact';
  if (scopeBreak.length) mode = 'outside';
  else if (!on.A2) mode = 'thermal';
  else if (!on.A4) mode = 'outside';
  const spec = { kind: on.A6 ? 'lorentzian' : asm.kernel, R, delta: on.A7 ? 0 : asm.delta, w2: asm.w2, lam2: asm.lam2 };
  const alpha = on.A8 ? Math.PI / 4 : asm.alpha;
  const dual = !on.A9;
  const paper = Object.values(on).every(Boolean);
  const outsideBy = [...scopeBreak, ...(!on.A4 && on.A2 && on.A3 ? ['A4'] : [])];
  return { mode, spec, alpha, dual, paper, assumeA10: on.A10, a4Implied, outsideBy, nbar: asm.nbar, on };
}

/**
 * Applicability of each method under the current switches (paper Table I, extended).
 * state: 'ok' | 'mod' (works with a modification) | 'no' | 'approx'
 */
export function methodMatrix(cfg, a10) {
  const { mode, spec, on } = cfg;
  const rows = [];
  const outside = mode === 'outside';
  const thermal = mode === 'thermal';
  const base = (id, name, eq) => ({ id, name, eq });
  const kill = (why) => ({ state: 'no', note: why });
  const scopeNote = outside ? `Outside the model: ${cfg.outsideBy.join(', ')} off` : 'Requires A2 (zero temperature)';

  // Exact closed form
  let s;
  if (outside || thermal) s = kill(scopeNote);
  else if (!on.A6) s = kill('Eq. (14) needs the Lorentzian kernel (A6)');
  else if (!on.A7) s = kill('Eq. (14) as written needs δ = 0 (A7); a complex-d generalisation exists');
  else s = { state: 'ok', note: 'Laplace-transform solution' };
  rows.push({ ...base('exact', 'Exact closed form', 'Eq. (14)'), ...s });

  // Auxiliary ODE
  if (outside || thermal) s = kill(scopeNote);
  else if (!on.A6 && spec.kind === 'gaussian') s = kill('Gaussian kernel has no finite pseudomode embedding (ḟ = −σ²τ f)');
  else if (!on.A6 && spec.kind === 'bilorentzian') s = { state: 'mod', note: 'Extended to 2 auxiliary variables (3-variable system)' };
  else s = { state: 'ok', note: '{c₁, v} system, singularity-free' };
  if (s.state !== 'no' && !on.A7) s = { state: 'mod', note: `${s.state === 'mod' ? s.note + '; ' : ''}complex variables (δ ≠ 0)` };
  rows.push({ ...base('aux', 'Auxiliary ODE (RK45)', 'Eq. (20)'), ...s });

  // TCL master equation
  if (outside || thermal) s = kill(scopeNote);
  else if (!on.A10) s = kill('Requires A10: γ(t) undefined where c₁ = 0');
  else if (a10 && a10.violated) s = { state: 'no', note: `A10 violated: c₁ = 0 at λt ≈ ${a10.zeros.slice(0, 3).map((z) => z.toFixed(2)).join(', ')}${a10.zeros.length > 3 ? ', …' : ''}` };
  else s = { state: !on.A7 ? 'mod' : 'ok', note: !on.A7 ? `Lamb shift S(t) ≠ 0; min |c₁| = ${a10 ? a10.minAbs.toExponential(1) : '—'}` : 'γ(t) finite on this window' };
  rows.push({ ...base('tcl', 'Time-local master equation', 'Eq. (22)'), ...s });

  // PINN
  if (outside || thermal) s = kill(scopeNote);
  else if (!on.A7) s = { state: 'mod', note: 'Two-output (Re, Im) head for complex c₁' };
  else s = { state: 'ok', note: !on.A6 ? 'Kernel swap only; network and loss unchanged' : 'Paper configuration' };
  rows.push({ ...base('pinn', 'Integro-differential PINN', 'Eq. (27)'), ...s });

  // Volterra
  if (outside || thermal) s = kill(scopeNote);
  else s = { state: 'ok', note: 'Kernel-agnostic, O(N²) reference' };
  rows.push({ ...base('volterra', 'Direct Volterra solve', 'App. B'), ...s });

  if (thermal) rows.push({ ...base('tcl2', 'Thermal TCL2 (Born) approximation', 'not in paper'), state: 'approx', note: 'Weak coupling only; no revivals' });

  // Observable mapping and hardware circuit
  const obsIssues = [!on.A7 && 'use Eq. (40) (complex c₁)', !on.A8 && 'witness ≠ fidelity (Prop. 1 fails)', !on.A9 && 'two-sided channel'].filter(Boolean);
  rows.push({ ...base('obs', 'F(t) = (1 + c₁)²/4 = f_Φ', 'Eq. (41), Prop. 1'), ...(outside ? kill(scopeNote) : obsIssues.length ? { state: 'no', note: obsIssues.join('; ') } : { state: thermal ? 'approx' : 'ok', note: thermal ? 'F = (1 + √η)²/4 under the approximation' : 'Witness equals Bell fidelity' }) });
  const circIssues = [!on.A7 && 'CU(…, γ = arg c₁)', !on.A8 && 'RY(2α) preparation', !on.A9 && '4th qubit for ancilla damping'].filter(Boolean);
  rows.push({ ...base('circuit', 'Hardware witness circuit', 'Sec. III-B4'), ...(outside || thermal ? kill(thermal ? 'Needs a generalised amplitude-damping circuit' : scopeNote) : circIssues.length ? { state: 'mod', note: circIssues.join('; ') } : { state: 'ok', note: !on.A6 ? 'Circuit only needs c₁(t): kernel-agnostic' : 'Fig. 3 circuits' }) });
  return rows;
}
