// G32 phase A Task 7: NGSIM comparison code, synthetic inputs only. No real data is read here.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as parity from "../parity/stats.mjs";
import { wasserstein1, createLcg, quantile, blockIds, blockBootstrapW1, compareGroup, compareAll, smoothSim } from "./g32/ngsim-compare.mjs";
import { thiemannSmooth } from "./g32/smooth.mjs";
import { followerResidual } from "./g32/ngsim-detector.mjs";

const params = JSON.parse(readFileSync(join(import.meta.dirname, "g32", "acceptance-params.json"), "utf8"));
// The smoothing cutoff is registered in the params (3, Thiemann et al. 2008, G32A-15); the tests use the registered params as they are.
const cfg = { ngsim: params.ngsim };
// The module source with comments removed, so the source checks look at code (imports, calls) and not at header text.
const codeOf = (file) => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/([;{}),])\s*\/\/.*$/gm, "$1");
const small = (draws, seed) => ({ ...cfg.ngsim.compare, bootstrap: { ...cfg.ngsim.compare.bootstrap, draws, ...(seed === undefined ? {} : { seed }) } });

test("g32 W1 of identical sets is 0 and of a unit shift is 1", () => {
  assert.equal(wasserstein1([0, 1, 2], [0, 1, 2]), 0); assert.equal(wasserstein1([0, 1, 2], [1, 2, 3]), 1);
});
test("g32 W1 and the LCG equal parity/stats.mjs on random inputs (cross-check only; the module must not import it)", () => {
  const rng = parity.createLcg(7);
  for (let i = 0; i < 50; i++) { const a = Array.from({ length: 20 }, () => rng() / 2 ** 32), b = Array.from({ length: 25 }, () => rng() / 2 ** 32); assert.equal(wasserstein1(a, b), parity.wasserstein1(a, b)); }
  assert.equal(createLcg(42)(), parity.createLcg(42)());
  assert.doesNotMatch(codeOf("research/g32/ngsim-compare.mjs"), /\bimport\b[^;]*parity\/stats|require\([^)]*parity\/stats/);
  assert.match(codeOf("research/g32/ngsim-compare.mjs"), /\bimport\b[^;]*smooth\.mjs/);   // the code check does see import lines
});
test("g32 the own quantile equals parity/stats.mjs and the module has no Math.random", () => {
  const rng = parity.createLcg(11), v = Array.from({ length: 33 }, () => rng() / 2 ** 32);
  for (const f of [0, 0.025, 0.5, 0.975, 1]) assert.equal(quantile(v, f), parity.quantile(v, f));
  assert.equal(quantile([], 0.5), null);
  assert.doesNotMatch(codeOf("research/g32/ngsim-compare.mjs"), /Math\s*\.\s*random\s*\(/);
});
test("g32 W1 handles empty input and rejects non-finite values without echoing them", () => {
  assert.equal(wasserstein1([], [1]), null);
  assert.throws(() => wasserstein1([1, Number.NaN], [1]), (e) => e instanceof TypeError && !/NaN/.test(e.message));
});
test("g32 blockIds put events within the same 120 s segment in one block", () => assert.deepEqual(blockIds([0, 60, 119.9, 120, 241], 120), [0, 0, 0, 1, 2]));
test("g32 blockIds rejects a non-finite time and a non-positive block length", () => {
  assert.throws(() => blockIds([0, Number.NaN], 120), /index 1/);
  assert.throws(() => blockIds([0], 0), /block_s/);
});
test("g32 blockBootstrapW1 defaults to 10000 draws and seed 42 and is reproducible", () => {
  assert.equal(cfg.ngsim.compare.bootstrap.draws, 10000); assert.equal(cfg.ngsim.compare.bootstrap.seed, 42);
  const sim = Array.from({ length: 40 }, (_, i) => i * 0.1), obs = sim.map(v => v + 0.5), t0 = sim.map((_, i) => i * 30);
  const a = blockBootstrapW1(sim, obs, t0, { ...cfg.ngsim.compare, bootstrap: { ...cfg.ngsim.compare.bootstrap, draws: 500 } });
  const b = blockBootstrapW1(sim, obs, t0, { ...cfg.ngsim.compare, bootstrap: { ...cfg.ngsim.compare.bootstrap, draws: 500 } });
  assert.deepEqual(a, b); assert.ok(Math.abs(a.point - 0.5) < 1e-12); // plan erratum G32A-13: a constant shift has zero bootstrap spread (the brief's `> 0` held only on float noise)
  assert.ok(a.half_width >= 0 && a.half_width < 1e-9);
});
test("g32 blockBootstrapW1 with an event-dependent shift: half-width is positive, seed matters, event order does not", () => {
  const n = 40, sim = Array.from({ length: n }, (_, i) => i * 0.1), obs = sim.map((v, i) => v + 0.2 + 0.6 * ((i * 7) % 10) / 10), t0 = sim.map((_, i) => i * 30);
  const a = blockBootstrapW1(sim, obs, t0, small(300));
  assert.ok(a.half_width > 1e-6); assert.equal(a.draws, 300);
  assert.notEqual(blockBootstrapW1(sim, obs, t0, small(300, 43)).half_width, a.half_width);
  const order = Array.from({ length: n }, (_, i) => (i * 13) % n);   // a permutation of 0..39 (13 is coprime to 40)
  assert.equal(new Set(order).size, n);
  const b = blockBootstrapW1(order.map(i => sim[i]), order.map(i => obs[i]), order.map(i => t0[i]), small(300));
  assert.ok(Math.abs(b.point - a.point) < 1e-12); assert.ok(Math.abs(b.half_width - a.half_width) < 1e-12);
});
test("g32 events in one 120 s block are resampled together: a single block has half-width 0, many blocks do not", () => {
  const n = 40, sim = Array.from({ length: n }, (_, i) => i * 0.1), obs = sim.map((v, i) => v + 0.2 + 0.6 * ((i * 7) % 10) / 10);
  const one = blockBootstrapW1(sim, obs, sim.map((_, i) => i * 2), small(100));          // t0 in [0, 78]: one block
  assert.ok(one.point > 0); assert.ok(Math.abs(one.half_width) < 1e-12);
  const many = blockBootstrapW1(sim, obs, sim.map((_, i) => i * 130), small(100));       // one event per block
  assert.ok(many.half_width > 1e-6);
});
test("g32 blockBootstrapW1 rejects mismatched arrays, no events and an incomplete cfg", () => {
  assert.throws(() => blockBootstrapW1([1], [1, 2], [0], small(10)), /equal length/);
  assert.throws(() => blockBootstrapW1([], [], [], small(10)), /at least one event/);
  assert.throws(() => blockBootstrapW1([1], [1], [0], { ...small(10), bootstrap: { draws: 10 } }), /seed/);
  assert.throws(() => blockBootstrapW1([1], [1], [0], { ...small(10), block_s: undefined }), /block_s/);
});
test("g32 a group with fewer than 30 events is record_only", () => {
  const r = compareGroup({ quantity: "q", sim: Array(29).fill(1), obs: Array(29).fill(1), t0_s: Array.from({ length: 29 }, (_, i) => i), group: "all" }, cfg.ngsim.compare);
  assert.equal(r.verdict, "record_only"); assert.equal(r.n, 29); assert.equal(r.record_only_reason, "events");
});
test("g32 record_only carries no statistic and exactly 30 events is computed", () => {
  const mk = (n) => ({ quantity: "q", sim: Array(n).fill(1), obs: Array(n).fill(1), t0_s: Array.from({ length: n }, (_, i) => i * 130), group: "g" });
  const r = compareGroup(mk(29), small(50));
  assert.equal(r.point, null); assert.equal(r.half_width, null); assert.equal(r.record_only_reason, "events"); assert.equal(r.group, "g"); assert.equal(r.quantity, "q");
  const s = compareGroup(mk(30), small(50));
  assert.equal(s.n, 30); assert.equal(s.blocks, 30); assert.equal(s.verdict, "no_contradiction"); assert.equal(s.point, 0);
});
test("g32 min_blocks_per_group is registered as 5 (user decision G32A-14) and a group missing it throws", () => {
  assert.equal(cfg.ngsim.compare.min_blocks_per_group, 5);
  assert.match(params.ngsim.basis["compare.min_blocks_per_group"], /G32A-14/);
  const { min_blocks_per_group, ...without } = small(10);
  assert.throws(() => compareGroup({ quantity: "q", sim: [1], obs: [1], t0_s: [0], group: "g" }, without), /min_blocks_per_group/);
});
test("g32 30+ events in 4 blocks are record_only (blocks); the same events in 5 blocks are judged", () => {
  const n = 40, sim = Array.from({ length: n }, (_, i) => i * 0.1), obs = sim.map((v, i) => v + 0.2 + 0.6 * ((i * 7) % 10) / 10);
  const inBlocks = (k) => sim.map((_, i) => (i % k) * 130 + (i % 3));              // events spread over exactly k distinct 120 s blocks
  const four = compareGroup({ quantity: "q", sim, obs, t0_s: inBlocks(4), group: "g" }, small(100));
  assert.equal(four.n, n); assert.equal(four.blocks, 4); assert.equal(four.verdict, "record_only"); assert.equal(four.record_only_reason, "blocks");
  assert.equal(four.point, null); assert.equal(four.half_width, null);
  const five = compareGroup({ quantity: "q", sim, obs, t0_s: inBlocks(5), group: "g" }, small(100));
  assert.equal(five.blocks, 5); assert.notEqual(five.verdict, "record_only"); assert.equal(five.record_only_reason, null);
  assert.ok(five.point > 0 && five.half_width > 0);
});
test("g32 a group of 30+ events in one block is record_only (blocks), so the single-block degeneracy is never judged", () => {
  const n = 40, sim = Array.from({ length: n }, (_, i) => i * 0.1), obs = sim.map(v => v + 5);
  const r = compareGroup({ quantity: "q", sim, obs, t0_s: sim.map((_, i) => i * 2), group: "g" }, small(100));
  assert.equal(r.blocks, 1); assert.equal(r.verdict, "record_only"); assert.equal(r.record_only_reason, "blocks");
});
test("g32 identical sim and obs give no_contradiction; a large shift with tight spread gives contradiction", () => {
  const t0 = Array.from({ length: 60 }, (_, i) => i * 130), obs = Array.from({ length: 60 }, (_, i) => 1 + (i % 5) * 0.01);
  assert.equal(compareGroup({ quantity: "q", sim: obs, obs, t0_s: t0, group: "all" }, cfg.ngsim.compare).verdict, "no_contradiction");
  assert.equal(compareGroup({ quantity: "q", sim: obs.map(v => v + 5), obs, t0_s: t0, group: "all" }, cfg.ngsim.compare).verdict, "contradiction");
});
test("g32 two different event-by-event orderings of the same kind of distribution give no_contradiction (point W1 below the half-width)", () => {
  // Same set of values in sim and obs up to 4 of 60 events, in unrelated order: W1 of the whole is tiny, and the bootstrap
  // spread of W1 across blocks is larger (values measured on the synthetic arrays: point 0.0083, half-width about 0.12).
  const n = 60, t0 = Array.from({ length: n }, (_, i) => i * 130);
  const obs = Array.from({ length: n }, (_, i) => ((i * 5) % 7) * 0.5), sim = Array.from({ length: n }, (_, i) => ((i * 3 + 1) % 7) * 0.5);
  const r = compareGroup({ quantity: "q", sim, obs, t0_s: t0, group: "all" }, small(400));
  assert.ok(r.point > 0 && r.point < 0.05); assert.ok(r.half_width > r.point); assert.equal(r.verdict, "no_contradiction");
});
test("g32 compareAll groups by the follower speed bands plus all", () => {
  const events = Array.from({ length: 70 }, (_, i) => ({ t0_s: i * 130, speed: i < 35 ? 3 : 12, sim: { max_decel_smoothed_mps2: 1, headway_recovery_s: 5 }, obs: { max_decel_smoothed_mps2: 1, headway_recovery_s: 5 } }));
  const rows = compareAll(events, cfg.ngsim);
  assert.deepEqual([...new Set(rows.map(r => r.group))].sort(), ["[0,5)", "[10,15)", "all"].sort());
  assert.equal(rows.filter(r => r.group === "all").length, 2);
});
test("g32 compareAll: groups without events have no rows, quantities follow the registry, null values are dropped and counted", () => {
  const q = cfg.ngsim.compare.quantities;
  const ev = (i, speed, v) => ({ t0_s: i * 130, ...(speed === undefined ? {} : { speed }), sim: { [q[0]]: v, [q[1]]: 5 }, obs: { [q[0]]: v, [q[1]]: 5 } });
  const events = Array.from({ length: 40 }, (_, i) => ev(i, 7, 1));
  events[0].sim[q[0]] = null; events[1].obs[q[1]] = Number.NaN;
  const rows = compareAll(events, { ...cfg.ngsim, compare: small(50) });
  assert.deepEqual(rows.map(r => `${r.group}|${r.quantity}`), ["[5,10)", "all"].flatMap(g => q.map(x => `${g}|${x}`)));
  const at = (g, x) => rows.find(r => r.group === g && r.quantity === x);
  assert.equal(at("[0,5)", q[0]), undefined);
  assert.equal(at("[5,10)", q[0]).n, 39); assert.equal(at("[5,10)", q[0]).n_missing, 1);
  assert.equal(at("[5,10)", q[1]).n, 39); assert.equal(at("[5,10)", q[1]).n_missing, 1);
  assert.equal(at("all", q[0]).n, 39);
});
test("g32 compareAll: an event without a finite speed, or with a negative one, is in all only; the speed key falls back to the detector's name", () => {
  const q = cfg.ngsim.compare.quantities, sim = { [q[0]]: 1, [q[1]]: 5 };
  const events = [
    { t0_s: 0, sim, obs: sim },                                                     // no speed
    { t0_s: 130, speed: -1, sim, obs: sim },                                        // below the first band
    { t0_s: 260, follower_speed_t0_minus_5s_mps: 20, sim, obs: sim },               // detector name -> [15,inf)
    { t0_s: 390, obs: { ...sim, follower_speed_t0_minus_5s_mps: 2 }, sim },         // inside obs -> [0,5)
  ];
  const rows = compareAll(events, { ...cfg.ngsim, compare: small(20) }), n = (g) => rows.find(r => r.group === g && r.quantity === q[0]).n;
  assert.equal(n("all"), 4); assert.equal(n("[15,inf)"), 1); assert.equal(n("[0,5)"), 1);
  assert.deepEqual([...new Set(rows.map(r => r.group))], ["[0,5)", "[15,inf)", "all"]);
  // events 0 (no speed) and 1 (below range) are counted in "all" only; the band rows carry no n_unbanded
  assert.deepEqual(rows.filter(r => r.group === "all").map(r => r.n_unbanded), [2, 2]);
  assert.ok(rows.filter(r => r.group !== "all").every(r => !("n_unbanded" in r)));
});
test("g32 compareAll rejects a non-finite event time without echoing values", () => {
  assert.throws(() => compareAll([{ t0_s: Number.NaN, speed: 3, sim: {}, obs: {} }], cfg.ngsim), /event 0/);
});
const PAIRED = { sim_noise: cfg.ngsim.compare.sim_noise };
test("g32 smoothSim with a zero residual equals the plain Thiemann filter, and sim_noise must be paired_residual", () => {
  const t = Array.from({ length: 200 }, (_, i) => i * 0.1), x = t.map(v => 0.5 * v * v), zero = { t_s: t, r_m: t.map(() => 0) };
  assert.equal(cfg.ngsim.compare.sim_noise, "paired_residual");
  assert.deepEqual(smoothSim({ t_s: t, x }, cfg.ngsim.smoothing, { ...PAIRED, residual: zero }), thiemannSmooth(t, x, cfg.ngsim.smoothing));
  assert.throws(() => smoothSim({ t_s: t, x }, cfg.ngsim.smoothing, { residual: zero }), /sim_noise/);
  assert.throws(() => smoothSim({ t_s: t, x }, cfg.ngsim.smoothing, { sim_noise: "none", residual: zero }), /sim_noise/);
  assert.throws(() => smoothSim({ t_s: t, x }, cfg.ngsim.smoothing, PAIRED), /residual/);
  const missing = structuredClone(cfg.ngsim); delete missing.compare.sim_noise;
  assert.throws(() => compareAll([], missing), /sim_noise/);
  const wrong = structuredClone(cfg.ngsim); wrong.compare.sim_noise = "unpaired";
  assert.throws(() => compareAll([], wrong), /sim_noise/);
});
test("g32 smoothSim checks the trace arrays first", () => {
  assert.throws(() => smoothSim({ t_s: [0, 0.1, 0.2], x: [0, 1] }, cfg.ngsim.smoothing, { ...PAIRED, residual: { t_s: [0], r_m: [0] } }), /equal length/);
});
test("g32 smoothSim adds the residual at matching times only: a grid mismatch throws, samples outside the residual window stay clean", () => {
  const t = Array.from({ length: 300 }, (_, i) => 1118846980 + i * 0.1), x = t.map((v, i) => 20 * i * 0.1);   // absolute NGSIM-like times
  const win = t.slice(100, 200), res = { t_s: win, r_m: win.map(() => 0.5) };
  const out = smoothSim({ t_s: t, x }, cfg.ngsim.smoothing, { ...PAIRED, residual: res }), clean = thiemannSmooth(t, x, cfg.ngsim.smoothing);
  assert.equal(out.x_s[0], clean.x_s[0]); assert.equal(out.x_s[299], clean.x_s[299]);                       // outside: no noise
  assert.ok(Math.abs(out.x_s[150] - (clean.x_s[150] + 0.5)) < 1e-9);                                          // inside: the offset is carried
  const shifted = t.map(v => v + 0.03);
  assert.throws(() => smoothSim({ t_s: shifted, x }, cfg.ngsim.smoothing, { ...PAIRED, residual: res }), (e) => /time grids differ/.test(e.message) && !/1118846/.test(e.message));
  const jitter = t.map((v, i) => v + (i % 2 ? 2e-7 : -2e-7));                                                 // below 1e-6 s: still matches
  assert.doesNotThrow(() => smoothSim({ t_s: jitter, x }, cfg.ngsim.smoothing, { ...PAIRED, residual: res }));
});
test("g32 paired noise: the clean simulation with the observed follower's residual reproduces the noisy observation's max decel (white and AR(1) noise)", () => {
  // true motion: smooth deceleration (peak 2 m/s2 over 4 s from t0 - 0.05 s); obs = true + seeded noise of 0.3 m rms; sim = true (clean).
  // The residual is computed on the full follower track and restricted to the replay window (G32A-17).
  const BASE = 1118846980, t0 = BASE + 0.15, c = cfg.ngsim, h = 0.001, grid = new Map();
  { let x = -160, v = 20, u = -8; grid.set(-80, x); for (let i = -80; i < 260; i++) { for (let j = 0; j < 100; j++) { const a = u + h / 2 > 0.1 && u + h / 2 < 4.1 ? -2 * Math.sin(Math.PI * (u + h / 2 - 0.1) / 4) ** 2 : 0; x += v * h + 0.5 * a * h * h; v += a * h; u += h; } grid.set(i + 1, x); } }
  const ks = Array.from({ length: 341 }, (_, i) => i - 80), t = ks.map(k => BASE + k / 10), xt = ks.map(k => grid.get(k));
  const lo = t0 - c.compare.replay_start_before_t0_s, hi = t0 + c.cut_in.analysis_window_s[1], idx = t.map((v, i) => (v >= lo && v <= hi ? i : -1)).filter(i => i >= 0);
  const tc = idx.map(i => t[i]);
  const maxDecel = (a) => Math.max(...tc.map((v, i) => (v - t0 >= c.cut_in.decel_window_s[0] && v - t0 <= c.cut_in.decel_window_s[1] ? -a[i] : -Infinity)));
  const run = (kind) => {
    let sumUnpaired = 0, sumPaired = 0, signedPaired = 0;
    for (let seed0 = 1; seed0 <= 12; seed0++) {
      let seed = seed0 * 7919, prev = 0;
      const uni = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed / 4294967296 - 0.5) * Math.sqrt(12); };
      const noise = () => (kind === "white" ? 0.3 * uni() : (prev = 0.7 * prev + Math.sqrt(1 - 0.49) * 0.3 * uni()));   // AR(1), phi 0.7, same 0.3 m rms
      const f = { t_s: t, lon_m: xt.map(v => v + noise()) };
      const obs = maxDecel(thiemannSmooth(tc, idx.map(i => f.lon_m[i]), c.smoothing).a_s);
      const unpaired = maxDecel(thiemannSmooth(tc, idx.map(i => xt[i]), c.smoothing).a_s);
      const paired = maxDecel(smoothSim({ t_s: tc, x: idx.map(i => xt[i]) }, c.smoothing, { ...PAIRED, residual: followerResidual(f, t0, c) }).a_s);
      sumUnpaired += Math.abs(unpaired - obs); sumPaired += Math.abs(paired - obs); signedPaired += paired - obs;
    }
    return { sumUnpaired, sumPaired, meanSigned: signedPaired / 12 };
  };
  // measured (12 seeds): white noise summed |gap| 4.788 unpaired, 0.128 paired (ratio 0.027), mean signed paired -0.004;
  // AR(1): mean |gap| 0.159 unpaired, 0.0146 paired (ratio 0.092), mean signed +0.005
  for (const kind of ["white", "ar1"]) {
    const r = run(kind);
    assert.ok(r.sumPaired < 0.2 * r.sumUnpaired, `${kind}: paired ${r.sumPaired} vs unpaired ${r.sumUnpaired}`);
    assert.ok(Math.abs(r.meanSigned) < 0.05, `${kind}: mean signed paired gap ${r.meanSigned}`);
  }
});
