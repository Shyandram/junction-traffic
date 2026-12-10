// v10 T4: Ankeng before/after of the motorcycle lateral default. REPORT ONLY: no labels, no fitting, no verdict (design 5 "only report", 10.9, 12.3).
//
//   node research/v10/moto-ankeng.mjs --out FILE [--modes default,off] [--days ankeng-2025-04-21,ankeng-2025-04-28]
//
// The two Ankeng development days of confirmation round 1 (ledger role development, purpose `develop`): ankeng-2025-04-21 and ankeng-2025-04-28, and no other day: the id list
// is fixed here and every day goes through parity/ankeng-run-cpp.mjs loadAnkengDay (v2 ledger, purpose develop, every file rehashed), which refuses holdout, replacement
// and alternate days. The Junction run is the one of research/v09/confirmation-run.mjs (frozen-params-v1 Junction vector, seed 42, behaviour_set of
// ankengBehaviourSet, behaviourLegacy null, capacity-fixed-14 windows), once with the closed_loop as the scenario builds it (default) and once with
// motorcycle_lateral "off". Per day and mode: per-station speed MAE, flow WAPE, the registered combination 0.5 * mean over the two stations of (MAE / 5 + WAPE / 0.15),
// the frame hash of every window, the number of motorcycle requests, the derived zones (junction_moto_lateral_test --counts) and the filtering events seen.
// Only aggregates are written; no data fragment is stored or printed.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { ANKENG_STATIONS, ankengModel, ankengScenarios, loadAnkengDay, poolWindows, runWindowCpp, scoreWindow } from "../../parity/ankeng-run-cpp.mjs";
import { loadLedgerV2 } from "../../parity/ledger-v2.mjs";
import { ROOT } from "../../parity/ledger.mjs";
import { writeCorridorPackage } from "../corridor-package.mjs";
import { ankengBehaviourSet, ankengObjective } from "../v09/closed-loop-ankeng.mjs";
import { loadBase } from "../v09/closed-loop-fit.mjs";
import { loadFrozen } from "../v09/frozen-params.mjs";

export const DAYS = Object.freeze(["ankeng-2025-04-21", "ankeng-2025-04-28"]);
export const SEED = 42;  // ANKENG_JUNCTION_SEED of confirmation-run.mjs: the Ankeng scene has no seed-dependent trait
const { values } = parseArgs({ options: { out: { type: "string" }, modes: { type: "string" }, days: { type: "string" } } });
if (!values.out) { console.error("usage: moto-ankeng.mjs --out FILE [--modes default,off] [--days a,b]"); process.exit(2); }
const modes = (values.modes ?? "default,off").split(",");
const days = (values.days ?? DAYS.join(",")).split(",");
for (const day of days) if (!DAYS.includes(day)) throw new Error(`only ${DAYS.join(", ")} may be run, got ${day}`);
const strip = ({ rows: _rows, ...rest }) => rest;
const probe = process.env.JUNCTION_MOTO_LATERAL_TEST;

const frozen = loadFrozen();
const base = loadBase(JSON.parse(readFileSync(new URL("../v09/results/direct-start.json", import.meta.url), "utf8")));
const ledger = loadLedgerV2();
const rows = [];
for (const dayId of days) {
  const day = await loadAnkengDay(dayId, { ledger, root: ROOT, purpose: "develop" });
  const model = await ankengModel(day.inventory, { root: ROOT });
  const scenarios = ankengScenarios(model, day.field, { behaviourLegacy: null });
  const set = ankengBehaviourSet(base, frozen.junction.x, SEED);
  // motorcycle demand and the derivation of the first window (counts only)
  const types = {};
  for (const scenario of scenarios) for (const arrival of scenario.arrivals) types[arrival.type ?? "car"] = (types[arrival.type ?? "car"] ?? 0) + 1;
  let derivation = null;
  if (probe) {
    const scratch = mkdtempSync(join(tmpdir(), "v10-ankeng-"));
    try {
      await writeCorridorPackage(scenarios[0], join(scratch, "pkg"));
      const out = spawnSync(probe, ["--counts", join(scratch, "pkg")], { encoding: "utf8" }).stdout.trim().split("\n").pop();
      const report = JSON.parse(out);
      derivation = { derived: report.derived, motorcycle_requests: report.motorcycle_requests, lanes: report.lanes, lanes_motorcycle: report.lanes_motorcycle, lanes_zoned: report.lanes_zoned, edge_zones: report.edge_zones, seam_pairs: report.seam_pairs };
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  }
  for (const mode of modes) {
    const windows = [];
    const events = {};
    for (const scenario of scenarios) {
      const closedLoop = { ...scenario.manifest.closed_loop, behaviour_set: set, ...(mode === "off" && { motorcycle_lateral: "off" }) };
      const withSet = { ...scenario, manifest: { ...scenario.manifest, closed_loop: closedLoop } };
      const { start_minute_index: startIndex } = scenario.manifest.generation.window;
      const run = await runWindowCpp(withSet, model, { onEvent: event => { if (/filter|seam|contact|overrun|touch/.test(event.type)) events[event.type] = (events[event.type] ?? 0) + 1; } });
      windows.push({ score: scoreWindow(run.bins, day.field.bins, startIndex), frames_sha256: run.frames_sha256 });
    }
    const pooled = poolWindows(windows.map(w => w.score));
    const perStation = Object.fromEntries(ANKENG_STATIONS.map(id => [id, { speed_mae_kph: strip(pooled[id]).speed_mae_kph, flow_wape: strip(pooled[id]).flow_wape }]));
    rows.push({ day: dayId, role: day.role, mode, windows: windows.length, motorcycle_requests: types.motorcycle ?? 0, arrival_types: types, derivation, stations: perStation, objective: ankengObjective(pooled),
      events, frames_sha256: windows.map(w => w.frames_sha256) });
    console.log(JSON.stringify({ day: dayId, mode, objective: rows.at(-1).objective, stations: perStation, motorcycle_requests: types.motorcycle ?? 0, events }));
  }
}
const same = days.map(day => { const [a, b] = ["default", "off"].map(mode => rows.find(r => r.day === day && r.mode === mode)); return a && b ? { day, frames_identical: JSON.stringify(a.frames_sha256) === JSON.stringify(b.frames_sha256) } : null; }).filter(Boolean);
writeFileSync(resolve(values.out), `${JSON.stringify({ schema: "v10-t4-ankeng-before-after-v1", seed: SEED, rows, comparison: same }, null, 1)}\n`);
console.log(JSON.stringify({ comparison: same }));
