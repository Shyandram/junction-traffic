// G27 phase 1b, Task 7C (rulings 1b-AI, 1b-AJ, 1b-AK): the crosswalk fixture of traffic-crossing-approach.test.mjs (a car at 10 m/s on `in`, a walker crossing at `walk`), copied so the
// case imports no test file. Test fixture, not a model value.
import { CorridorWorld } from "./corridor-world.mjs";

// `crosswalk` (optional): { path_m, conflict_bands } replacing the crosswalk geometry (a band-less crosswalk with `conflict_bands: undefined`); `carSpeed`: the car's entry and
// desired speed; `bridge`: a road over the junction box (z 6 m) whose movement crosses above the crosswalk; `carWait`: the car enters at rest and a red car signal at the `in` stop line (x 60) holds it for the whole run (a stationary car when it starts at the line),
// or until `carGreenTick` when that is given; `carEntrySpeed`: the car's entry speed when it is not `carSpeed` (with `carWait`, 0 by default)
export function scene({ legacy, start = 30, walkSpeed = 2, step = 0.1, runner = false, crosswalk, carSpeed = 10, carWait = false, carGreenTick, walkTick = 1, bridge = false,
  carEntrySpeed } = {}) {
  const lane = (id, from, to, successors) => ({ id, centerline_m: [[from, 0, 0], [to, 0, 0]], allowed_types: ["car"], successors });
  return {
    manifest: { schema_version: "0.1", scenario_id: "crossing-approach", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: Math.round(step * 1e9), duration_ticks: Math.round(32 / step), closed_loop: { model: "lane-following-v1", following: "leader-braking-v1",
        external_flow: true, boundary_exchange: "synchronous-v1", ...(legacy && { behaviour_legacy: legacy }) } },
    map: { topology_version: "connected-3d-v1", lanes: [lane("in", 0, 60, ["out"]), lane("out", 72, 140, []), ...bridge ? [
        { id: "over-in", centerline_m: [[65, -30, 6], [65, -6, 6]], allowed_types: ["car"], successors: ["over-out"] },
        { id: "over-out", centerline_m: [[65, 6, 6], [65, 30, 6]], allowed_types: ["car"], successors: [] }] : []],
      movements: [{ id: "through", incoming_lane_id: "in", outgoing_lane_id: "out", path_m: [[60, 0, 0], [72, 0, 0]] },
        ...bridge ? [{ id: "over", incoming_lane_id: "over-in", outgoing_lane_id: "over-out", path_m: [[65, -6, 6], [65, 6, 6]] }] : []],
      stop_lines: carWait ? [{ id: "in-stop", lane_id: "in", line_m: [[60, -2, 0], [60, 2, 0]] }] : [],
      signal_groups: [...runner ? [{ id: "walk-signal", movement_ids: [], stop_line_ids: [] }] : [], ...carWait ? [{ id: "car-signal", movement_ids: ["through"], stop_line_ids: ["in-stop"] }] : []],
      crosswalks: [{ id: "walk", path_m: crosswalk?.path_m ?? [[65, -9, 0], [65, 9, 0]], conflict_movement_ids: ["through"], ...(runner && { signal_group_id: "walk-signal" }),
        ...(crosswalk ? crosswalk.conflict_bands && { conflict_bands: crosswalk.conflict_bands } : { conflict_bands: [{ movement_id: "through", start_s_m: 8, end_s_m: 10, yield_approach_m: 0 }] }) }] },
    arrivals: [{ id: "car", type: "car", tick: 1, start_lane_id: "in", end_lane_id: "out", desired_mps: carSpeed, entry_speed_mps: carEntrySpeed ?? (carWait ? 0 : carSpeed), entry_front_s_m: start }],
    // ruling 1b-AL: a walker who is not a red-light runner waits for a gap, so a car that cannot stop for the walker needs a runner (a red-entry walker on a red signal)
    pedestrians: [{ id: "person", crosswalk_id: "walk", tick: walkTick, speed_mps: walkSpeed, ...(runner && { red_entry_until_tick: 100 }) }],
    ...((runner || carWait) && { signalIntervals: [...runner ? [{ signal_group_id: "walk-signal", state: "red", tick: 0, until_tick: 400, source: "synthetic" }] : [],
      ...carWait ? carGreenTick ? [{ signal_group_id: "car-signal", state: "red", tick: 0, until_tick: carGreenTick, source: "synthetic" },
        { signal_group_id: "car-signal", state: "green", tick: carGreenTick, until_tick: 400, source: "synthetic" }] :
        [{ signal_group_id: "car-signal", state: "red", tick: 0, until_tick: 400, source: "synthetic" }] : []] }),
  };
}

