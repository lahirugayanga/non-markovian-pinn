import { createPINN } from '../lib/pinn.js';
import { linspace } from '../lib/model.js';

let net = null, running = false, total = 0, token = 0;
const tauEval = linspace(0, 1, 201);
const snapshot = () => { const c = net.c1At(tauEval); return { cr: Array.from(c.cr), ci: Array.from(c.ci) }; };

function loop(my) {
  if (!running || my !== token) return;
  const t0 = performance.now();
  let last = null;
  while (performance.now() - t0 < 50 && net.iter < total) last = net.step();
  if (last) self.postMessage({ type: 'progress', iter: net.iter, loss: last.loss, maxRes: last.maxRes, phase: last.phase, ...snapshot() });
  if (net.iter >= total) { running = false; self.postMessage({ type: 'done' }); return; }
  setTimeout(() => loop(my), 0);
}

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'start') {
    token++;
    net = createPINN(m.config);
    total = m.config.iterations;
    running = true;
    self.postMessage({ type: 'init', nParams: net.nParams, complex: net.complex, ...snapshot() });
    loop(token);
  } else if (m.type === 'stop') running = false;
};
