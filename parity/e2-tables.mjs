// G15 Task 14: the descriptive E2 tables of docs/car-traffic-parity-results.md §P2 (not part of any verdict; the verdicts
// are `node parity/cli.mjs report E2`). Reads the E2 runs and jobs under .junction-env/results/g15/E2 and the locked field
// runs of the six development clips, after the ledger gate. Prints: the site-pooled paired target W1, per-class stop
// distances (descriptive, unpaired), the first-vehicle class mix, drawn-at-0 against realised-at-0 (on the target's cycle set
// and, for comparison with Task 13, on every model-paired cycle), move-to-stop-line time, lead MAE, the G4 per-clip
// columns, and a frame-trace classification of the A03 Junction S2 first motorcycles that stop at 0 m.
// Usage, from the repository root: node parity/e2-tables.mjs
import { readFileSync as read } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const imp = p => import(resolve(ROOT, p));
process.chdir(ROOT);
const { METRICS, blocks } = await imp("parity/amit-metrics.mjs");
const { quantile, wasserstein1 } = await imp("parity/stats.mjs");
const { assertUsable, loadLedger } = await imp("parity/ledger.mjs");
const { instantiateClosedLoop } = await imp("parity/experiment.mjs");
const { compileSignalSetback } = await imp("research/corridor-stop-setback.mjs");
const json = p => JSON.parse(read(p, "utf8"));
const DIR = ".junction-env/results/g15/E2";
const protocol = json("research/fixtures/g15/protocol.json");
const ledger = loadLedger();
const CLIPS = { A02: ["A02-01", "A02-02", "A02-03"], A03: ["A03-01", "A03-02", "A03-03"] };
for (const clips of Object.values(CLIPS)) for (const clip of clips) assertUsable(ledger, `amit-${clip}`, "develop");
const field = Object.fromEntries(Object.values(CLIPS).flat().map(clip => [clip, json(protocol.inputs.field_runs.find(r => r.clip === clip).path)]));
const SEEDS = [42, 43, 44, 45, 46, 47, 48, 49, 50, 51];
const GROUPS = [["junction", "S0", [null]], ["junction", "S1", [null]], ["junction", "S2", SEEDS], ["junction", "S3", SEEDS],
  ["sumo", "stopgap0", SEEDS], ["sumo", "default", SEEDS], ["sumo", "S2", SEEDS]];
const name = (clip, engine, variant, seed) => `${clip}.${engine}.${variant}.${seed ?? "det"}.json`;
const runOf = (...k) => json(`${DIR}/runs/${name(...k)}`);
const jobOf = (...k) => json(`${DIR}/jobs/${name(...k)}`);
const fin = v => typeof v === "number" && Number.isFinite(v);
const f3 = v => (v === null || v === undefined ? "—" : v.toFixed(3));
const q = (xs, p) => (xs.length ? quantile(xs, p) : null);
const profiles = new Map([["car", {}], ["motorcycle", {}]]);

// First vehicles of paired cycles: the field's complete cycles (blocks), the side's own motion status paired.
function firsts(run, keys) {
  const byKey = new Map(run.cycles.map(c => [c.green_start_ns, c]));
  return keys.flatMap(key => {
    const c = byKey.get(key);
    if (!c || c.motion.status !== "paired" || !fin(c.motion.stop_distance_m) || !c.crossings[0]) return [];
    return [{ key, type: c.crossings[0].type, id: c.crossings[0].agent_id, d: c.motion.stop_distance_m, mts: c.motion.move_to_stop_s }];
  });
}

