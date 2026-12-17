// Reference content extracted from the IEEE TNSE manuscript
// "Physics-Informed Neural Networks-Based Non-Markovian Channel Modeling for Quantum Communication
//  Networks with Real Quantum Hardware Verification".

/**
 * Assumptions [A1]–[A10] (Sec. III-A2, III-A3b, III-A3d, III-B5; Table I).
 * `relax` describes what the explorer does when the switch is turned off.
 */
export const ASSUMPTIONS = [
  { id: 'A1', name: 'Two-level system', content: 'H_S = (ω₀/2) σ_z', section: 'III-A2',
    paper: 'Restricts the system to a single qubit with two energy levels.',
    relax: 'scope',
    off: 'A multi-level emitter (e.g. a transmon’s |2⟩ level) adds further amplitudes coupled to the same reservoir. c₁ no longer obeys the single scalar equation (11), so none of the methods in Table I applies as written.' },
  { id: 'A2', name: 'Zero-temperature reservoir', content: 'ϱ_B = |0⟩⟨0|', section: 'III-A2',
    paper: 'The environment starts in the vacuum: no photons in any reservoir mode at t = 0.',
    relax: 'thermal',
    off: 'Thermal photons (mean occupation n̄) allow absorption as well as emission. The single-excitation closure (10)–(11) fails and no exact method in the paper applies. The explorer switches to a second-order time-convolutionless (Born) approximation with rates (n̄+1)γ₂(t) and n̄γ₂(t). It is valid only for weak coupling and cannot show revivals.' },
  { id: 'A3', name: 'Rotating-wave approximation', content: '[H, N] = 0', section: 'III-A2',
    paper: 'Counter-rotating terms σ₊b†ₖ and σ₋bₖ are neglected, so the total excitation number N is conserved.',
    relax: 'scope',
    off: 'Counter-rotating terms couple |g,0⟩ to |e,1ₖ⟩, so the excitation number is not conserved and the ground state is dressed. The dynamics then need HEOM, pseudomodes with counter-rotating terms, or TCL beyond second order (Sec. I). No method in Table I covers this case.' },
  { id: 'A4', name: 'Single-excitation subspace', content: 'Follows from A2 + A3', section: 'III-A2',
    paper: 'If the total system starts with at most one excitation, it stays in the single-excitation subspace.',
    relax: 'scope', derived: ['A2', 'A3'],
    off: 'With more than one excitation the ansatz (10) is incomplete, and the reservoir amplitudes ck(t) no longer eliminate into one equation for c₁. Since A4 is a consequence of A2 and A3, it can only fail if one of them fails.' },
  { id: 'A5', name: 'Integrable spectral density', content: 'J ∈ L¹, Σ|gₖ|² → ∫dω J(ω)', section: 'III-A2',
    paper: 'Integrability lets Fubini’s theorem swap the ω and t′ integrals, which yields f(τ) and Eq. (11).',
    relax: 'divergent',
    off: 'For a non-integrable J (e.g. an Ohmic J ∝ ω with no cutoff), f(0) = ∫J dω diverges and the memory integral in (11) is undefined. The plot shows f(τ) for a growing cutoff ω_c.' },
  { id: 'A6', name: 'Lorentzian spectral density', content: 'Exponential f(τ), Eq. (13)', section: 'III-A3b',
    paper: 'Enables the Laplace-transform closed form (14) and the two-variable auxiliary ODE (20).',
    relax: 'kernel',
    off: 'Choose a Gaussian (App. B: same f(0) and ∫f) or a bi-Lorentzian (two exponentials, same ∫f) kernel. The closed form (14) is lost. The auxiliary ODE survives only for sums of exponentials. The integro-differential PINN and the direct Volterra solve are unchanged.' },
  { id: 'A7', name: 'Resonance', content: 'δ = ω₀ − ω_c = 0 ⇒ S(t) = 0, c₁ ∈ ℝ', section: 'III-A3b',
    paper: 'Sets the Lamb shift S(t) to zero and keeps c₁(t) real.',
    relax: 'detuning',
    off: 'With detuning δ, f(τ) gains a phase e^{iδτ} and c₁ becomes complex. F then uses Eq. (40) rather than (41), and S(t) ≠ 0. The PINN needs a two-output (Re, Im) head. The hardware circuit encodes the phase through the fourth CU parameter: CU(2 arccos|c₁|, 0, 0, arg c₁).' },
  { id: 'A8', name: 'Bell-state initialisation', content: '|Φ⁺⟩ = (|00⟩ + |11⟩)/√2', section: 'III-B5',
    paper: 'The system–ancilla pair starts in the maximally entangled Bell state.',
    relax: 'alpha',
    off: 'Start from cos α|00⟩ + sin α|11⟩. The fidelity with the initial state and the hardware witness f_Φ = ⟨Φ⁺|ρ|Φ⁺⟩ no longer coincide, so Proposition 1 does not hold. State preparation uses RY(2α) instead of H.' },
  { id: 'A9', name: 'Single-sided channel', content: 'Φ_t ⊗ I', section: 'III-B5',
    paper: 'The amplitude-damping channel acts only on the system qubit; the ancilla idles.',
    relax: 'dual',
    off: 'Both qubits pass through identical, independent channels (Φ_t ⊗ Φ_t). The long-time Bell fidelity tends to ½ (|00⟩) rather than ¼. Entanglement decays as |c₁|⁴. The circuit needs a second environment qubit.' },
  { id: 'A10', name: 'Non-vanishing amplitude', content: 'c₁(t) ≠ 0 ⇒ γ(t) finite', section: 'III-A3d',
    paper: 'Needed only by the time-local master equation (22); γ(t) = −2Re[ċ₁/c₁] diverges at zeros of c₁.',
    relax: 'tcl',
    off: 'Without A10 the time-local master equation (22) does not exist at zeros of c₁, so the TCL route is unavailable. The exact solution, auxiliary ODE and integro-differential PINN never divide by c₁ and are unaffected.' },
];

