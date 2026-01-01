import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { requireValid } from "./road-map.mjs";
import { loadCorridorClassCounts, prepareMixedYingcai, runMixedYingcai, YINGCAI_FLEET_CASES } from "./yingcai-mixed-traffic.mjs";
import { loadYingcaiSumoTools, runSumoCase } from "./yingcai-sumo.mjs";
import { loadYingcaiInputs } from "./yingcai-turn-demand.mjs";

const readJson = async path => JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
const writeJson = (path, value) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
const classes = ["car", "motorcycle"];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const movementDemand = row => row.movements.map(({ id, requested_pcu }) => [id, requested_pcu]);

export function compareMixedYingcai(input, junction, sumo) {
  const { scenario } = input;
  const demand = createHash("sha256").update(JSON.stringify(scenario.arrivals)).digest("hex");
  const { cycle_seconds, green_seconds } = scenario.manifest.generation;
  for (const row of [junction, sumo]) {
    requireValid(row?.scenario === scenario.manifest.scenario_id && row.study === input.study && row.demand_sha256 === demand &&
      row.requested_vehicles === scenario.arrivals.length && row.requested_pcu === input.period.total && same(row.survey_window, input.period.window),
    `Unmatched C01 mixed demand for ${scenario.manifest.scenario_id}`);
    requireValid(row.cycle_seconds === cycle_seconds && same(row.green_seconds, green_seconds), `Unmatched C01 phase plan for ${row.scenario}`);
    requireValid(same(movementDemand(row), input.period.turns.map(({ id, pcu }) => [id, pcu])) &&
      classes.every(type => row.by_type[type].requested === scenario.arrivals.filter(request => request.type === type).length),
    `Unmatched C01 movement or vehicle class for ${row.scenario}`);
  }
  const metrics = row => ({ crossed_vehicles: row.crossed_during_window, crossed_pcu: row.crossed_during_window_pcu,
    side_road_pcu: row.movements.filter(move => ["b", "d"].includes(move.inlet)).reduce((sum, move) => sum + move.crossed_during_window_pcu, 0),
    waiting_to_enter_at_peak_end: row.waiting_to_enter_at_window_end,
    crossed_by_type: Object.fromEntries(classes.map(type => [type, row.by_type[type].crossed_during_window])) });
  return { scenario: sumo.scenario, study: sumo.study, survey_window: sumo.survey_window, demand_sha256: demand,
    requested_pcu: sumo.requested_pcu, requested_vehicles: sumo.requested_vehicles,
    requested_by_type: Object.fromEntries(classes.map(type => [type, sumo.by_type[type].requested])),
    junction: metrics(junction), sumo: metrics(sumo), sumo_collisions: sumo.collisions,
    junction_overlapping_frames: junction.footprints.overlapping_frames,
    junction_swept_overlaps: junction.footprints.swept_actors.overlapping_intervals,
    movements: sumo.movements.map((row, i) => ({ id: row.id, requested_pcu: row.requested_pcu,
      junction_crossed_pcu: junction.movements[i].crossed_during_window_pcu, sumo_crossed_pcu: row.crossed_during_window_pcu })) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { out: { type: "string" }, period: { type: "string" }, station: { type: "string" },
    sumo: { type: "string" }, netconvert: { type: "string" }, "junction-dir": { type: "string" } } });
  requireValid(values.out, "Supply --out with a new output directory");
  const output = resolve(values.out);
  const [{ binaries, versions }, data, fleet] = await Promise.all([loadYingcaiSumoTools(values), loadYingcaiInputs(), loadCorridorClassCounts()]);
  await mkdir(output);
  const cases = [];
  for (const period of values.period ? [values.period] : ["am", "pm"]) {
    const frozen = values["junction-dir"] ? (await readJson(join(values["junction-dir"], `${period}.json`))).cases
      .find(row => row.period === period)?.variants : null;
    requireValid(!values["junction-dir"] || Array.isArray(frozen), `No Junction replay report for ${period}`);
    for (const station of values.station ? [values.station] : YINGCAI_FLEET_CASES) {
      const input = prepareMixedYingcai(data, fleet, period, station);
      const junction = frozen ? frozen.find(row => row.study === station) : runMixedYingcai(input);
      const casePath = join(output, `${period}-${station}`);
      const sumo = await runSumoCase(input, casePath, binaries);
      const paired = compareMixedYingcai(input, junction, sumo);
      await writeJson(join(casePath, "junction-report.json"), junction);
      cases.push({ period, ...paired, sumo_vehicle_routes_sha256: sumo.vehicle_routes_sha256, junction_trace_sha256: junction.trace_sha256 });
    }
  }
  const comparison = { versions, cases };
  await writeJson(join(output, "comparison.json"), comparison);
  console.log(JSON.stringify(comparison, null, 2));
}
