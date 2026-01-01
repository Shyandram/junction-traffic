// v0.7 T9: builds and measures the car-strikes-motorcycle world-v1 packages of the G9 key case, ISO 13232-2 configurations 1, 2 and 6.
// Every constant is a register row (docs/superpowers/research/2026-12-10-v07-rules-register.md): K-173 and K-174 (which configurations, their
// codes and speeds), K-175 and K-264 (the contact offsets, [assumption]), K-260 to K-263 (axes, scene skeleton, vehicle bodies), K-265 and K-266
// (what is checked, the rider ids). Nothing here changes core behaviour: the package is data, the world is the unchanged traffic CLI.
// This is a scenario cell with structural checks. It is not a reproduction of the ISO 13232 test (the core's car and motorcycle masses and sizes
// are not the standard's vehicles, K-263) and it is not validated against real crashes (no free literature band exists, K-179).
import { twoLaneScenario } from "../g32/scripted-actor.mjs";
import { crashPhysicsBlock } from "../crash-physics-specs.mjs";
import { runPackage } from "./key-case-pedestrian.mjs";

const RAD = Math.PI / 180;

/** K-174: ISO 13232-2:2005 table 1 (free preview, S-12). Contact point codes: OV 1 front centre, 2 front right corner; MC 1 front, 2 right side, 4 left side. */
export const ISO_CONFIGS = Object.freeze([
  { id: 1, code: "143-9,8/0", ov_point: 1, mc_point: 4, heading_deg: 90, ov_mps: 9.8, mc_mps: 0 },
  { id: 2, code: "114-6,7/13,4", ov_point: 1, mc_point: 1, heading_deg: 135, ov_mps: 6.7, mc_mps: 13.4 },
  { id: 6, code: "225-0/13,4", ov_point: 2, mc_point: 2, heading_deg: 180, ov_mps: 0, mc_mps: 13.4 },
].map(config => Object.freeze(config)));

export const MC_RIDER_IDS = Object.freeze(["moto-a", "moto-b", "moto-c", "moto-d", "moto-e", "moto-f"]); // K-266
export const OV_ID = "ov";

// K-263: the core's bodies. Footprint and wheelbase from research/crash-physics-specs.mjs, masses from native/core/world/world.cpp:1371.
export const BODIES = Object.freeze({
  ov: Object.freeze({ length_m: 4.63, width_m: 1.78, mass_kg: 1275 }),
  mc: Object.freeze({ length_m: 1.8, width_m: 0.7, wheelbase_m: 1.25, mass_kg: 230 }),
});
// K-264 (K-175 [assumption]).
export const CORNER_RADIUS_M = 0.3;
export const FRONT_SUSPENSION_OUTSET_M = 0.3;
// K-261.
export const MC_SCENE = Object.freeze({
  lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: 200, run_up_s: 3, run_in_m: 10, run_out_m: 60, ov_front_x_m: 100,
});
const STEP_S = MC_SCENE.step_ns / 1e9;

const unit = angle => [Math.cos(angle), Math.sin(angle)];

/**
 * Where the two vehicles are at the nominal contact time and at entry (K-260, K-264). The OV drives along +x on y = 0 with its front face at
 * x = ov_front_x_m at contact; the MC heading is the OV heading plus the relative heading (S-12 table 2, clockwise OV against MC).
 */