const KEEP = /_overrun$|^vehicle_contact$|^road_incident_applied$|^safety_brake$|^gap_intrusion$/;
const KEEP_DONE = /_overrun$|^vehicle_contact$|^road_incident_applied$|^safety_brake$|^gap_intrusion$|^despawn$/;

/** Runs the fixture and returns a JSON-able trace: per tick the car and the walker, and the overrun, contact and incident events (`despawns`: the despawns too). */
export function runCrosswalk(options, ticks = 120, despawns = false) {
  const keep = despawns ? KEEP_DONE : KEEP;
  const world = new CorridorWorld();
  world.reset(scene(options));
  const frames = [], runnerOnsets = new Map();
  for (let tick = 1; tick <= ticks; tick++) {
    const frame = world.step({ target_tick: tick });
    for (const [key, couldNotStop] of world.runnerOnsets()) if (!runnerOnsets.has(key)) runnerOnsets.set(key, couldNotStop);
    const car = frame.observation.agents.find(agent => agent.id === "car");
    const person = frame.observation.agents.find(agent => agent.id === "person");
    frames.push({ tick, car: car && { lane: car.lane_id, s: car.s_m, x: car.position_m[0], v: Math.hypot(...car.velocity_mps), wait: car.wait_reason, length: car.length_m, width: car.width_m },
      person: person && { position: person.position_m }, events: frame.events.filter(event => keep.test(event.type)) });
  }
  return { frames, contacts: world.contactIncidents(), runnerOnsets: [...runnerOnsets] }; // every car|runner onset judged during the run (C-ON1)
}

// Review 7cP fixtures (C-AL1, C-AL2, C-AK1, C-ON1): the crosswalk variants. Test fixtures, not model values.
/** C-AL1: the conflict band narrowed to [8.6, 9.4] m, narrower than the car's path (the car is 1.78 m wide). */
export const NARROW_BAND = { path_m: [[65, -9, 0], [65, 9, 0]], conflict_bands: [{ movement_id: "through", start_s_m: 8.6, end_s_m: 9.4, yield_approach_m: 0 }] };
/** C-AL2: a band-less (whole) crosswalk that starts at the curb, 1.5 m from the lane centre. */
export const CURB_WHOLE = { path_m: [[65, -1.5, 0], [65, 9, 0]], conflict_bands: undefined };
/** C-AL2: a band-less crosswalk whose start pose is already in the car's path. */
export const IN_PATH_WHOLE = { path_m: [[65, -1, 0], [65, 9, 0]], conflict_bands: undefined };
/** C-AK1: a crosswalk at x 57 on lane `in`, under a car held at the x 60 stop line. */
export const UNDER_CAR = { path_m: [[57, -9, 0], [57, 9, 0]], conflict_bands: [{ movement_id: "through", start_s_m: 8, end_s_m: 10, yield_approach_m: 0 }] };
/** C-AK1 (review I-7): a runner crosswalk at x 50 on lane `in` that a 10 m/s car is already over. */
export const SIDE_RUNNER = { path_m: [[50, -1.6, 0], [50, 9, 0]], conflict_bands: [{ movement_id: "through", start_s_m: 0.4, end_s_m: 2.6, yield_approach_m: 0 }] };
/** C-ON1 (1b-AJ model twin): a diagonal crosswalk whose runner walks toward the car while it crosses. */
export const DIAGONAL = (() => {
  const length = Math.hypot(8, 18);
  return { path_m: [[68, -9, 0], [60, 9, 0]], conflict_bands: [{ movement_id: "through", start_s_m: length / 2 - 1.2, end_s_m: length / 2 + 1.2, yield_approach_m: 0 }] };
})();