const out = { target: [], mix: [], zerosAll: [], stop: [], zeros: [], move: [], lead: [], g4: [] };
for (const [site, clips] of Object.entries(CLIPS)) {
  const fieldFirst = clips.flatMap(clip => firsts(field[clip], blocks(field[clip], "cycle")).map(r => ({ ...r, clip })));
  const classes = ["car", "motorcycle"];
  const stat = rows => ({ n: rows.length, q10: q(rows.map(r => r.d), 0.1), q50: q(rows.map(r => r.d), 0.5), q90: q(rows.map(r => r.d), 0.9), zero: rows.filter(r => r.d === 0).length });
  for (const type of classes) out.stop.push({ site, group: "field", type, ...stat(fieldFirst.filter(r => r.type === type)), w1: null });
  out.mix.push({ site, group: "field", first: fieldFirst.length, car: fieldFirst.filter(r => r.type === "car").length });
  out.move.push({ site, group: "field", n: fieldFirst.filter(r => fin(r.mts)).length, q50: q(fieldFirst.map(r => r.mts).filter(fin), 0.5), w1: null });
  for (const [engine, variant, seeds] of GROUPS) {
    const rows = [];
    const allRows = [];
    const paired = { model: [], ref: [] };
    const leadErr = [];
    const stopPairs = { model: [], ref: [] };
    for (const clip of clips) {
      const keys = blocks(field[clip], "cycle");
      const fByKey = new Map(field[clip].cycles.map(c => [c.green_start_ns, c]));
      for (const seed of seeds) {
        const run = runOf(clip, engine, variant, seed);
        const draw = engine === "junction"
          ? (() => { const cl = instantiateClosedLoop(jobOf(clip, engine, variant, seed).variant.closed_loop, seed);
            return compileSignalSetback(cl.signal_stop_setback_m, profiles, cl.signal_stop_offset_m, { legacy: true }); })() // R20: G15 v1 draws
          : null;
        for (const r of firsts(run, keys)) rows.push({ ...r, clip, seed, drawn: draw ? draw({ id: r.id, type: r.type }) : null });
        for (const r of firsts(run, run.cycles.map(c => c.green_start_ns))) allRows.push({ ...r, drawn: draw ? draw({ id: r.id, type: r.type }) : null });
        const mByKey = new Map(run.cycles.map(c => [c.green_start_ns, c]));
        for (const key of keys) {
          const a = mByKey.get(key)?.motion.move_to_stop_s, b = fByKey.get(key).motion.move_to_stop_s;
          if (fin(a) && fin(b)) { paired.model.push(a); paired.ref.push(b); }
          const sa = mByKey.get(key)?.motion.stop_distance_m, sb = fByKey.get(key).motion.stop_distance_m;
          if (fin(sa) && fin(sb)) { stopPairs.model.push(sa); stopPairs.ref.push(sb); }
          const f = fByKey.get(key);
          const m = mByKey.get(key)?.first_s;
          if (f.queued === true && fin(f.first_s) && fin(m)) leadErr.push(Math.abs(m - f.first_s));
        }
      }
    }
    for (const type of classes) {
      const own = rows.filter(r => r.type === type);
      const ref = fieldFirst.filter(r => r.type === type).map(r => r.d);
      out.stop.push({ site, group: `${engine}.${variant}`, type, ...stat(own), w1: own.length && ref.length ? wasserstein1(own.map(r => r.d), ref) : null });
      out.zeros.push({ site, group: `${engine}.${variant}`, type, paired: own.length, realised0: own.filter(r => r.d === 0).length,
        drawn0: engine === "junction" ? own.filter(r => r.drawn === 0).length : null,
        realised0_drawn_pos: engine === "junction" ? own.filter(r => r.d === 0 && r.drawn > 0).length : null });
    }
    out.target.push({ site, group: `${engine}.${variant}`, pairs: stopPairs.model.length, w1: wasserstein1(stopPairs.model, stopPairs.ref) });
    out.mix.push({ site, group: `${engine}.${variant}`, first: rows.length, car: rows.filter(r => r.type === "car").length });
    for (const type of classes) {
      const own = allRows.filter(r => r.type === type);
      out.zerosAll.push({ site, group: `${engine}.${variant}`, type, paired: own.length, realised0: own.filter(r => r.d === 0).length,
        drawn0: engine === "junction" ? own.filter(r => r.drawn === 0).length : null });
    }
    out.move.push({ site, group: `${engine}.${variant}`, n: paired.model.length, q50: q(paired.model, 0.5), w1: paired.model.length ? wasserstein1(paired.model, paired.ref) : null });
    out.lead.push({ site, group: `${engine}.${variant}`, n: leadErr.length, mae: leadErr.length ? leadErr.reduce((s, v) => s + v, 0) / leadErr.length : null });
  }
}
// G4 per-clip columns (seeds pooled per clip), every group; thresholds: research/amit-signal-acceptance.mjs:75, :80.
for (const clip of Object.values(CLIPS).flat()) {
  for (const [engine, variant, seeds] of GROUPS) {
    const runs = seeds.map(seed => runOf(clip, engine, variant, seed));
    const f = field[clip];
    const row = { clip, group: `${engine}.${variant}` };
    for (const m of ["headway_median_abs_diff_s", "lead_mae_s", "exit_flow_wape_car", "exit_flow_wape_motorcycle", "stop_distance_w1_m"])
      row[m] = METRICS[m].error(runs, f, METRICS[m].block ? blocks(f, METRICS[m].block) : []);
    out.g4.push(row);
  }
}
const table = (rows, cols) => [cols.join(" | "), ...rows.map(r => cols.map(c => (typeof r[c] === "number" && !Number.isInteger(r[c]) ? f3(r[c]) : String(r[c] ?? "—"))).join(" | "))].join("\n");
console.log("## target stop_distance_w1_m, site-pooled over (cycle, seed) pairs finite on both sides");
console.log(table(out.target, ["site", "group", "pairs", "w1"]));
console.log("\n## stop distance by class (descriptive, unpaired: first vehicles of paired cycles in the field's complete cycles; W1 against the site's field class sample, seeds and clips pooled)");
console.log(table(out.stop, ["site", "group", "type", "n", "q10", "q50", "q90", "zero", "w1"]));
console.log("\n## realised-at-0 vs drawn-at-0 (first vehicles of paired cycles)");
console.log(table(out.zeros, ["site", "group", "type", "paired", "realised0", "drawn0", "realised0_drawn_pos"]));
console.log("\n## first-vehicle class mix (paired cycles in the target's cycle set)");
console.log(table(out.mix, ["site", "group", "first", "car"]));
console.log("\n## realised-at-0 vs drawn-at-0 over every model-paired cycle (Task 13 fix round 1 count)");
console.log(table(out.zerosAll, ["site", "group", "type", "paired", "realised0", "drawn0"]));
console.log("\n## move to stop line (s), paired cycles, W1 against the field");
console.log(table(out.move, ["site", "group", "n", "q50", "w1"]));
console.log("\n## lead MAE (s), site-pooled");
console.log(table(out.lead, ["site", "group", "n", "mae"]));
console.log("\n## G4 per clip");
console.log(table(out.g4, ["clip", "group", "headway_median_abs_diff_s", "lead_mae_s", "exit_flow_wape_car", "exit_flow_wape_motorcycle", "stop_distance_w1_m"]));

