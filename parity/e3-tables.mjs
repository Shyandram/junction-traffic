// DESCRIPTIVE ONLY, untested (Task 18 ruling; precedent parity/e2-tables.mjs): nothing here feeds a verdict.
// G15 Task 18: the descriptive E3 tables of docs/car-traffic-parity-results.md §P3 (not part of any verdict; the verdicts
// are `node parity/cli.mjs report E3`). Reads the E3 runs and records under .junction-env/results/g15/E3 and the locked
// field runs of the six development clips, after the ledger gate. Every table reads the start rows (cycles[].starts) of the
// complete field cycles (amit-metrics blocks "cycle", the target's cycle set); seeded groups pool their 10 seeds.
// Prints: green-to-move by site, class and position group; the R13 model-minus-field onset bias over the paired starts;
// lead MAE; start-wave slope and saturation headway per clip; the direction-only check of car start-up time against the
// motorcycles queued ahead; the release bases of R2 and the translation cross-check against the stored records.
// Usage, from the repository root: node parity/e3-tables.mjs
import { readFileSync as read, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const imp = p => import(resolve(ROOT, p));
process.chdir(ROOT);
const { DESCRIPTORS, METRICS, blocks, confirmedOnsets } = await imp("parity/amit-metrics.mjs");
const { quantile } = await imp("parity/stats.mjs");
const { assertUsable, loadLedger } = await imp("parity/ledger.mjs");
const json = p => JSON.parse(read(p, "utf8"));
const DIR = ".junction-env/results/g15/E3";
// The locked protocol and the field runs through readLockedFieldRun (protocol.inputs.field_runs and the starts pin).
const { contrastTable, lockedFieldRuns } = await imp("parity/experiment.mjs");
const { loadLockedProtocol } = await imp("parity/protocol.mjs");
const locked = loadLockedProtocol();
const ledger = loadLedger();
const CLIPS = { A02: ["A02-01", "A02-02", "A02-03"], A03: ["A03-01", "A03-02", "A03-03"] };
for (const clips of Object.values(CLIPS)) for (const clip of clips) assertUsable(ledger, `amit-${clip}`, "develop");
const field = Object.fromEntries(lockedFieldRuns(locked, Object.values(CLIPS).flat()).map(run => [run.clip, run]));
const SEEDS = [42, 43, 44, 45, 46, 47, 48, 49, 50, 51];
const GROUPS = [["junction", "R0", [null]], ["junction", "R1", SEEDS], ["junction", "R2", SEEDS], ["sumo", "default", SEEDS], ["sumo", "R2", SEEDS]];
const name = (clip, engine, variant, seed) => `${clip}.${engine}.${variant}.${seed ?? "det"}.json`;
const runOf = (...k) => json(`${DIR}/runs/${name(...k)}`);
const fin = v => typeof v === "number" && Number.isFinite(v);
const f3 = v => (v === null || v === undefined ? "—" : v.toFixed(3));
const q = (xs, p) => (xs.length ? quantile(xs, p) : null);
const mean = xs => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null);
const groupOf = position => (position === 1 ? "1" : position <= 4 ? "2-4" : "5+");

/** Start rows of the complete field cycles (by key) of one run, with a confirmed onset. */
function starts(run, keys) {
  const byKey = new Map(run.cycles.map(c => [c.green_start_ns, c]));
  return keys.flatMap(key => (byKey.get(key)?.starts ?? []).filter(row => fin(row.onset_s)).map(row => ({ ...row, key })));
}

/** Motorcycle start rows of the same cycle nearer the stop line than the car (front_to_stop_m smaller): "queued ahead" [選擇]. */
const motorcyclesAhead = (rows, car) => rows.filter(r => r.key === car.key && r.type === "motorcycle" && r.front_to_stop_m < car.front_to_stop_m).length;
function olsSlope(points) {
  if (points.length < 2) return null;
  const mx = mean(points.map(p => p[0])), my = mean(points.map(p => p[1]));
  let sxx = 0, sxy = 0;
  for (const [x, y] of points) { sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); }
  return sxx > 0 ? sxy / sxx : null;
}
function direction(rows) {
  // Each cycle's own rows (every start row with an onset, any class) give the motorcycles ahead of each car start.
  const cars = rows.filter(r => r.type === "car");
  const points = cars.map(car => [motorcyclesAhead(rows, car), car.onset_s]);
  return { cars: cars.length, with_moto_ahead: points.filter(p => p[0] > 0).length, max_ahead: points.length ? Math.max(...points.map(p => p[0])) : null,
    slope_s_per_moto: olsSlope(points) };
}

