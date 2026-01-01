import { parseArgs } from "node:util";

import { MERGE_OUTLET_CLEARANCE_M, compileMergeGuard } from "./corridor-merge-guard.mjs";
import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";

const POSITION_TOLERANCE_M = 1e-7;
const STOPPED_SPEED_MPS = 1e-7;

export function createVdMergeOccupancyAudit(map, stepNs, warmupTicks = 0) {
  requireValid(Number.isSafeInteger(stepNs) && stepNs > 0 && Number.isSafeInteger(warmupTicks) && warmupTicks >= 0,
    "Invalid merge audit timestep or warm-up");
  requireValid(!map.lane_change_zones?.length && map.merge_zones?.length > 0,
    "Merge occupancy audit requires merge zones and fixed lanes");
  const buildRoute = compileRoutes(map);
  compileMergeGuard(map, buildRoute, POSITION_TOLERANCE_M);
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const related = new Map();
  const add = (lane, region) => {
    if (!related.has(lane)) related.set(lane, []);
    related.get(lane).push(region);
  };
  const zones = new Map(map.merge_zones.map(zone => {
    const { target_lane_id: target, approach_lane_ids: approaches, hold_distance_m: hold,
      approach_hold_by_type_m: typed, outlet_clearance_m: clearance = MERGE_OUTLET_CLEARANCE_M, mode = "exclusive" } = zone;
    requireValid(mode === "exclusive", `Merge occupancy audit requires exclusive release at ${target}`);
    const phase_ticks = Object.fromEntries(["clear", "before_seam_clearance", "outlet_clearance"].map(phase =>
      [phase, { without_stopped_at_hold: 0, with_stopped_at_hold: 0 }]));
    const stopped_at_hold_ticks = Object.fromEntries(approaches.map(lane => [lane, 0]));
    const entries_by_approach_lane = { ...stopped_at_hold_ticks };
    const row = { phase_ticks, stopped_at_hold_ticks, entries_by_approach_lane };
    add(target, { row, clearance });
    for (const lane of approaches) {
      requireValid(lanes.get(lane).successors.length === 1, `Merge audit requires one successor at ${lane}`);
      add(lane, { row, length: buildRoute([lane]).length, hold, typed: typed?.[lane] });
    }
    return [target, row];
  }));

  let tick = 0;
  return {
    step({ observation, events }) {
      requireValid(observation.tick === tick + 1, "Merge audit requires consecutive steps starting at tick 1");
      tick++;
      if (tick <= warmupTicks) return;
      const occupied = new Map();
      const waiting = new Set();
      for (const { lane_id: lane, id, type, s_m: center, length_m: length, velocity_mps: velocity, valid } of observation.agents) {
        const regions = related.get(lane);
        if (valid === false || !regions) continue;
        requireValid(Number.isFinite(center) && Number.isFinite(length) && length > 0, `Missing lane pose for ${id}`);
        const half = length / 2;
        for (const region of regions) {
          const { row, clearance } = region;
          const rear = center - half;
          let phase;
          if (clearance !== undefined) {
            if (rear < clearance - POSITION_TOLERANCE_M) phase = rear < -POSITION_TOLERANCE_M ?
              "before_seam_clearance" : "outlet_clearance";
          } else {
            const stop = region.length - (region.typed?.[type] ?? region.hold);
            const front = center + half;
            if (front > stop + POSITION_TOLERANCE_M) phase = "before_seam_clearance";
            if (Math.abs(front - stop) <= POSITION_TOLERANCE_M && velocity.every(v => Math.abs(v) <= STOPPED_SPEED_MPS)) {
              row.stopped_at_hold_ticks[lane]++;
              waiting.add(row);
            }
          }
          if (phase) {
            requireValid(!occupied.has(row), `Multiple occupants of an exclusive merge at step ${tick}`);
            occupied.set(row, phase);
          }
        }
      }
      for (const row of zones.values()) {
        const key = waiting.has(row) ? "with_stopped_at_hold" : "without_stopped_at_hold";
        row.phase_ticks[occupied.get(row) ?? "clear"][key]++;
      }
      for (const event of events) {
        if (event.type === "merge_zone_enter") zones.get(event.target_lane_id).entries_by_approach_lane[event.approach_lane_id]++;
      }
    },
    result() {
      return { measured_ticks: Math.max(0, tick - warmupTicks), by_target_lane: Object.fromEntries(zones) };
    },
  };
}

if (import.meta.main) {
  try {
    const { positionals, values } = parseArgs({ allowPositionals: true, options: { "warmup-minutes": { type: "string", default: "0" } } });
    requireValid(positionals.length === 1 && /^\d+$/.test(values["warmup-minutes"]),
      "Usage: node research/vd-merge-occupancy.mjs <VD scenario manifest> [--warmup-minutes N]");
    const scenario = await loadCorridorScenario(positionals[0]);
    const step_ns = scenario.manifest.step_ns;
    const warmupTicks = Number(values["warmup-minutes"]) * 60e9 / step_ns;
    const audit = createVdMergeOccupancyAudit(scenario.map, step_ns, warmupTicks);
    const world = new CorridorWorld();
    world.reset(scenario);
    let frame;
    do {
      frame = world.step();
      audit.step(frame);
    } while (!frame.done);
    console.log(JSON.stringify({ source: scenario.manifest.source, step_ns, warmup_ticks: warmupTicks, ...audit.result() }, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