// First-vehicle identity, S0 (deterministic): for each paired cycle (both sides paired), where the model's first vehicle
// was in the field. Each class is tested explicitly; a vehicle matching none is counted as unclassified and printed.
//   same               the field's first stop-line crossing of this cycle;
//   later_same_cycle   a later green stop-line crossing of this field cycle;
//   previous_green     a green stop-line crossing of the previous field cycle;
//   exit_before_green  no green stop-line crossing in either cycle, field exit before this green's onset (released earlier);
//   exit_in_cycle      no green stop-line crossing in either cycle, field exit at or after this green's onset and before
//                      its end. The field stop-line record (cohort `stop` rows, read through the ledger gate) is printed
//                      for these: the run's crossings keep only stop rows whose signal state is green (parity/amit-run.mjs
//                      assembleRun, as research/amit-signal-acceptance.mjs:6-10).
const { prepareAmitSignalClip } = await imp("research/amit-calibration.mjs");
const { AMIT_MOVEMENT, AMIT_RELEASE, trajectoryPrefix } = await imp("parity/amit-source.mjs");
const { assertVerified } = await imp("parity/ledger.mjs");
console.log("\n## first-vehicle identity, Junction S0 against the field");
for (const [site, clips] of Object.entries(CLIPS)) {
  const t = { same: 0, later_same_cycle: 0, previous_green: 0, exit_before_green: 0, exit_in_cycle: 0, unclassified: 0 };
  const detail = [];
  for (const clip of clips) {
    const f = field[clip];
    const exits = new Map(f.trips.map(trip => [trip.agent_id, trip.exit_s]));
    const model = new Map(runOf(clip, "junction", "S0", null).cycles.map(c => [c.green_start_ns, c]));
    f.cycles.forEach((c, i) => {
      const m = model.get(c.green_start_ns);
      if (c.coverage !== "complete" || c.motion.status !== "paired" || m?.motion.status !== "paired") return;
      const { agent_id: id, type } = m.crossings[0];
      const start = c.green_start_ns / 1e9;
      const end = c.green_end_ns / 1e9;
      const exit = exits.get(id);
      const inThis = c.crossings.findIndex(x => x.agent_id === id);
      const inPrevious = i > 0 && f.cycles[i - 1].crossings.some(x => x.agent_id === id);
      let kind = "unclassified";
      if (inThis === 0) kind = "same";
      else if (inThis > 0) kind = "later_same_cycle";
      else if (inPrevious) kind = "previous_green";
      else if (fin(exit) && exit < start) kind = "exit_before_green";
      else if (fin(exit) && exit >= start && exit < end) kind = "exit_in_cycle";
      t[kind] += 1;
      if (kind === "exit_before_green" || kind === "exit_in_cycle" || kind === "unclassified")
        detail.push({ clip, id, type, kind, green_start_s: start, exit_s: exit ?? null, previous_green_end_s: i > 0 ? f.cycles[i - 1].green_end_ns / 1e9 : null });
    });
  }
  console.log(site, JSON.stringify(t));
  const byClip = new Map();
  for (const row of detail) {
    if (!byClip.has(row.clip)) {
      const id = `amit-${row.clip}`;
      await assertVerified(ledger, id, "develop");
      byClip.set(row.clip, (await prepareAmitSignalClip(trajectoryPrefix(ledger.datasets.find(d => d.id === id), row.clip), { release: AMIT_RELEASE, movement: AMIT_MOVEMENT })).cohort);
    }
    row.stop_rows = byClip.get(row.clip).filter(r => r.agent_id === row.id && r.line_id === "stop").map(r => `${(r.time_ns / 1e9).toFixed(2)} s ${r.signal_state}`);
  }
  for (const row of detail) console.log(" ", JSON.stringify(row));
}