export function placeConfig(config) {
  const { length_m: ovLength, width_m: ovWidth } = BODIES.ov;
  const mc = BODIES.mc;
  const front = [MC_SCENE.ov_front_x_m, 0];
  // The contact point on the OV: front centre (code 1) or the 45 degree tangent point of the front right corner (code 2).
  let contact;
  if (config.ov_point === 1) contact = front;
  else if (config.ov_point === 2) {
    const centre = [front[0] - CORNER_RADIUS_M, -ovWidth / 2 + CORNER_RADIUS_M];
    contact = [centre[0] + CORNER_RADIUS_M * Math.SQRT1_2, centre[1] - CORNER_RADIUS_M * Math.SQRT1_2];
  } else throw new Error(`Unsupported OV contact point code ${config.ov_point}`);
  const heading = config.heading_deg * RAD;
  const forward = unit(heading), left = unit(heading + Math.PI / 2), right = unit(heading - Math.PI / 2);
  // The MC centre (the wheelbase midpoint) so that the MC contact point lies on the OV contact point.
  let offset; // contact point minus MC centre
  if (config.mc_point === 1) offset = [forward[0] * mc.length_m / 2, forward[1] * mc.length_m / 2];
  else if (config.mc_point === 4) offset = [left[0] * mc.width_m / 2, left[1] * mc.width_m / 2];
  else if (config.mc_point === 2 && config.ov_point === 2) {
    offset = [forward[0] * mc.wheelbase_m / 2 + right[0] * FRONT_SUSPENSION_OUTSET_M, forward[1] * mc.wheelbase_m / 2 + right[1] * FRONT_SUSPENSION_OUTSET_M];
  } else if (config.mc_point === 2) offset = [right[0] * mc.width_m / 2, right[1] * mc.width_m / 2];
  else throw new Error(`Unsupported MC contact point code ${config.mc_point}`);
  const mcCentre = [contact[0] - offset[0], contact[1] - offset[1]];
  const ovCentre = [front[0] - ovLength / 2, 0];
  const back = (centre, dir, speed) => [centre[0] - dir[0] * speed * MC_SCENE.run_up_s, centre[1] - dir[1] * speed * MC_SCENE.run_up_s];
  return {
    contact_m: contact,
    ov: { heading_rad: 0, center_m: ovCentre, front_m: front, start_m: back(ovCentre, [1, 0], config.ov_mps), speed_mps: config.ov_mps },
    mc: { heading_rad: heading, center_m: mcCentre, start_m: back(mcCentre, forward, config.mc_mps), speed_mps: config.mc_mps },
  };
}

/** A lane along `heading` that holds the vehicle entering at `start` and runs on past its contact centre (K-261). */
function lane(id, { start_m, center_m, heading_rad }, width) {
  const dir = unit(heading_rad);
  const from = [start_m[0] - dir[0] * MC_SCENE.run_in_m, start_m[1] - dir[1] * MC_SCENE.run_in_m, 0];
  const to = [center_m[0] + dir[0] * MC_SCENE.run_out_m, center_m[1] + dir[1] * MC_SCENE.run_out_m, 0];
  return { id, centerline_m: [from, to], width_m: width, successors: [], allowed_types: ["car", "motorcycle"] };
}

/** The scene: one lane per vehicle, both vehicles enter at tick 1 and reach the contact point after `run_up_s` (K-261, K-262). */
export function motorcycleScene(config, riderId = MC_RIDER_IDS[0]) {
  const place = placeConfig(config);
  const scene = twoLaneScenario({ length_m: 1, lane_width_m: MC_SCENE.lane_width_m, step_ns: MC_SCENE.step_ns, duration_ticks: MC_SCENE.duration_ticks });
  scene.map.lanes = [lane("ov-lane", place.ov, MC_SCENE.lane_width_m), lane("mc-lane", place.mc, MC_SCENE.lane_width_m)];
  const arrival = (id, type, laneId, row, length) => ({
    id, type, start_lane_id: laneId, end_lane_id: laneId, entry_front_s_m: MC_SCENE.run_in_m + length / 2,
    desired_mps: row.speed_mps > 0 ? row.speed_mps : 1, entry_speed_mps: row.speed_mps,
  });
  scene.actions = Array.from({ length: MC_SCENE.duration_ticks }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 && { arrivals: [arrival(OV_ID, "car", "ov-lane", place.ov, BODIES.ov.length_m), arrival(riderId, "motorcycle", "mc-lane", place.mc, BODIES.mc.length_m)] }),
    ...(index >= 1 && { accelerations: [{ agent_id: OV_ID, acceleration_mps2: 0 }, { agent_id: riderId, acceleration_mps2: 0 }] }),
  }));
  return scene;
}

const rows = frames => frames.filter(row => row.type === "frame");
const finite = values => values.every(Number.isFinite);

