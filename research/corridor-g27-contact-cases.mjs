// G27 phase 1b, Task 7C: the world set-ups behind research/corridor-g27-contact.test.mjs (Rulings 1b-Y, 1b-AB, 1b-AC, 1b-AD, 1b-AE). Each case returns a
// JSON-able trace so the test can require the JavaScript core and the C++ batch to agree. Test fixtures, not model values.
import { CorridorWorld } from "./corridor-world.mjs";
import { createDisabledVehicleDemoScene, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";

const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, successors, allowed_types: ["car"] });
const car = (id, lane_id, s_m, speed_mps) => ({ id, lane_id, s_m, speed_mps, start_lane_id: "road", type: "car", tick: 1, desired_mps: 10, wait_reason: null });
const KEEP = /_overrun$|^vehicle_contact$|^road_incident_|^safety_brake$|^gap_intrusion$/;

/** road (0 to 100) then out (100 to 200), and a parallel lane `side` with a bystander lane of its own. */
export function roadScene(legacy = "off", { closed = false, side = false } = {}) {
  const lanes = [lane("road", [[0, 0, 0], [100, 0, 0]], ["out"]), lane("out", [[100, 0, 0], [200, 0, 0]])];
  if (side) lanes.push(lane("side", [[0, 3.5, 0], [200, 3.5, 0]]));
  return { manifest: { schema_version: "0.1", scenario_id: "g27-contact", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000,
    duration_ticks: 300, closed_loop: { model: "lane-following-v1", external_flow: true, behaviour_legacy: legacy } },
  map: { topology_version: "connected-3d-v1", lanes, movements: [], stop_lines: [], signal_groups: [] },
  closures: closed ? [{ lane_id: "out", tick: 1, until_tick: 100 }] : [], arrivals: [] };
}

export const restoreRows = rows => ({ tick: 1, start_lane_id: "road", end_lane_id: "out", pending: [], active: rows });
// a follower restored at 10 m/s, 0.57 m behind a leader that drives at 4 m/s: the overrun is predicted at tick 2 and the bodies touch at tick 3 (1b-AB)
export const movingLeader = [car("leader", "road", 70, 4), car("follower", "road", 64.8, 10)];

const summarize = frame => ({ tick: frame.observation.tick,
  agents: frame.observation.agents.map(agent => ({ id: agent.id, lane: agent.lane_id, s: agent.s_m, v: Math.hypot(...agent.velocity_mps), wait: agent.wait_reason })),
  events: frame.events.filter(event => KEEP.test(event.type) || event.type === "road_incident_exposure"),
  incidents: frame.observation.road_incidents ?? [], closed: frame.observation.closed_lane_ids });

export function runRestored(legacy, rows, ticks, { scene = roadScene(legacy), inputs = {} } = {}) {
  const world = new CorridorWorld();
  world.restoreFlow(scene, restoreRows(rows));
  const frames = Array.from({ length: ticks }, (_, index) => summarize(world.step(inputs[index + 2] ?? {})));
  return { frames, contacts: world.contactIncidents() };
}

export const CONTACT_CASES = Object.freeze({
  timing: legacy => runRestored(legacy, movingLeader, 8),
  stationary: legacy => runRestored(legacy, [car("leader", "road", 100 - 2.315, 0), car("follower", "road", 86, 10)], 14, { scene: roadScene(legacy, { closed: true }) }),
  // two independent pairs touch on the same tick, given in either input order; pair A's leader reaches over the end of `road` into `out` (two lane
  // ranges), the parallel lane `side` stays open
  orderForward: legacy => runPairs(legacy, false),
  orderReversed: legacy => runPairs(legacy, true),
});

function runPairs(legacy, reversed) {
  // pair A on `road` (its leader stands at the lane end), pair B on `out` (its leader stands at s = 60): independent, same tick
  const rows = [car("a-leader", "road", 97.685, 0), car("a-follower", "road", 86, 10),
    { ...car("b-leader", "out", 60, 0), start_lane_id: "out" }, { ...car("b-follower", "out", 48.3, 10), start_lane_id: "out" }];
  const world = new CorridorWorld();
  world.restoreFlow(roadScene(legacy, { side: true }), { tick: 1, start_lane_id: "road", end_lane_id: "out", pending: [], active: reversed ? rows.toReversed() : rows });
  const frames = Array.from({ length: 14 }, () => summarize(world.step()));
  return { frames, contacts: world.contactIncidents() };
}

// the boundary scene of the towing demo: an oracle admission puts a follower at 8 m/s 5.4 m behind a stopped leader (R35 mechanism: I4 oracleEntry)
export function towScene(legacy = "off") {
  const scene = createDisabledVehicleDemoScene();
  scene.manifest.closed_loop.behaviour_legacy = legacy;
  Object.assign(scene.manifest.closed_loop, { admission: "field-replay-oracle-v1", diagnostic_only: true });
  return scene;
}
export const towArrivals = () => [demoArrival("lead", "ground", 80), demoArrival("fol", "ground", 70)].map((row, index) => ({ ...row, entry_speed_mps: index ? 8 : 0, desired_mps: 10 }));