// ---------------------------------------------------------------------------------------------------------------------
// A03 Junction S2 first motorcycles realising 0 m (target cycle set), classified from a frame trace of their run (JS
// backend; JS = native on the seed-42 runs). At the vehicle's last yellow onset on the approach: seen (front to the stop
// line), speed v, comfortable braking distance v²/2b, and the safety_brake events from that onset to its green. b is the
// gate's comfortable deceleration, min(braking, driverComfortBrakingMps2) of the motorcycle profile (corridor-world.mjs
// signalSetbackGate; G15 sets no driver profiles and no weather, so grip is 1). The kind is read at the first yellow frame,
// which is one planned step after the yellow decision; seen and v²/2b at the decision step (the last green frame) are
// printed too. Kinds:
//   standing  v < 0.01 m/s at yellow onset: already at rest at the line;
//   T13-h     seen < v²/2b: no comfortable stop before the line, so the gate keeps the draw and the line gate
//             safety-brakes the vehicle to the line (SUMO drives through: MSVehicle.cpp:2935, Ruling T13-h);
//   line      seen − v²/2b < 0.05 m (`assumed` tolerance): the comfortable stop lies at the line, so the gate's setback
//             max(0, min(drawn, seen − v²/2b)) is 0 (MSVehicle.cpp:2806, :2836–2837);
//   other     anything else.
const { loadCorridorScenario, CorridorWorld, corridorVehicleProfile } = await imp("research/corridor-world.mjs");
const moto = corridorVehicleProfile("motorcycle");
const B = moto.driverComfortBrakingMps2 === undefined ? moto.braking : Math.min(moto.braking, moto.driverComfortBrakingMps2);
console.log(`\nmotorcycle comfortable deceleration b = ${B} m/s²`);
const LINE_TOL_M = 0.05; // `assumed`: a comfortable stop within 5 cm of the line counts as "at the line"
const tally = {};
console.log("\n## A03 Junction S2 first motorcycles at 0 m");
for (const clip of ["A03-01", "A03-02", "A03-03"]) {
  const field = json(protocol.inputs.field_runs.find(r => r.clip === clip).path);
  const keys = new Set(blocks(field, "cycle"));
  for (let seed = 42; seed <= 51; seed += 1) {
    const name = `${clip}.junction.S2.${seed}.json`;
    const run = json(`${DIR}/runs/${name}`);
    const closedLoop = instantiateClosedLoop(json(`${DIR}/jobs/${name}`).variant.closed_loop, seed);
    const draw = compileSignalSetback(closedLoop.signal_stop_setback_m, profiles, undefined, { legacy: true }); // R20: G15 v1 draws
    const cases = run.cycles.filter(c => keys.has(c.green_start_ns) && c.motion.status === "paired" && c.motion.stop_distance_m === 0 &&
      c.crossings[0]?.type === "motorcycle");
    if (!cases.length) continue;
    const scenario = await loadCorridorScenario(`${DIR}/packages/${clip}-line12/manifest.json`, { useEnvLegacy: false });
    Object.assign(scenario.manifest.closed_loop, closedLoop);
    scenario.manifest.closed_loop.behaviour_legacy = "pre-g27"; // R20: G15 v1 is pinned in code
    const lane = scenario.map.lanes.find(l => l.id === "approach");
    const length = lane.centerline_m.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - lane.centerline_m[i][0], p[1] - lane.centerline_m[i][1]), 0);
    const ids = new Set(cases.map(c => c.crossings[0].agent_id));
    const state = new Map([...ids].map(id => [id, { onset: null, previous: null, brakes: 0, minSeen: Infinity, stopSeen: null }]));
    const world = new CorridorWorld({ useEnvLegacy: false });
    let frame = world.reset(scenario);
    let last = "green";
    do {
      frame = world.step();
      const signal = frame.observation.signals.AT.state;
      for (const a of frame.observation.agents) {
        if (!ids.has(a.id) || a.lane_id !== "approach") continue;
        const row = state.get(a.id);
        const seen = length - a.s_m - a.length_m / 2;
        const v = Math.hypot(...a.velocity_mps);
        if (signal === "yellow" && last !== "yellow") row.onset = { seen, v, brake: v * v / (2 * B), brakes: 0, decision: row.previous };
        if (signal === "green") row.previous = { seen, brake: v * v / (2 * B) };
        if (row.onset && signal !== "green") { row.minSeen = Math.min(row.minSeen, seen); if (v < 0.01) row.stopSeen = seen; }
      }
      // R28 (G27 1b Task 7D): pinned "pre-g27" (R20) like the G15 runs; a documented zero in an "off" run
      for (const e of frame.events) if (e.type === "safety_brake" && ids.has(e.agent_id) && state.get(e.agent_id).onset && signal !== "green") state.get(e.agent_id).onset.brakes += 1;
      last = signal;
    } while (!frame.done);
    for (const id of ids) {
      const { onset, stopSeen } = state.get(id);
      const drawn = draw({ id, type: "motorcycle" });
      const kind = !onset ? "other" : onset.v < 0.01 ? "standing" : onset.seen < onset.brake ? "T13-h" : onset.seen - onset.brake < LINE_TOL_M ? "line" : "other";
      tally[kind] = (tally[kind] ?? 0) + 1;
      tally[`${kind}_with_safety_brake`] = (tally[`${kind}_with_safety_brake`] ?? 0) + (onset?.brakes > 0 ? 1 : 0);
      console.log(clip, seed, id, kind, `drawn ${drawn.toFixed(3)}`, onset ? `yellow-onset seen ${onset.seen.toFixed(2)} v ${onset.v.toFixed(2)} brake ${onset.brake.toFixed(2)} safety_brake ${onset.brakes}` +
        (onset.decision ? ` | decision step seen ${onset.decision.seen.toFixed(2)} brake ${onset.decision.brake.toFixed(2)}` : "") : "not on the approach at any yellow onset", `stopped at seen ${stopSeen?.toFixed(3)}`);
    }
  }
}
console.log(JSON.stringify(tally));