/** Table I, plus the direct Volterra reference (App. B) and the hardware circuit (Sec. III-B4). */
export const METHODS = [
  { id: 'exact', name: 'Exact closed form', eq: 'Eq. (14)', req: { A6: 'req', A7: 'req', A10: 'no' } },
  { id: 'aux', name: 'Auxiliary ODE (RK45)', eq: 'Eq. (20)', req: { A6: 'req', A7: 'real', A10: 'no' } },
  { id: 'tcl', name: 'Time-local master equation', eq: 'Eq. (22)', req: { A6: 'notME', A7: 'realGamma', A10: 'req' } },
  { id: 'pinn', name: 'Integro-differential PINN', eq: 'Eq. (27)', req: { A6: 'released', A7: 'real', A10: 'released' } },
  { id: 'volterra', name: 'Direct Volterra solve', eq: 'App. B ref.', req: { A6: 'released', A7: 'complex', A10: 'released' }, extra: true },
];

/** Table II: training configuration per regime. */
export const TABLE_II = [
  { regime: 'Markovian', range: '0.1–0.4', epochs: 15000, nc: 150, nq: 300 },
  { regime: 'Critical', range: '0.49–0.51', epochs: 20000, nc: 200, nq: 400 },
  { regime: 'Non-Markovian', range: '0.6–4.0', epochs: 25000, nc: 250, nq: 500 },
  { regime: 'Strongly coupled', range: '5.0–10.0', epochs: 30000, nc: 300, nq: 600 },
];

/** Table V: computation times (R = 1, N_c = 250, N_q = 500). */
export const TABLE_V = {
  csvRk45Ms: 60.79, // com-complexity/computational_cost.csv (older run)
  rows: [
    { method: 'RK45 (auxiliary ODE)', perEpoch: '66.25 ms', perEpochMs: 66.25, total: '66.25 ms', totalS: 0.06625, hw: 'CPU' },
    { method: 'PINN, vectorized Simpson', perEpoch: '3.79 ± 0.61 ms / epoch', perEpochMs: 3.79, total: '12.68 s (3348 ep.)', totalS: 12.68, hw: 'GPU (CUDA)' },
    { method: 'PINN, non-vectorized loop', perEpoch: '19.16 ± 0.58 ms / epoch', perEpochMs: 19.16, total: '64.15 s (3348 ep.)', totalS: 64.15, hw: 'GPU (CUDA)' },
  ],
};

/** Hardware protocol, Sec. III-B4 and IV-A3. */
export const HARDWARE = {
  processor: 'IBM Heron-r2 (ibm_quebec, 156 qubits, via PINQ²)',
  qubits: 'q₁ = system, q₂ = environment, q₃ = ancilla',
  timepoints: 100,
  shots: 8192,
  observables: ['⟨σx⊗σx⟩', '⟨σy⊗σy⟩', '⟨σz⊗σz⟩'],
  witness: 'f_Φ = ¼(1 + ⟨XX⟩ − ⟨YY⟩ + ⟨ZZ⟩)',
  noiseQuotes: [
    { where: 'Sec. IV-B2', text: 'hardware noise baseline (∼1–2%)', lo: 0.01, hi: 0.02 },
    { where: 'Sec. IV-B4', text: 'hardware noise benchmarks (∼2–5%)', lo: 0.02, hi: 0.05 },
  ],
};
