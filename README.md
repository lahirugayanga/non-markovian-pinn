# PINN Results Dashboard

Interactive dashboard for the IEEE TNSE manuscript *Physics-Informed Neural Networks-Based Non-Markovian
Channel Modeling for Quantum Communication Networks with Real Quantum Hardware Verification*.
Built from `~/Projects/PINN/markovian-pinn`. Separate from the tutorial in `../tutorial`.

```bash
npm install
npm run dev            # http://localhost:5173 (also on your LAN, so you can open it on a phone)
npm run build          # static site in dist/
npm run prepare-data   # re-export src/data/*.json from the research project's CSV/JSON files
```

## Tabs
- **Results**: forward R-sweep, error map, 10-seed robustness, Gaussian kernel, Table V cost, Markovian baseline, CSV export.
- **Assumptions**: switches for [A1]–[A10]. Relaxing A2 (thermal, TCL2 approximation), A6 (Gaussian / bi-Lorentzian kernel),
  A7 (detuning, complex c₁), A8 (initial-state angle α) or A9 (dual-sided channel) recomputes the dynamics in the browser
  (Volterra, auxiliary ODE, TCL integration, live PINN with complex output). The method matrix follows Table I.
  Relaxing A1, A3, A4 or A5 leaves the model and the tab explains why.
- **Quantum hardware**: IBM Heron-r2 witness data (100 t × 3 observables × 8192 shots per R), Pauli correlators, residuals
  vs shot noise, the Fig. 3 circuit (follows the A7/A8/A9 switches), a density-matrix emulator with fitted noise, and
  the noise-floor comparison behind the abstract's claim.

## Code
- `src/lib/model.js`: closed form, complex kernels, Volterra / auxiliary-ODE / TCL solvers, two-qubit observables
- `src/lib/qsim.js`: density-matrix simulator for the witness circuits (Qiskit gate conventions)
- `src/lib/pinn.js` + `src/workers/pinnWorker.js`: in-browser integro-differential PINN (real or complex c₁)
- `src/paper.js`: assumptions, Table I–V content and claims extracted from the manuscript
