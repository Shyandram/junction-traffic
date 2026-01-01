// AV port P2, Task 1: the corridor load benchmark (research/corridor-load-benchmark.mjs, createCorridorLoadScenario) as a
// synchronous-v1 build that port/episode.mjs accepts, with an ego on corridor 0. Measurement plumbing only: the map, the
// closures, the signal plan and every background arrival are the load scenario's own; only the delivery changes, from
// scenario.arrivals to per-tick boundary input.
import { createHash } from "node:crypto";

import { createCorridorLoadScenario } from "../../research/corridor-load-benchmark.mjs";
import { corridorVehicleProfile } from "../../research/corridor-world.mjs";
import { canonicalJson } from "../../studio/lab/provenance.mjs";

export const EGO_ID = "ego";
// Plan Task 1 interface: the ego joins at tick 300 (assumed in the plan).
export const DEFAULT_EGO_TICK = 300;
// The P1 limits (port/suite/template.mjs LIMITS; plan Task 1 interface).
const LIMITS = Object.freeze({ egoBlockedS: 180, entryCapTicks: 600 });

const sha256Hex = text => createHash("sha256").update(text).digest("hex");

// A boundary arrival needs a finite entry_front_s_m (research/corridor-boundary.mjs:17). As in port/suite/conversion-probe.mjs
// boundaryArrival, the default is the core's own for a scheduled arrival, the vehicle length, and `tick` becomes the
// schedule key.
function boundaryArrival({ tick, ...row }) {
  return { ...row, entry_front_s_m: row.entry_front_s_m ?? corridorVehicleProfile(row.type).length };
}

// syncLoadScenario({ corridors, mode, egoTick }) -> { build }. The ego is a car on the start and end lanes of corridor 0's
// first arrival. Its desired_mps mirrors that arrival (assumed: the P1 conversion's `like` rule, port/suite/conversion-probe.mjs
// egoArrival); its entry front is the car length, like every converted arrival.
export function syncLoadScenario({ corridors, mode = "closed", egoTick = DEFAULT_EGO_TICK } = {}) {
  const scenario = createCorridorLoadScenario({ corridors, mode });
  const { duration_ticks: durationTicks } = scenario.manifest;
  if (!Number.isSafeInteger(egoTick) || egoTick < 1 || egoTick > durationTicks) {
    throw new Error(`egoTick must be an integer in 1..${durationTicks}, got ${egoTick}`);
  }
  const arrivals = scenario.arrivals;
  scenario.arrivals = [];
  scenario.manifest.closed_loop = { ...scenario.manifest.closed_loop, external_flow: true, boundary_exchange: "synchronous-v1" };
  const schedule = new Map();
  const input = tick => {
    if (!schedule.has(tick)) schedule.set(tick, { target_tick: tick });
    return schedule.get(tick);
  };
  for (const row of arrivals) (input(row.tick).arrivals ??= []).push(boundaryArrival(row));
  const first = arrivals.find(row => row.id.startsWith("0:"));
  const ego = { id: EGO_ID, type: "car", start_lane_id: first.start_lane_id, end_lane_id: first.end_lane_id,
    ...(first.desired_mps !== undefined && { desired_mps: first.desired_mps }), entry_front_s_m: corridorVehicleProfile("car").length };
  (input(egoTick).arrivals ??= []).push(ego);
  const sorted = new Map([...schedule].sort(([a], [b]) => a - b));
  return {
    build: {
      scenario, schedule: sorted,
      ego: { id: EGO_ID, entryTick: egoTick, route: { start_lane_id: ego.start_lane_id, end_lane_id: ego.end_lane_id } },
      limits: { durationTicks, ...LIMITS },
      scenarioSha256: sha256Hex(canonicalJson({ scenario, schedule: [...sorted] })),
    },
  };
}

// The same build with the ego's arrival taken out of the schedule (M1 level `syncnoego`).
export function withoutEgo(build) {
  const schedule = new Map();
  for (const [tick, input] of build.schedule) {
    if (!input.arrivals?.some(row => row.id === build.ego.id)) {
      schedule.set(tick, input);
      continue;
    }
    const arrivals = input.arrivals.filter(row => row.id !== build.ego.id);
    const { arrivals: _, ...rest } = input;
    schedule.set(tick, arrivals.length ? { ...rest, arrivals } : rest);
  }
  // Review M8: the hash names the schedule that actually runs, without the ego.
  return { ...build, schedule, scenarioSha256: sha256Hex(canonicalJson({ scenario: build.scenario, schedule: [...schedule] })) };
}