const FLOW = /^vehicle_|^road_incident_|_overrun$|^lane_closed$|^lane_reopened$|^despawn$/;
const flowFrame = frame => ({ tick: frame.observation.tick,
  agents: frame.observation.agents.map(agent => ({ id: agent.id, lane: agent.lane_id, position: agent.position_m, state: agent.physics_state ?? null, wait: agent.wait_reason,
    tow: agent.tow_vehicle_id ?? null })),
  events: frame.events.filter(event => FLOW.test(event.type)).map(({ type, agent_id, incident_id, vehicle_ids, follower_id }) => ({ type, agent_id, incident_id, vehicle_ids, follower_id })),
  incidents: (frame.observation.road_incidents ?? []).map(row => row.id), removed: (frame.boundary?.removed ?? []).map(row => row.id) });

/**
 * Ruling 1b-AE: the contact incident of an oracle-admitted follower against a held leader, then (dispatched) the rescue controller of the towing demo:
 * both vehicles taken over by physics, a tow truck attached to the follower, both moved off the road, and the vehicles and the road incident cleared.
 * The vehicle ids and the incident id are different id spaces; the adapter record keeps the mapping. Undispatched: nobody comes, the incident stays.
 */
export function dispatchFlow(dispatched, legacy = "off") {
  const world = new CorridorWorld();
  world.reset(towScene(legacy));
  const caps = [{ agent_id: "lead", max_speed_mps: 0 }];
  const frames = [];
  const take = frame => { frames.push(flowFrame(frame)); return frame; };
  let frame = take(world.step({ target_tick: 1, speed_caps: [], arrivals: towArrivals() }));
  for (let tick = 2; tick <= 12; tick++) {
    frame = take(world.step({ target_tick: tick, speed_caps: caps, ...(tick === 6 && { arrivals: [{ ...demoArrival("tow", "next", 60), entry_speed_mps: 0,
      response_role: "tow_truck", response_to: "fol" }] }) }));
  }
  const contacts = world.contactIncidents();
  const record = { contacts };
  if (!dispatched) {
    for (let tick = 13; tick <= 40; tick++) frame = take(world.step({ target_tick: tick, speed_caps: caps }));
    return { frames, ...record, finalContacts: world.contactIncidents() };
  }
  const position = id => frame.observation.agents.find(agent => agent.id === id).position_m;
  const damage = { disabled: true, severity: "severe", front: 0.7 };
  frame = take(world.step({ target_tick: 13, physics: { disabled: ["fol", "lead"].map(id => ({ agent_id: id, position_m: position(id), yaw_rad: 0, damage })) } }));
  const tow = position("tow");
  const towPose = { agent_id: "tow", position_m: tow, yaw_rad: 0, velocity_mps: [0, 0, 0], damage: { disabled: false } };
  frame = take(world.step({ target_tick: 14, physics: { moving: [{ agent_id: "fol", position_m: position("fol"), yaw_rad: 0, velocity_mps: [0, 0, 0], tow_vehicle_id: "tow" }, towPose] } }));
  const off = point => [point[0], point[1] + 10, point[2]];
  frame = take(world.step({ target_tick: 15, physics: { moving: [{ agent_id: "fol", position_m: off(position("fol")), yaw_rad: 0, velocity_mps: [0, 3, 0], tow_vehicle_id: "tow" },
    { ...towPose, position_m: off(tow) }] } }));
  const midContacts = world.contactIncidents();
  frame = take(world.step({ target_tick: 16, physics: { cleared: ["tow", "fol", "lead"], cleared_road_incidents: [contacts[0].incident_id] } }));
  return { frames, ...record, midContacts, finalContacts: world.contactIncidents() };
}

/**
 * Rulings 1b-AH and C-AH1: a contact at a junction box. `in` (0 to 60), the movement box `through` (60 to 72), `out` (72 to 140). The leader is capped to rest once its
 * centre reaches `capAt` (it brakes at 4 m/s2), and an oracle admission puts a 10 m/s follower at `front` on tick 60, too close to stop behind it. Test fixture, not a model value.
 */
export function boxContact(legacy, capAt, front, ticks = 90) {
  const boxLane = (id, from, to, successors) => ({ id, centerline_m: [[from, 0, 0], [to, 0, 0]], allowed_types: ["car"], successors });
  const world = new CorridorWorld();
  world.reset({ manifest: { schema_version: "0.1", scenario_id: "box", site_id: "synthetic", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 400,
    closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", external_flow: true, boundary_exchange: "synchronous-v1", behaviour_legacy: legacy,
      admission: "field-replay-oracle-v1", diagnostic_only: true } },
  map: { topology_version: "connected-3d-v1", lanes: [boxLane("in", 0, 60, ["out"]), boxLane("out", 72, 140, [])],
    movements: [{ id: "through", incoming_lane_id: "in", outgoing_lane_id: "out", path_m: [[60, 0, 0], [72, 0, 0]] }], stop_lines: [], signal_groups: [] },
  arrivals: [] });
  const arrival = (id, entry, speed) => ({ id, type: "car", start_lane_id: "in", end_lane_id: "out", desired_mps: 10, entry_speed_mps: speed, entry_front_s_m: entry });
  const frames = [];
  let capped = false;
  for (let tick = 1; tick <= ticks; tick++) {
    const frame = world.step({ target_tick: tick, ...(tick === 1 && { arrivals: [arrival("leader", 40, 5)] }), ...(tick === 60 && { arrivals: [arrival("follower", front, 10)] }),
      ...(capped && { speed_caps: [{ agent_id: "leader", max_speed_mps: 0 }] }) });
    capped ||= frame.observation.agents.find(agent => agent.id === "leader").position_m[0] >= capAt;
    frames.push(summarize(frame));
  }
  return { frames, contacts: world.contactIncidents() };
}
