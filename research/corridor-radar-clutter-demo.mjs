import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const conditions = ["dry", "wet", "tunnel"];
const stepNs = 100_000_000;
const durationTicks = 120;
const wetFrom = 20;
const wetUntil = 80;
const rainRate = 25;
const portalX = 8;
const radarX = -10;
const radarSeed = 42;

export function createRadarClutterScenario({ condition = "tunnel" } = {}) {
  requireValid(conditions.includes(condition), `Unknown radar clutter condition: ${condition}`);
  const weather = {
    volumes: condition === "tunnel" ? [{ id: "tunnel-shelter", tick: 0, until_tick: durationTicks + 1,
      min_m: [-15, -10, -5], max_m: [portalX, 10, 8], shelter_from_ambient: true }] : [],
  };
  if (condition !== "dry") weather.ambient = [{ tick: wetFrom, until_tick: wetUntil, rain_mm_h: rainRate }];

  return {
    manifest: { schema_version: "0.1", scenario_id: `radar-clutter-${condition}`, site_id: "synthetic-radar-portal",
      coordinate_frame: { axes: "ENU" }, step_ns: stepNs, duration_ticks: durationTicks,
      source: { dataset: "synthetic", release: "radar-clutter-1", recording_id: condition },
      closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [
      { id: "approach", centerline_m: [[-4, 0, 0], [portalX, 0, 0]], successors: ["exit"], road_class: "tunnel",
        allowed_types: ["car"] },
      { id: "exit", centerline_m: [[portalX, 0, 0], [50, 0, 0]], successors: [], allowed_types: ["car"] },
    ], movements: [], stop_lines: [], signal_groups: [] },
    arrivals: [{ id: "target", tick: 1, type: "car", start_lane_id: "approach", end_lane_id: "exit",
      desired_mps: 5, entry_speed_mps: 5 }],
    weather,
    range_sensors: { sensors: [{
      id: "portal-radar", type: "radar", position_m: [radarX, 0, 1], yaw_rad: 0, range_m: 40,
      half_fov_rad: 0.15, half_vertical_fov_rad: 0.1, period_ticks: 2, latency_ticks: 2,
      rain_clutter: { seed: radarSeed, trials_per_scan: 16, reference_rain_mm_h: 20, probability_at_reference: 0.5, fall_speed_mps: 5 },
      measurement_error: { seed: 97, range_half_width_m: 0.5, radial_speed_half_width_mps: 0.3 },
    }] },
  };
}

function blankCounts() {
  return { scans: 0, hard_targets: 0, rain_clutter: 0, rain_clutter_inside_portal: 0, rain_clutter_beyond_portal: 0 };
}

function measure(scenario) {
  const world = new CorridorWorld();
  const trafficHash = createHash("sha256");
  const radarHash = createHash("sha256");
  const intervals = { before_rain: blankCounts(), rain_window: blankCounts(), after_rain: blankCounts() };
  function sample({ agents, range_measurements, tick }, events) {
    trafficHash.update(JSON.stringify({ tick, agents, events }) + "\n");
    for (const measurement of range_measurements) {
      radarHash.update(JSON.stringify(measurement) + "\n");
      const counts = measurement.tick < wetFrom ? intervals.before_rain :
        measurement.tick < wetUntil ? intervals.rain_window : intervals.after_rain;
      counts.scans++;
      for (const detection of measurement.detections) {
        if (detection.return_kind === "hard_target") counts.hard_targets++;
        else if (detection.return_kind === "rain_clutter") {
          counts.rain_clutter++;
          const x = radarX + detection.range_m * Math.cos(detection.azimuth_rad) * Math.cos(detection.elevation_rad);
          if (x <= portalX) counts.rain_clutter_inside_portal++;
          else counts.rain_clutter_beyond_portal++;
        }
      }
    }
  }
  sample(world.reset(scenario), []);
  let result;
  do {
    result = world.step();
    sample(result.observation, result.events);
  } while (!result.done);
  return { intervals, traffic_sha256: trafficHash.digest("hex"), radar_sha256: radarHash.digest("hex") };
}

export function compareRadarClutter() {
  return {
    study: "synthetic-radar-clutter-v1", step_ns: stepNs, seed: radarSeed, portal_x_m: portalX,
    rain_window: { tick: wetFrom, until_tick: wetUntil, rain_mm_h: rainRate },
    cases: Object.fromEntries(conditions.map(condition => [condition, measure(createRadarClutterScenario({ condition }))])),
  };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, condition: { type: "string" }, export: { type: "string" } } });
    requireValid(values.condition === undefined || values.export !== undefined, "Use --condition with --export");
    if (values.export === undefined) console.log(JSON.stringify(report = compareRadarClutter(), null, 2));
    else console.log(JSON.stringify({ manifest: await writeCorridorPackage(
      createRadarClutterScenario({ condition: values.condition }), values.export) }));
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareRadarClutter(), "cases", values.condition ?? "tunnel")), exclude: ["seed"] });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