const out = { g2m: [], bias: [], biasByGroup: [], lead: [], desc: [], dir: [], heads: [] };
for (const [site, clips] of Object.entries(CLIPS)) {
  const fieldRows = clips.flatMap(clip => starts(field[clip], blocks(field[clip], "cycle")).map(r => ({ ...r, clip, seed: null, key: `${clip}|${r.key}` })));
  const sides = [["field", null, [null], fieldRows]];
  for (const [engine, variant, seeds] of GROUPS) {
    const rows = clips.flatMap(clip => seeds.flatMap(seed => starts(runOf(clip, engine, variant, seed), blocks(field[clip], "cycle"))
      .map(r => ({ ...r, clip, seed, key: `${clip}|${seed}|${r.key}` }))));
    sides.push([engine, variant, seeds, rows]);
  }
  for (const [engine, variant, , rows] of sides) {
    const label = variant === null ? "field" : `${engine}.${variant}`;
    for (const type of ["car", "motorcycle"]) for (const pg of ["1", "2-4", "5+"]) {
      const xs = rows.filter(r => r.type === type && groupOf(r.position) === pg).map(r => r.onset_s);
      out.g2m.push({ site, group: label, type, position_group: pg, n: xs.length, q10: q(xs, 0.1), q50: q(xs, 0.5), q90: q(xs, 0.9) });
    }
    const d = direction(rows);
    out.dir.push({ site, group: label, ...d });
  }
  // R13 onset bias: model − field onset over the paired starts (same vehicle, same cycle, both confirmed), by the field row's
  // class and position group; the paired subset is the target's (amit-metrics startDistance).
  for (const [engine, variant, seeds] of GROUPS) {
    const diffs = [];
    for (const clip of clips) {
      const keys = blocks(field[clip], "cycle");
      const fByKey = new Map(field[clip].cycles.map(c => [c.green_start_ns, c]));
      for (const seed of seeds) {
        const run = runOf(clip, engine, variant, seed);
        const mByKey = new Map(run.cycles.map(c => [c.green_start_ns, c]));
        for (const key of keys) {
          const m = mByKey.get(key);
          if (!m) continue;
          const mOn = confirmedOnsets(m);
          for (const row of fByKey.get(key).starts.filter(r => fin(r.onset_s) && mOn.has(r.agent_id))) {
            diffs.push({ type: row.type, pg: groupOf(row.position), d: mOn.get(row.agent_id) - row.onset_s });
          }
        }
      }
      const runs = seeds.map(seed => runOf(clip, engine, variant, seed));
      out.desc.push({ clip, group: `${engine}.${variant}`,
        start_wave_slope_q50: q(runs.map(DESCRIPTORS.start_wave_slope_s_per_pos).filter(fin), 0.5),
        saturation_headway_q50: q(runs.map(DESCRIPTORS.saturation_headway_s).filter(fin), 0.5) });
    }
    const label = `${engine}.${variant}`;
    out.bias.push({ site, group: label, pairs: diffs.length, mean: mean(diffs.map(x => x.d)), q50: q(diffs.map(x => x.d), 0.5),
      earlier: diffs.filter(x => x.d < 0).length });
    for (const type of ["car", "motorcycle"]) for (const pg of ["1", "2-4", "5+"]) {
      const xs = diffs.filter(x => x.type === type && x.pg === pg).map(x => x.d);
      out.biasByGroup.push({ site, group: label, type, position_group: pg, pairs: xs.length, mean: mean(xs), q50: q(xs, 0.5) });
    }
    const runs = clips.flatMap(clip => seeds.map(seed => [clip, runOf(clip, engine, variant, seed)]));
    // Lead MAE per site: METRICS.lead_mae_s over each clip's complete cycles, then the mean of the clip values (descriptive).
    const perClip = clips.map(clip => METRICS.lead_mae_s.error(runs.filter(([c]) => c === clip).map(([, r]) => r), field[clip], blocks(field[clip], "cycle")));
    out.lead.push({ site, group: label, ...Object.fromEntries(clips.map((clip, i) => [clip, perClip[i]])) });
  }
  for (const clip of clips) out.desc.push({ clip, group: "field", start_wave_slope_q50: DESCRIPTORS.start_wave_slope_s_per_pos(field[clip]),
    saturation_headway_q50: DESCRIPTORS.saturation_headway_s(field[clip]) });
}

