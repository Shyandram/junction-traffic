// Task 11 diagnostics (scratch, instrumented tree): caps and curve refusals by piece and class, |θe| > ψ_cap, fanJump,
// and turn-on-red / stop-line effects, flag on against flag off.
const root = process.argv[2];
const { SandboxWorld, DT } = await import(root + "/studio/sandbox/engine.js");
const { SCENARIOS, settingsFor } = await import(root + "/studio/sandbox/scenarios.js");
const junction = SCENARIOS.find(s => s.id === "junction");
function run(label, extra, seconds, on) {
  const w = new SandboxWorld(junction, settingsFor(junction, { seed: 1, maxFrames: 0, ...extra, ...(on ? { kinematics: "rear-axle" } : {}) }));
  const ev = { red_light_violation: 0, turn_on_red: 0, full_stop: 0 };
  const gaps = [];
  for (let i = 0; i < seconds / DT; i++) {
    const { events } = w.step({ observe: false });
    for (const e of events) {
      if (e.type === "red_light_violation") ev.red_light_violation++;
      if (e.type === "stop_sign_full_stop") { ev.full_stop++; if (e.turn_on_red) ev.turn_on_red++; }
    }
    if (w.tick % 20) continue;
    for (const a of w.agents.values()) {
      if (a.static || !a.route || a.v > 0.1 || a.waitReason !== "signal") continue;
      const front = a.s + a.length / 2;
      let best = Infinity;
      for (const st of a.route.stops ?? []) if (st.s >= front - 2) best = Math.min(best, st.s - front);
      if (Number.isFinite(best) && best < 5) gaps.push(best);
    }
  }
  gaps.sort((x, y) => x - y);
  const q = p => gaps.length ? +gaps[Math.floor(p * (gaps.length - 1))].toFixed(3) : null;
  const r = w.kinematicsReport?.();
  if (r?.overCap) for (const t of Object.values(r.overCap)) t.agents = t.agents.size;
  return { label, on, seconds, completed: w.stats.completed, ...ev, stopGap: { n: gaps.length, min: q(0), p10: q(0.1), median: q(0.5) }, kin: r };
}
const out = [];
for (const [label, extra] of [["default", {}], ["heavy30", { heavyShare: 0.3 }], ["turnOnRed", { rules: { junctions: { J1: { turnOnRed: true } } } }], ["turnOnRed-heavy30", { heavyShare: 0.3, rules: { junctions: { J1: { turnOnRed: true } } } }]])
  for (const on of [false, true]) { const t = Date.now(); const r = run(label, extra, 900, on); r.wall_s = (Date.now() - t) / 1000; out.push(r); console.error(label, on, r.wall_s); }
console.log(JSON.stringify(out, null, 1));