/** Review P C-1: a band-less crosswalk at x 58 whose start pose (y -0.5) is under a car held at the x 60 stop line. */
export const UNDER_CAR_WHOLE = { path_m: [[58, -0.5, 0], [58, 9, 0]], conflict_bands: undefined };

/** Review P (C-1 variant): a crosswalk at x 57 on lane `in` with a wide declared band [5, 13] m (y -4 to 4), wider than the car's path. */
export const WIDE_BAND = { path_m: [[57, -9, 0], [57, 9, 0]], conflict_bands: [{ movement_id: "through", start_s_m: 5, end_s_m: 13, yield_approach_m: 0 }] };
/** Review P (C-AL1, x 59.9): the same band on a crosswalk straddling the x 60 stop line. */
export const LINE_BAND = { path_m: [[59.9, -9, 0], [59.9, 9, 0]], conflict_bands: WIDE_BAND.conflict_bands };

/** The runs the pedestrian tests compare between the backends (each a runCrosswalk trace). */
export const NAMED_RUNS = {
  narrowFast: () => runCrosswalk({ start: 20, legacy: "off", crosswalk: NARROW_BAND }),
  narrowFast14: () => runCrosswalk({ start: 14, legacy: "off", crosswalk: NARROW_BAND }),
  narrowSlow: () => runCrosswalk({ start: 58, carSpeed: 1, legacy: "off", crosswalk: NARROW_BAND }, 320, true),
  narrowSlowLegacy: () => runCrosswalk({ start: 58, carSpeed: 1, legacy: "pre-g27", crosswalk: NARROW_BAND }, 320, true),
  inPath: () => runCrosswalk({ start: 20, walkTick: 35, legacy: "off", crosswalk: IN_PATH_WHOLE, walkSpeed: 1.4 }),
  underCar: () => runCrosswalk({ start: 60, carWait: true, legacy: "off", crosswalk: UNDER_CAR }, 160),
  underCarGreen: () => runCrosswalk({ start: 60, carWait: true, carGreenTick: 100, legacy: "off", crosswalk: UNDER_CAR }, 300, true),
  underCarWhole: () => runCrosswalk({ start: 60, carWait: true, carGreenTick: 100, walkTick: 30, walkSpeed: 1.4, legacy: "off", crosswalk: UNDER_CAR_WHOLE }, 300, true),
  side50: () => runCrosswalk({ start: 50, runner: true, legacy: "off", crosswalk: SIDE_RUNNER }, 40),
  side52: () => runCrosswalk({ start: 52, runner: true, legacy: "off", crosswalk: SIDE_RUNNER }, 40),
  diagonal: () => runCrosswalk({ start: 35, carSpeed: 6, runner: true, legacy: "off", crosswalk: DIAGONAL }, 120),
  // review P: a 10 m/s car from s 10 stops at the x 60 line for a red until tick 150; a 1.4 m/s walker crosses from y -9 from tick 1
  wideBand: () => runCrosswalk({ start: 10, carEntrySpeed: 10, carWait: true, carGreenTick: 150, walkSpeed: 1.4, legacy: "off", crosswalk: WIDE_BAND }, 320, true),
  lineBand: () => runCrosswalk({ start: 10, carEntrySpeed: 10, carWait: true, carGreenTick: 150, walkSpeed: 1.4, legacy: "off", crosswalk: LINE_BAND }, 320, true),
};