// Translation cross-check (Task 18 carry): every stored R2 record's start response against the report's printed rows.
const report = json(`${DIR}/report.json`);
const records = readdirSync(`${DIR}/records`).filter(n => n.includes(".junction.R2.")).map(n => json(`${DIR}/records/${n}`));
let checked = 0;
for (const row of report.start_translation.rows) {
  for (const record of records.filter(r => r.g15.clip === row.clip)) {
    const stored = record.parameters.variant.closed_loop.queue_start_response;
    const want = JSON.stringify({ distance_m: row.distance_m, trigger: { ...row.trigger, jitter_m: row.jitter_m } });
    if (JSON.stringify({ distance_m: stored.distance_m, trigger: stored.trigger }) !== want) throw new Error(`translation differs: ${record.g15.clip} seed ${record.g15.seed}`);
    checked++;
  }
}

const table = (rows, cols) => [cols.join(" | "), ...rows.map(r => cols.map(c => (typeof r[c] === "number" && !Number.isInteger(r[c]) ? f3(r[c]) : String(r[c] ?? "—"))).join(" | "))].join("\n");
console.log("## green-to-move onset_s (s) of start rows with a confirmed onset, complete field cycles; seeds pooled (descriptive, unpaired)");
console.log(table(out.g2m, ["site", "group", "type", "position_group", "n", "q10", "q50", "q90"]));
console.log("\n## R13 onset bias: model − field onset (s) over the paired starts");
console.log(table(out.bias, ["site", "group", "pairs", "mean", "q50", "earlier"]));
console.log("\n## onset bias by the field row's class and position group");
console.log(table(out.biasByGroup.filter(r => r.pairs), ["site", "group", "type", "position_group", "pairs", "mean", "q50"]));
console.log("\n## lead MAE (s) per clip (METRICS.lead_mae_s, seeds pooled)");
for (const [site, clips] of Object.entries(CLIPS)) console.log(table(out.lead.filter(r => r.site === site), ["site", "group", ...clips]));
console.log("\n## start-wave slope (s per position) and saturation headway (s, h_n n ≥ 5), median over seeds");
console.log(table(out.desc, ["clip", "group", "start_wave_slope_q50", "saturation_headway_q50"]));
console.log("\n## direction-only check: car onset_s against motorcycles queued ahead (same cycle, nearer the line) [選擇] definition");
console.log(table(out.dir, ["site", "group", "cars", "with_moto_ahead", "max_ahead", "slope_s_per_moto"]));
// Start-row statuses per group and site (every start row of the complete field cycles, with or without an onset).
const statuses = [];
for (const [site, clips] of Object.entries(CLIPS)) {
  const sides = [["field", clips.map(clip => [clip, field[clip]])],
    ...GROUPS.map(([engine, variant, seeds]) => [`${engine}.${variant}`, clips.flatMap(clip => seeds.map(seed => [clip, runOf(clip, engine, variant, seed)]))])];
  for (const [label, runs] of sides) {
    const counts = {};
    for (const [clip, run] of runs) {
      const keys = new Set(blocks(field[clip], "cycle"));
      for (const cycle of run.cycles.filter(c => keys.has(c.green_start_ns))) for (const row of cycle.starts) counts[row.status] = (counts[row.status] ?? 0) + 1;
    }
    const followers = runs.flatMap(([clip, run]) => run.cycles.filter(c => blocks(field[clip], "cycle").includes(c.green_start_ns)).flatMap(c => c.starts)).filter(r => r.position > 1).length;
    statuses.push({ site, group: label, followers, ...counts });
  }
}
console.log("\n## start-row statuses (complete field cycles; seeds pooled); followers = rows with position > 1");
console.log(table(statuses, ["site", "group", "followers", "paired", "pre_leader_start", "no_leader_trigger", "no_sustained_motion", "track_gap_before_motion"]));