/** K-265: the quantities of one run, plus the structural checks. `problems` is empty when every check holds. */
export function measureConfig(frames, config, riderId) {
  const place = placeConfig(config);
  const events = rows(frames).flatMap(frame => frame.events);
  const contacts = events.filter(event => event.type === "contact");
  const pair = contacts.filter(event => event.agent_ids.includes(OV_ID) && event.agent_ids.includes(riderId));
  const outcomes = events.filter(event => event.type === "rider_outcome");
  const preImpact = 0.5 * BODIES.ov.mass_kg * config.ov_mps ** 2 + 0.5 * BODIES.mc.mass_kg * config.mc_mps ** 2;
  const dissipated = contacts.reduce((sum, event) => sum + event.dissipated_energy_j, 0);
  const first = pair[0];
  const deltaV = id => {
    const at = first?.agent_ids.indexOf(id);
    return at >= 0 ? first.damage?.[at]?.delta_v_mps : undefined;
  };
  const riderRows = rows(frames).filter(frame => frame.observation.riders?.length);
  const lastRider = riderRows.at(-1)?.observation.riders.find(row => row.source_vehicle_id === riderId);
  const restFrame = riderRows.find(frame => frame.observation.riders.some(row => row.source_vehicle_id === riderId && row.phase === "rest"));
  const bike = rows(frames).at(-1)?.observation.agents.find(agent => agent.id === riderId);
  const [outcome] = outcomes;
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const run = {
    rider_id: riderId,
    contact_tick: first ? first.tick : 0,
    nominal_contact_tick: 1 + Math.round(MC_SCENE.run_up_s / STEP_S),
    contact_kind: first?.kind,
    contact_position_m: first?.position_m,
    nominal_contact_m: place.contact_m,
    closing_speed_mps: first?.closing_speed_mps,
    contact_count: contacts.length,
    ov_delta_v_mps: deltaV(OV_ID),
    mc_delta_v_mps: deltaV(riderId),
    pre_impact_energy_j: preImpact,
    dissipated_energy_j: dissipated,
    rider_outcome_count: outcomes.length,
    rider_outcome: outcome?.rider_outcome ?? outcome?.outcome,
    rider_outcome_agent: outcome?.agent_id,
    rider_separated: Boolean(lastRider),
    rider_phase: lastRider?.phase,
    rider_physics_state: lastRider?.physics_state,
    rider_rest_position_m: lastRider?.position_m,
    rider_rest_distance_m: lastRider && first ? dist(lastRider.position_m, place.contact_m) : undefined,
    rider_rest_tick: restFrame?.observation.tick,
    bike_rest_position_m: bike?.position_m,
  };
  const problems = [];
  if (!first) problems.push("the car and the motorcycle never touched");
  if (outcomes.length !== 1) problems.push(`${outcomes.length} rider_outcome events, expected exactly 1`);
  else {
    if (!["stayed", "fell_with_bike", "thrown_over", "thrown_aside"].includes(run.rider_outcome)) problems.push(`rider outcome ${run.rider_outcome} is not in the four-value set`);
    if (run.rider_outcome_agent !== riderId) problems.push(`the outcome belongs to ${run.rider_outcome_agent}, not ${riderId}`);
  }
  if (!(dissipated <= preImpact * (1 + 1e-9))) problems.push(`dissipated energy ${dissipated} J exceeds the pre-impact kinetic energy ${preImpact} J`);
  if (first && !finite([run.ov_delta_v_mps, run.mc_delta_v_mps, dissipated, run.closing_speed_mps])) problems.push("a reported delta-v, energy or closing speed is not finite");
  if (lastRider) {
    if (lastRider.phase !== "rest" || lastRider.physics_state !== "settled") problems.push(`the rider is still ${lastRider.phase} at the end of the run`);
    if (!finite(lastRider.position_m)) problems.push("the rider rest position is not finite");
  } else if (run.rider_outcome && run.rider_outcome !== "stayed") problems.push(`the outcome is ${run.rider_outcome} but no rider row exists`);
  return { ...run, problems };
}

/** Builds, runs through the traffic world and measures one configuration with one rider id. */
export async function runConfig(config, riderId, options) {
  const { frames, stream_sha256 } = await runPackage(motorcycleScene(config, riderId), crashPhysicsBlock(), options);
  return { ...measureConfig(frames, config, riderId), stream_sha256 };
}
