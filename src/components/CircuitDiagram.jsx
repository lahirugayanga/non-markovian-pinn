// SVG rendering of the witness circuit (paper Fig. 3) built by qsim.buildCircuit.
const NAMES = ['sys', 'env', 'anc', 'env_B'];

function gateLabel(op) {
  if (op.g === 'RY') return ['RY', `2α=${op.p[0].toFixed(2)}`];
  if (op.g === 'SDG') return ['S†'];
  if (op.g === 'CU') {
    const [th, , , ga] = op.p;
    return ['U', `θ=${th.toFixed(3)}`, ...(Math.abs(ga) > 1e-9 ? [`γ=${ga.toFixed(3)}`] : [])];
  }
  return [op.g];
}

export default function CircuitDiagram({ circ }) {
  const rows = circ.n === 4 ? [0, 1, 2, 3] : [0, 1, 2];
  const rowY = (q) => 28 + rows.indexOf(q) * 46;
  const colW = 64, x0 = 64;
  const cols = [];
  let lastStage = 1;
  circ.ops.forEach((op) => {
    if (op.stage !== lastStage) { cols.push({ barrier: true }); lastStage = op.stage; }
    cols.push(op);
  });
  cols.push({ barrier: true }, { measure: true });
  const W = x0 + cols.length * colW + 20;
  const H = rowY(rows.at(-1)) + 54;
  const cy = H - 16;
  let x = x0;
  const items = cols.map((c, i) => {
    const cx = x + colW / 2;
    x += colW;
    if (c.barrier) return <line key={i} x1={cx} x2={cx} y1={14} y2={rowY(rows.at(-1)) + 14} stroke="var(--muted)" strokeDasharray="3 3" />;
    if (c.measure) {
      return (
        <g key={i}>
          {circ.measured.map((q, k) => (
            <g key={q}>
              <rect x={cx - 14} y={rowY(q) - 13} width={28} height={26} rx={4} fill="var(--surface)" stroke="var(--ink-2)" />
              <path d={`M${cx - 9} ${rowY(q) + 5} A 9 9 0 0 1 ${cx + 9} ${rowY(q) + 5}`} fill="none" stroke="var(--ink-2)" />
              <line x1={cx} y1={rowY(q) + 5} x2={cx + 7} y2={rowY(q) - 6} stroke="var(--ink-2)" />
              <line x1={cx + (k ? 3 : -3)} x2={cx + (k ? 3 : -3)} y1={rowY(q) + 13} y2={cy} stroke="var(--muted)" strokeDasharray="2 2" />
              <text className="tick" x={cx + (k ? 6 : -6)} y={cy - 3} textAnchor={k ? 'start' : 'end'}>{k}</text>
            </g>
          ))}
        </g>
      );
    }
    if (c.g === 'CX' || c.g === 'CU') {
      const [ctl, tgt] = c.q;
      const yc = rowY(ctl), yt = rowY(tgt);
      return (
        <g key={i}>
          <line x1={cx} x2={cx} y1={yc} y2={yt} stroke="var(--ink-2)" strokeWidth="1.5" />
          <circle cx={cx} cy={yc} r={4.5} fill="var(--ink-2)" />
          {c.g === 'CX' ? (
            <g><circle cx={cx} cy={yt} r={11} fill="var(--surface)" stroke="var(--ink-2)" strokeWidth="1.5" /><path d={`M${cx - 11} ${yt}H${cx + 11}M${cx} ${yt - 11}V${yt + 11}`} stroke="var(--ink-2)" strokeWidth="1.5" /></g>
          ) : (
            <g>
              <rect x={cx - 27} y={yt - 17} width={54} height={34} rx={5} fill="color-mix(in oklab, var(--s5) 30%, var(--surface))" stroke="var(--s5)" />
              {gateLabel(c).map((s, k, a) => <text key={k} x={cx} y={yt - (a.length - 1) * 5.5 + k * 11} dy="0.32em" textAnchor="middle" className="gate-txt">{s}</text>)}
            </g>
          )}
        </g>
      );
    }
    const y = rowY(c.q[0]);
    const lab = gateLabel(c);
    const fill = c.g === 'H' ? 'var(--s1)' : c.g === 'SDG' ? 'var(--s3)' : 'var(--s7)';
    return (
      <g key={i}>
        <rect x={cx - 20} y={y - 15} width={40} height={30} rx={5} fill={`color-mix(in oklab, ${fill} 28%, var(--surface))`} stroke={fill} />
        {lab.map((s, k, a) => <text key={k} x={cx} y={y - (a.length - 1) * 5.5 + k * 11} dy="0.32em" textAnchor="middle" className="gate-txt">{s}</text>)}
      </g>
    );
  });
  return (
    <div className="circuit-wrap">
      <svg width={W} height={H} role="img" aria-label="Witness circuit: Bell-state preparation, amplitude-damping channel, basis rotation and measurement">
        {rows.map((q) => (
          <g key={q}>
            <text className="axis-label" x={8} y={rowY(q)} dy="0.32em">{NAMES[q]}</text>
            <line x1={x0 - 10} x2={W - 16} y1={rowY(q)} y2={rowY(q)} stroke="var(--axis)" />
          </g>
        ))}
        <line x1={x0 - 10} x2={W - 16} y1={cy} y2={cy} stroke="var(--axis)" strokeWidth="2.5" />
        <text className="axis-label" x={8} y={cy} dy="0.32em">c</text>
        {items}
      </svg>
    </div>
  );
}