// Where the field's heads (position 1, confirmed onset) sit in the model's chain, over the paired starts of each group.
const heads = [];
for (const [site, clips] of Object.entries(CLIPS)) for (const [engine, variant, seeds] of GROUPS) {
  const row = { site, group: `${engine}.${variant}`, "1": 0, "2-4": 0, "5+": 0 };
  for (const clip of clips) {
    const fByKey = new Map(field[clip].cycles.map(c => [c.green_start_ns, c]));
    for (const seed of seeds) {
      const mByKey = new Map(runOf(clip, engine, variant, seed).cycles.map(c => [c.green_start_ns, c]));
      for (const key of blocks(field[clip], "cycle")) {
        const model = new Map((mByKey.get(key)?.starts ?? []).filter(r => fin(r.onset_s)).map(r => [r.agent_id, r]));
        for (const r of fByKey.get(key).starts.filter(r => fin(r.onset_s) && r.position === 1 && model.has(r.agent_id))) row[groupOf(model.get(r.agent_id).position)]++;
      }
    }
  }
  heads.push(row);
}
console.log("\n## paired field heads by their model position group");
console.log(table(heads, ["site", "group", "1", "2-4", "5+"]));

// Unpaired field onsets (Task 18 fix round 1): a field confirmed onset in a complete cycle without a model confirmed onset of
// the same vehicle in the same cycle, by what the model run has for that vehicle.
const unpaired = [];
for (const [site, clips] of Object.entries(CLIPS)) for (const [engine, variant, seeds] of GROUPS) {
  const row = { site, group: `${engine}.${variant}`, field_onsets: 0, unpaired: 0, no_model_row: 0, same_cycle_no_onset: 0, other_cycle_only: 0 };
  for (const clip of clips) for (const seed of seeds) {
    const run = runOf(clip, engine, variant, seed);
    const rowsOf = new Map();
    for (const cycle of run.cycles) for (const r of cycle.starts) rowsOf.set(r.agent_id, [...(rowsOf.get(r.agent_id) ?? []), [cycle.green_start_ns, r]]);
    for (const key of blocks(field[clip], "cycle")) {
      for (const f of field[clip].cycles.find(c => c.green_start_ns === key).starts.filter(r => fin(r.onset_s))) {
        row.field_onsets++;
        const model = rowsOf.get(f.agent_id) ?? [];
        if (model.some(([k, r]) => k === key && fin(r.onset_s))) continue;
        row.unpaired++;
        if (!model.length) row.no_model_row++;
        else if (model.some(([k]) => k === key)) row.same_cycle_no_onset++;
        else row.other_cycle_only++;
      }
    }
  }
  unpaired.push(row);
}
console.log("\n## unpaired field onsets by what the model has for the vehicle (seeds pooled)");
console.log(table(unpaired, ["site", "group", "field_onsets", "unpaired", "no_model_row", "same_cycle_no_onset", "other_cycle_only"]));

// Cumulative effect I → S → R on the A02 primary metrics (spec §9 factorial note): the chosen E3 setting against E1's
// reference I0, as contrastTable (clip-stratified bootstrap, E1's units and δ). E2's S0 and E3's R0 are the fallbacks and
// their frames equal E1 I2's and each other's (frames_sha256 per clip, printed below).
const A02 = CLIPS.A02;
const e1Run = (clip, variant) => json(`.junction-env/results/g15/E1/runs/${clip}.junction.${variant}.det.json`);
const e2Run = (clip, variant) => json(`.junction-env/results/g15/E2/runs/${clip}.junction.${variant}.det.json`);
const cumulative = contrastTable({ fieldRuns: lockedFieldRuns(locked, A02), candidate: A02.map(clip => runOf(clip, "junction", "R0", null)),
  reference: A02.map(clip => e1Run(clip, "I0")), protocol: locked, experiment: "E1" });
console.log("\n## cumulative effect on A02: E3 chosen R0 − E1 I0 (E1 contrast units)");
console.log(table(cumulative.map(r => ({ metric: r.metric, point: r.point, lo: r.interval[0], hi: r.interval[1], delta: r.delta })), ["metric", "point", "lo", "hi", "delta"]));
console.log(table(A02.map(clip => ({ clip, I2: e1Run(clip, "I2").frames_sha256.slice(0, 12), S0: e2Run(clip, "S0").frames_sha256.slice(0, 12),
  R0: runOf(clip, "junction", "R0", null).frames_sha256.slice(0, 12) })), ["clip", "I2", "S0", "R0"]));
console.log(`\n## translation cross-check: ${checked} stored R2 records equal the report's printed translation rows`);
