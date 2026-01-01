import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const STEP_NS = 100_000_000;
const START = 50;
const END = 250;
const DURATION = 300;
const RAIN_RATE = 100;
const probes = [
  { id: "bridge", y: 0, z: 8, target: 97 },
  { id: "tunnel", y: 0, z: 0, target: 97, coverFrom: -1 },
  { id: "portal", y: 20, z: 0, target: 80, coverFrom: 30 },
];

export function createRadarRainScenario({ wet = false } = {}) {
  const name = wet ? "wet" : "clear";
  return {
    manifest: {
      schema_version: "0.1", scenario_id: `synthetic-radar-rain-${name}`, site_id: "synthetic-bridge-tunnel",
      coordinate_frame: { axes: "ENU", origin: null }, step_ns: STEP_NS, duration_ticks: DURATION,
      closed_loop: { model: "lane-following-v1" },
      source: { dataset: "synthetic", release: "radar-rain-1", recording_id: name },
    },
    map: {
      topology_version: "connected-3d-v1",
      lanes: probes.map(({ id, y, z }) => ({ id, centerline_m: [[0, y, z], [120, y, z]], width_m: 3.5,
        successors: [], allowed_types: ["car"], road_class: id === "portal" ? "rural" : id })),
      movements: [], stop_lines: [], signal_groups: [],
      roadside_stops: probes.map(({ id, target }) => ({ id: `${id}-target`, lane_id: id, s_m: target,
        type: "car", lateral_offset_m: 0, kind: "obstruction" })),
    },
    arrivals: [],
    weather: {
      ...(wet && { ambient: [{ tick: START, until_tick: END, condition: "heavy_rain", rain_mm_h: RAIN_RATE }] }),
      volumes: probes.filter(({ coverFrom }) => coverFrom !== undefined).map(({ id, y, coverFrom }) => ({
        id: `${id}-shelter`, min_m: [coverFrom, y - 2, -1], max_m: [117, y + 2, 3], tick: 0, until_tick: DURATION + 1,
        shelter_from_ambient: true,
      })),
    },
    range_sensors: { sensors: probes.map(({ id, y, z }) => ({ id, type: "radar", position_m: [0, y, z + 0.75], yaw_rad: 0,
      range_m: 100, period_ticks: 1, half_fov_rad: 0.05, half_vertical_fov_rad: 0.03, rain_attenuation: { frequency_ghz: 77 } })) },
  };
}

function measure(wet) {
  const world = new CorridorWorld();
  const byProbe = value => Object.fromEntries(probes.map(({ id }) => [id, value]));
  const counts = { before_rain: byProbe(0), during_rain: byProbe(0), after_rain: byProbe(0) };
  const first_wet_echo_db = byProbe(null), recovery_tick = byProbe(null);
  const lost = new Set();

  function observe({ tick, range_measurements }) {
    const period = tick < START ? "before_rain" : tick < END ? "during_rain" : "after_rain";
    for (const { sensor_id: id, detections } of range_measurements) {
      counts[period][id] += detections.length;
      if (period === "during_rain") {
        if (detections.length) first_wet_echo_db[id] ??= detections[0].rain_attenuation_db;
        else lost.add(id);
      } else if (period === "after_rain" && detections.length && lost.has(id)) recovery_tick[id] ??= tick;
    }
  }

  observe(world.reset(createRadarRainScenario({ wet })));
  let frame;
  do { frame = world.step(); observe(frame.observation); } while (!frame.done);
  return { ...counts, first_wet_echo_db, recovery_tick };
}

export function runRadarRainExperiment() {
  return { experiment: "radar-rain-and-tunnel-shelter", frequency_ghz: 77, wet_rate_mm_h: RAIN_RATE,
    wet_interval_ticks: [START, END], cases: { clear: measure(false), wet: measure(true) } };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" } } });
    if (values.export !== undefined) console.log(await writeCorridorPackage(createRadarRainScenario({ wet: true }), values.export));
    else console.log(JSON.stringify(report = runRadarRainExperiment(), null, 2));
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(runRadarRainExperiment(), "cases", "wet")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
