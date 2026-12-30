import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { crashPhysicsBlock } from "./crash-physics-specs.mjs";
import { twoLaneScenario } from "./g32/scripted-actor.mjs";

// TRP-03-25-91, figures 8, 12, 16, C-2 and C-5, and sections 4.1 and 4.2.
const inch = 0.0254;
const foot = 12 * inch;
const pound = 0.45359237;
const mph = 0.44704;
const vehicle = {
  mass_kg: 1750 * pound, length_m: 152 * inch, width_m: 60 * inch, height_m: 52 * inch,
  wheelbase_m: 92 * inch, front_load_fraction: 1230 / 1750, curb_cg_height_m: 20.5 * inch, track_m: 53.5 * inch,
  tyre_diameter_m: 23 * inch, bumper_lower_m: 17.5 * inch, bumper_upper_m: 20 * inch, body_setback_m: 3 * inch,
  front_overhang_m: 30 * inch, rear_overhang_m: 30 * inch,
};
// Hood, windshield and roof line read from the USBLM-2 side photograph (Figure 7), scaled by the 92 inch wheelbase
// and the 52 inch roof. These are photograph estimates, good to a few inches, not surveyed dimensions.
// Each pair is [height above ground, distance behind the bumper face]; (25, 3) is Figure 8 dimensions j + m and n.
const photoProfile = [[25, 3], [32, 8], [38.7, 48], [52, 73]];

// Height bands above the bumper. The front hull is linear between successive band tops.
function frontProfileBands(corner, segments) {
  const points = segments ? [[20, 0], ...photoProfile] : [[20, 0], [vehicle.height_m / inch, vehicle.body_setback_m / inch]];
  return points.slice(1).flatMap(([height, setback], edge) => {
    const [low, from] = points[edge], count = segments || 1;
    return Array.from({ length: count }, (_, i) => ({ ...corner,
      upper_height_m: (low + (height - low) * (i + 1) / count) * inch,
      nose_setback_m: (from + (setback - from) * (i + 1) / count) * inch }));
  });
}
const mast = { mass_kg: 902 * pound, base_width_m: 10 * inch, tip_diameter_m: 3 * inch, stub_height_m: 4 * inch, height_m: 50 * foot };
const tests = {
  "USBLM-1": { impact_mph: 15, slide_start_s: 0.075, first_separation_s: 0.169, speed_loss_mps: 6.095 * foot,
    mast_ground_contact_s: 2.734, ground_contact_reference: "tip" },
  "USBLM-2": { impact_mph: 57.5, slide_start_s: 0.018, first_separation_s: 0.183, speed_loss_mps: 13.458 * foot,
    mast_ground_contact_s: 1.110, ground_contact_reference: "first",
    airborne_pose: { time_s: 0.868, approximate_height_m: 16 * foot, angle_from_horizontal_deg: 0 } },
};
const measuredFrontAirborne = { nose_lift_started_s: 0.174, rear_wheels_only_until_s: 1.000 };
// Adopt the existing synthetic pole test parameters as a development baseline without fitting the two trials.
const support = { release_work_j: 3200, compression_stiffness_n_per_m: 16000, fall: true, ground_z_m: 0,
  tip_diameter_m: mast.tip_diameter_m };
const defaultStepMs = 5;
const duration = 660;  // ticks at the default step; a shorter step allows proportionally more
const frontAtEntry = 60;
const poleId = "luminaire";
const vehicleId = "colt";

// Report §2.2: two 75 lb ballasts, 15 ft from the shaft face and 20 in above its top.
function measuredTipWeights() {
  const mountDiameter = mast.tip_diameter_m + (mast.base_width_m - mast.tip_diameter_m) * (10 * inch / mast.height_m);
  const reach = 15 * foot + mountDiameter / 2;
  return [-reach, reach].map(y => ({ mass_kg: 75 * pound, position_m: [0, y, mast.height_m + 20 * inch] }));
}

// Figure 4 gives the plate arrangement. The in-plane outline and slot dimensions are a development approximation.
function estimatedUpperPlate([length, width]) {
  const thickness = inch, corner = 0.04, slotWidth = 0.038, slotDepth = 0.04;
  if (Math.min(length, width) / 2 <= corner + slotWidth / 2) {
    throw new Error("The trial upper plate needs room between its corner chamfers and bolt slots");
  }
  const area = length * width - 2 * corner ** 2 - 2 * slotWidth * slotDepth;
  return { size_m: [length, width, thickness], mass_kg: 7850 * thickness * area,
    corner_cut_m: corner, bolt_slots_m: [slotWidth, slotDepth] };
}

function slipbaseClamps(plate, [sliding_friction, release_travel_m, lift_clearance_m], plateFriction) {
  const [length, width] = plate.size_m;
  const depth = plate.bolt_slots_m[1];
  const x = (length - depth) / 2, y = (width - depth) / 2;
  // Section 2.2 reports 4,300 pounds-force of tension per bolt. The seat is centered within the modeled slot depth.
  const preload_n = 4300 * pound * 9.80665;
  // The plate contact is the same steel interface the bolts clamp, so "bolt" gives it the bolt friction coefficient.
  return { sliding_friction, release_travel_m, lift_clearance_m,
    ...(plateFriction !== undefined && { plate_friction: plateFriction === "bolt" ? sliding_friction : plateFriction }),
    bolts: [[x, 0], [0, y], [-x, 0], [0, -y]].map(position_xy_m => ({ position_xy_m, preload_n })) };
}

function makeScene(id, trial, { wreckBrake, spatialFall, tipWeights, slipbaseSize, upperPlate, boltSlip, plateFriction, sprungColt, releasedContact, poleBend, groundCompliance, frontProfile, reportOverhang, reportRearOverhang, ticks, stepMs }) {
  const speed = trial.impact_mph * mph;
  const scene = twoLaneScenario({ length_m: 180, lane_width_m: 3.5, step_ns: Math.round(stepMs * 1e6), duration_ticks: ticks });
  const plate = upperPlate ? estimatedUpperPlate(slipbaseSize) : null;
  const crash = crashPhysicsBlock({ breakawayPoles: { [poleId]: {
    ...support, ...(spatialFall && { fall_spatial_contacts: true }),
    ...(tipWeights && { attachments: measuredTipWeights() }),
    ...(slipbaseSize && { slipbase_size_m: slipbaseSize }),
    ...(plate && { slipbase_upper_plate: plate }),
    ...(boltSlip && { slipbase_clamps: slipbaseClamps(plate, boltSlip, plateFriction) }),
    ...(sprungColt && { anchored_spatial_contacts: true, fall_spatial_contacts: true }),
    ...(releasedContact && { released_contact: releasedContact }),
    ...(poleBend && { fall_bend: poleBend }),
    ...(groundCompliance && { fall_ground_compliance: groundCompliance }),
  } } });
  crash.vehicle_mass_kg = { [vehicleId]: vehicle.mass_kg };
  const cgBehindSteer = vehicle.wheelbase_m * (1 - vehicle.front_load_fraction);
  Object.assign(crash.vehicle_specs.car, {
    a: cgBehindSteer, b: vehicle.wheelbase_m - cgBehindSteer, wheelbase: vehicle.wheelbase_m,
    front: vehicle.front_load_fraction, track: vehicle.track_m, cg_height: vehicle.curb_cg_height_m,
  });
  if (sprungColt) {
    const spec = crash.vehicle_specs.car;
    const squaredArms = spec.a ** 2 + spec.b ** 2;
    const stiffness = spec.pitch_stiffness / squaredArms, damping = spec.pitch_damping / squaredArms;
    const corner = { corner_width_m: 0.15, corner_setback_m: 0.06 };
    // The bumper dimensions come from Figure 8. The underbody clearance and spring properties are trial values.
    // The box is centred on the CG, which leaves the front face this far ahead of the reported overhang.
    const frontInset = vehicle.length_m / 2 - (cgBehindSteer + vehicle.front_overhang_m);
    // The tail is that far short of its reported overhang, so the rear end of the shell moves out past the box.
    const rearReach = vehicle.wheelbase_m - cgBehindSteer + vehicle.rear_overhang_m - vehicle.length_m / 2;
    crash.front_planform = { [vehicleId]: { ...corner, ...(reportOverhang && { front_inset_m: frontInset }),
      ...(reportRearOverhang && { rear_outset_m: rearReach }), height_bands: [
      { ...corner, upper_height_m: vehicle.bumper_lower_m, nose_setback_m: vehicle.body_setback_m },
      { ...corner, upper_height_m: vehicle.bumper_upper_m },
      ...frontProfileBands(corner, frontProfile),
    ] } };
    crash.guardrail_vehicle_geometry = { [vehicleId]: {
      wheel_diameter_m: vehicle.tyre_diameter_m, wheel_width_m: 0.165,
      chassis_width_m: vehicle.width_m, chassis_clearance_m: 0.19,
      chassis_follow_suspension: true, chassis_front_planform: true,
      chassis_axle_suspension: { front_stiffness_n_per_m: stiffness, rear_stiffness_n_per_m: stiffness,
        front_damping_ns_per_m: damping, rear_damping_ns_per_m: damping },
      wheel_assembly: { mass_kg: 22, separation_work_j: 8000, unsprung_vertical: true, record_road_support: true },
    } };
  }
  // The trial vehicle rolls freely through the impact; leave the wreck-braking rule to the caller's choice.
  if (wreckBrake !== undefined) crash.wreck_brake_fraction = wreckBrake;
  scene.manifest.scenario_id = `mwrsf-${id.toLowerCase()}`;
  scene.manifest.closed_loop.crash_physics = crash;
  const pole = {
    id: poleId, kind: "pole", physics_state: "settled", mass_kg: mast.mass_kg,
    position_m: [frontAtEntry + 0.20 * speed + mast.base_width_m / 2, 0, mast.stub_height_m],
    yaw_rad: 0, length_m: mast.base_width_m, width_m: mast.base_width_m, height_m: mast.height_m,
  };
  scene.actions = Array.from({ length: ticks }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 ? { arrivals: [{
      id: vehicleId, type: "car", start_lane_id: "main", end_lane_id: "main", entry_front_s_m: frontAtEntry,
      desired_mps: speed, entry_speed_mps: speed, length_m: vehicle.length_m, width_m: vehicle.width_m, height_m: vehicle.height_m,
    }] } : { accelerations: [{ agent_id: vehicleId, acceleration_mps2: 0 }] }),
    ...(index === 1 && { physics: { objects: [pole] } }),
  }));
  return scene;
}

function mastPoseAt(frames, onsetNs, timeS) {
  const targetNs = onsetNs + timeS * 1e9;
  const before = frames.findLast(frame => frame.observation.time_ns <= targetNs)?.observation;
  const after = frames.find(frame => frame.observation.time_ns >= targetNs)?.observation;
  const mastAt = observation => observation?.physics_objects?.find(object => object.id === poleId);
  const old = mastAt(before), next = mastAt(after);
  const start = [old?.position_m, old?.pole_fall?.tip_position_m];
  const finish = [next?.position_m, next?.pole_fall?.tip_position_m];
  const isPoint = point => Array.isArray(point) && point.length === 3 && point.every(Number.isFinite);
  if (![...start, ...finish].every(isPoint)) return null;
  const blend = before.time_ns === after.time_ns ? 0 : (targetNs - before.time_ns) / (after.time_ns - before.time_ns);
  const between = (a, b, fraction) => a.map((coordinate, axis) => coordinate + fraction * (b[axis] - coordinate));
  const angle = (a, b) => {
    const [dx, dy, dz] = b.map((coordinate, axis) => coordinate - a[axis]);
    return Math.atan2(Math.abs(dz), Math.hypot(dx, dy)) * 180 / Math.PI;
  };
  const [base, tip] = start.map((point, end) => between(point, finish[end], blend));
  const oldBend = old.pole_fall?.bend, newBend = next.pole_fall?.bend;
  const station = newBend?.station_fraction;
  const hinge = oldBend && isPoint(oldBend.position_m) && isPoint(newBend?.position_m) && station > 0 && station < 1
    ? between(oldBend.position_m, newBend.position_m, blend) : null;
  let midpointHeight = (base[2] + tip[2]) / 2;
  if (hinge) {
    midpointHeight = station >= 0.5 ? between(base, hinge, 0.5 / station)[2] : between(hinge, tip, (0.5 - station) / (1 - station))[2];
  }
  return {
    time_s: timeS,
    bracket_s: [before.time_ns, after.time_ns].map(time => (time - onsetNs) / 1e9),
    base_height_m: base[2] - support.ground_z_m,
    tip_height_m: tip[2] - support.ground_z_m,
    midpoint_height_m: midpointHeight - support.ground_z_m,
    angle_from_horizontal_deg: angle(base, tip),
    ...(hinge && { bend_height_m: hinge[2] - support.ground_z_m, segment_angles_from_horizontal_deg: [angle(base, hinge), angle(hinge, tip)] }),
  };
}

function wheelSupportAtCrash(frames, onsetNs, reference) {
  const samples = frames.map(({ observation }) => ({ time: observation.time_ns,
    vehicle: observation.agents.find(agent => agent.id === vehicleId) }))
    .filter(({ vehicle }) => vehicle?.suspension_geometry?.wheels?.some(wheel => wheel?.road_support));
  if (!samples.length) return null;
  const toSeconds = time => Number.isFinite(time) ? (time - onsetNs) / 1e9 : null;
  const wheels = ["front_left", "front_right", "rear_left", "rear_right"].map((name, i) => {
    const wheel = samples.at(-1).vehicle.suspension_geometry.wheels[i];
    const support = wheel?.road_support;
    const loads = samples.map(({ vehicle }) => vehicle.suspension_geometry.wheels[i]?.road_support?.normal_force_n).filter(Number.isFinite);
    return { wheel: name,
      first_liftoff_s: toSeconds(support?.first_liftoff_time_ns), first_touchdown_s: toSeconds(support?.first_touchdown_time_ns),
      liftoffs: support?.liftoffs ?? 0, touchdowns: support?.touchdowns ?? 0,
      max_road_clearance_m: Math.max(0, ...samples.map(({ vehicle }) => vehicle.suspension_geometry.wheels[i]?.offset_m[2] ?? 0)),
      ...(loads.length && { minimum_sampled_normal_force_n: Math.min(...loads) }),
    };
  });
  const frontGaps = samples.map(({ vehicle }) => vehicle.suspension_geometry.wheels.slice(0, 2).map(wheel => wheel?.road_support));
  const firstAirborne = frontGaps.findIndex(pair => pair.every(state => state?.airborne));
  const firstTouchdown = firstAirborne < 0 ? null : frontGaps.slice(firstAirborne + 1).find(pair => pair.some(state => state && !state.airborne));
  const frontLiftoff = firstAirborne < 0 ? null : toSeconds(Math.max(...frontGaps[firstAirborne].map(state => state.last_transition_time_ns)));
  const frontTouchdown = firstTouchdown ? toSeconds(Math.min(...firstTouchdown
    .filter(state => state && !state.airborne).map(state => state.last_transition_time_ns))) : null;
  const frontAxleAtReference = Object.values(reference ?? {}).flatMap(time => {
    const sample = samples.find(row => row.time >= onsetNs + time * 1e9);
    if (!sample) return [];
    const front = sample.vehicle.suspension_geometry.wheels.slice(0, 2).map(wheel => wheel?.road_support);
    return [{ reference_time_s: time, sample_time_s: toSeconds(sample.time),
      wheels_airborne: front.map(wheel => wheel?.airborne ?? null),
      wheel_normal_forces_n: front.map(wheel => wheel?.normal_force_n ?? null) }];
  });
  return { wheels, front_axle_liftoff_s: frontLiftoff, front_axle_touchdown_s: frontTouchdown,
    ...(frontAxleAtReference.length && { front_axle_at_reference_times: frontAxleAtReference }),
    maximum_nose_up_deg: Math.max(...samples.map(({ vehicle }) => -vehicle.pitch_rad * 180 / Math.PI)) };
}

function compare(id, trial, frames, spatialFall, subsequentImpacts) {
  const events = frames.flatMap(frame => frame.events);
  const hit = events.find(event => event.type === "contact" && event.source === "breakaway_pole" &&
    event.agent_ids.includes(poleId) && event.agent_ids.includes(vehicleId));
  if (!hit || !(hit.breakaway_compression_s > 0)) throw new Error(`${id} did not produce a finite-duration pole release`);
  const onsetNs = hit.contact_time_ns - hit.breakaway_compression_s * 1e9;
  const before = frames.findLast(frame => frame.observation.time_ns <= onsetNs);
  const targetNs = onsetNs + trial.first_separation_s * 1e9;
  const after = frames.find(frame => frame.observation.time_ns >= targetNs);
  const incoming = before?.observation.agents.find(agent => agent.id === vehicleId)?.velocity_mps[0];
  const outgoing = after?.observation.agents.find(agent => agent.id === vehicleId)?.velocity_mps[0];
  if (!Number.isFinite(incoming) || !Number.isFinite(outgoing)) throw new Error(`${id} is missing an impact speed sample`);
  const poles = frames.flatMap(frame => frame.observation.physics_objects ?? []).filter(object => object.id === poleId);
  const groundTime = end => {
    const elapsed = poles.find(object => Number.isFinite(object.pole_fall?.[end]))?.pole_fall[end];
    return elapsed === undefined ? null : hit.breakaway_compression_s + elapsed;
  };
  const base = groundTime("base_ground_contact_s");
  const tip = groundTime("tip_ground_contact_s");
  const shaft = groundTime("shaft_ground_contact_s");
  const attachment = groundTime("attachment_ground_contact_s");
  const plate = poles.at(-1)?.pole_slipbase;
  const upperPlate = poles.at(-1)?.pole_slipbase_upper_plate;
  const clamps = poles.at(-1)?.pole_slipbase_clamps;
  const referenceFrontAxle = id === "USBLM-2" ? measuredFrontAirborne : null;
  const wheelSupport = wheelSupportAtCrash(frames, onsetNs, referenceFrontAxle);
  const plateState = poles.at(-1)?.pole_fall;
  const bends = poles.flatMap(pole => pole.pole_fall?.bend ? [pole.pole_fall.bend] : []);
  const touches = [base, tip, shaft, attachment].filter(value => value !== null);
  const first = touches.length ? Math.min(...touches) : null;
  const matchingGround = trial.ground_contact_reference === "tip" ? tip : first;
  const pose = trial.airborne_pose ? mastPoseAt(frames, onsetNs, trial.airborne_pose.time_s) : null;
  const vehicleContacts = spatialFall ? events.filter(event => event.type === "contact" && event.source === "fallen_pole" &&
    event.agent_ids.includes(poleId) && event.agent_ids.includes(vehicleId)).map(event => {
      const [x, y, z] = event.normal_xyz;
      const sign = event.agent_ids[0] === poleId ? -1 : 1;
      return { time_s: (event.contact_time_ns - onsetNs) / 1e9, position_m: event.position_m,
        normal_on_pole_xyz: [x * sign, y * sign, z * sign], normal_impulse_ns: event.normal_impulse_ns,
        ...(event.contact_pulse && { contact_pulse: event.contact_pulse }) };
    }) : null;
  const releasedContact = frames.flatMap(({ observation }) => {
    const contact = observation.physics_objects?.find(object => object.id === poleId)?.pole_released_contact;
    return contact && !contact.subsequent_impact
      ? [{ time_s: (observation.time_ns - onsetNs) / 1e9, ...contact }] : [];
  });
  const pulses = vehicleContacts?.filter(contact => contact.contact_pulse) ?? [];
  const releasedPulse = pulses.find(contact => !contact.contact_pulse.subsequent_pole_impact);
  const lastReleasedLoadNs = releasedPulse?.contact_pulse.last_load_time_ns ?? releasedContact.at(-1)?.last_load_time_ns;
  const lastLoadedFrame = Number.isFinite(lastReleasedLoadNs)
    ? frames.find(({ observation }) => observation.time_ns >= lastReleasedLoadNs) : null;
  const lastLoadedSpeed = lastLoadedFrame?.observation.agents.find(agent => agent.id === vehicleId)?.velocity_mps[0];
  const finalVehicle = frames.at(-1)?.observation.agents.find(agent => agent.id === vehicleId);
  const simulated = {
    impact_speed_mps: hit.closing_speed_mps, release_s: hit.breakaway_compression_s,
    speed_loss_at_measured_separation_mps: incoming - outgoing, speed_sample_time_s: (after.observation.time_ns - onsetNs) / 1e9,
    first_ground_contact_s: first, base_ground_contact_s: base, tip_ground_contact_s: tip,
    ...(shaft !== null && { shaft_ground_contact_s: shaft }),
    ...(attachment !== null && { attachment_ground_contact_s: attachment }),
    ...(poles.at(-1)?.pole_fall?.ground_compression && { ground_compression: poles.at(-1).pole_fall.ground_compression }),
    ...(plate && { slipbase_support: {
      top_center_m: plate.top_center_m, size_m: plate.size_m,
      first_load_s: groundTime("first_slipbase_contact_s"),
      last_load_s: Number.isFinite(plateState?.last_slipbase_contact_s)
        ? hit.breakaway_compression_s + plateState.last_slipbase_contact_s : null,
      normal_impulse_ns: plateState?.slipbase_normal_impulse_ns ?? 0,
    } }),
    ...(upperPlate && { slipbase_upper_plate: {
      size_m: upperPlate.size_m, mass_kg: upperPlate.mass_kg,
      corner_cut_m: upperPlate.corner_cut_m, bolt_slots_m: upperPlate.bolt_slots_m,
    } }),
    ...(clamps && { slipbase_clamps: {
      ...clamps,
      bolts: clamps.bolts.map(({ exit_time_ns, ...bolt }) => ({ ...bolt,
        exit_from_onset_s: Number.isFinite(exit_time_ns) ? (exit_time_ns - onsetNs) / 1e9 : null,
      })),
    } }),
    ...(wheelSupport && { wheel_road_support: wheelSupport }),
    ...(finalVehicle?.height_localized_crush_m && { height_localized_crush_m: finalVehicle.height_localized_crush_m }),
    ...(bends.length && { bend: { maximum_angle_deg: Math.max(...bends.map(bend => bend.angle_rad)) * 180 / Math.PI,
      permanent_angle_deg: bends.at(-1).permanent_angle_rad * 180 / Math.PI, plastic_work_j: bends.at(-1).plastic_work_j } }),
    ...(releasedContact.length && { released_contact: {
      peak_compression_m: Math.max(...releasedContact.map(sample => sample.peak_compression_m)),
      peak_sampled_force_n: Math.max(...releasedContact.map(sample => Math.hypot(...sample.normal_force_on_pole_n))),
      last_load_s: Number.isFinite(lastReleasedLoadNs) ? (lastReleasedLoadNs - onsetNs) / 1e9 : null,
      geometric_separation_s: releasedPulse?.time_s ?? null,
      speed_loss_at_last_load_sample_mps: Number.isFinite(lastLoadedSpeed) ? incoming - lastLoadedSpeed : null,
      ...(releasedContact.at(-1).crush && { crush: releasedContact.at(-1).crush }),
      last_sample: releasedContact.at(-1),
      active_at_end: Boolean(poles.at(-1)?.pole_released_contact) &&
        !poles.at(-1).pole_released_contact.subsequent_impact,
    } }),
    ...(subsequentImpacts && { subsequent_contact_pulses: pulses.filter(contact => contact.contact_pulse.subsequent_pole_impact) }),
    ...(trial.airborne_pose && { mast_pose_at_measured_airborne_time: pose }),
    ...(vehicleContacts && { pole_vehicle_contacts: vehicleContacts }),
  };
  return {
    case: id, role: "unfitted development comparison", measured: wheelSupport && referenceFrontAxle
      ? { ...trial, front_axle_airborne: referenceFrontAxle } : trial, simulated,
    simulated_minus_measured: {
      slide_start_s: simulated.release_s - trial.slide_start_s,
      speed_loss_mps: simulated.speed_loss_at_measured_separation_mps - trial.speed_loss_mps,
      mast_ground_contact_s: matchingGround === null ? null : matchingGround - trial.mast_ground_contact_s,
      ...(trial.airborne_pose && {
        midpoint_height_m: pose ? pose.midpoint_height_m - trial.airborne_pose.approximate_height_m : null,
        angle_from_horizontal_deg: pose ? pose.angle_from_horizontal_deg - trial.airborne_pose.angle_from_horizontal_deg : null,
      }),
    },
  };
}

const id = process.argv[2];
const { values: args } = parseArgs({ args: process.argv.slice(3), options: {
  package: { type: "string" }, frames: { type: "string" }, "spatial-fall": { type: "boolean" },
  "tip-weights": { type: "boolean" }, "slipbase-size-m": { type: "string" }, "upper-plate": { type: "boolean" },
  "bolt-slip": { type: "string" }, "plate-friction": { type: "string" }, "wreck-brake": { type: "string" }, "sprung-colt": { type: "boolean" }, "released-contact": { type: "string" },
  "released-crush": { type: "string" }, "height-banded-crush": { type: "boolean" }, "subsequent-impacts": { type: "boolean" },
  "pole-bend": { type: "string" }, "front-profile": { type: "string" }, "report-overhang": { type: "boolean" }, "report-rear-overhang": { type: "boolean" }, "ground-compliance": { type: "string" }, ticks: { type: "string" }, "step-ms": { type: "string" },
} });
const cli = process.env.JUNCTION_CORE_CLI;
const stepMs = Number(args["step-ms"] ?? defaultStepMs);
const maxTicks = Math.round(duration * defaultStepMs / stepMs);
const options = { stepMs, spatialFall: args["spatial-fall"], tipWeights: args["tip-weights"], upperPlate: args["upper-plate"],
  sprungColt: args["sprung-colt"],
  slipbaseSize: args["slipbase-size-m"]?.split(",").map(Number), boltSlip: args["bolt-slip"]?.split(",").map(value => value.trim() ? Number(value) : NaN),
  ticks: Number(args.ticks ?? maxTicks) };
if (!Object.hasOwn(tests, id) || (args.frames && (args.package || options.spatialFall || options.tipWeights || options.slipbaseSize ||
    options.upperPlate || options.boltSlip || args["plate-friction"] !== undefined || args["wreck-brake"] !== undefined || options.sprungColt || args["released-contact"] !== undefined ||
    args["released-crush"] !== undefined || args["height-banded-crush"] || args["subsequent-impacts"] || args["pole-bend"] !== undefined ||
    args["ground-compliance"] !== undefined || args["front-profile"] !== undefined || args["report-overhang"] || args["report-rear-overhang"] || args.ticks || args["step-ms"] !== undefined)) ||
    (!args.package && !args.frames && !cli)) {
  throw new Error("Use USBLM-1 or USBLM-2 with JUNCTION_CORE_CLI or --package <new-directory>, optionally with --sprung-colt, --released-contact <stiffness,damping,limit>, --released-crush <yield-force,loading-stiffness>, --height-banded-crush, --subsequent-impacts, --pole-bend <station,stiffness,damping,yield-moment>, --ground-compliance <stiffness,damping,limit>, --spatial-fall, --tip-weights, --slipbase-size-m <length,width>, --upper-plate, --bolt-slip <friction,travel,lift>, --plate-friction <bolt|coefficient>, --wreck-brake <fraction>, --front-profile <bands-per-edge>, --report-overhang, --report-rear-overhang, --ticks, or --step-ms. To read an existing replay, use --frames <replay.jsonl>.");
}
if (!(stepMs > 0 && stepMs <= defaultStepMs && Number.isInteger(maxTicks))) {
  throw new Error(`--step-ms must be positive, at most ${defaultStepMs} and divide the ${duration * defaultStepMs} ms run into whole ticks`);
}
if (!Number.isInteger(options.ticks) || options.ticks < 1 || options.ticks > maxTicks) throw new Error(`--ticks must be an integer from 1 to ${maxTicks}`);
if (options.slipbaseSize && (options.slipbaseSize.length !== 2 || !options.slipbaseSize.every(value => value > 0 && Number.isFinite(value)))) {
  throw new Error("--slipbase-size-m needs two finite positive dimensions in metres");
}
if (options.upperPlate && !options.slipbaseSize) throw new Error("--upper-plate requires --slipbase-size-m");
if (options.boltSlip && (!options.upperPlate || options.boltSlip.length !== 3 ||
    !options.boltSlip.every((value, i) => Number.isFinite(value) && (i === 0 ? value >= 0 : value > 1e-9)))) {
  throw new Error("--bolt-slip requires --upper-plate and finite nonnegative friction, positive travel and positive lift in metres");
}
if (args["wreck-brake"] !== undefined) {
  const value = Number(args["wreck-brake"]);
  if (!(args["wreck-brake"].trim() !== "" && Number.isFinite(value) && value >= 0 && value <= 1)) {
    throw new Error("--wreck-brake requires a braking fraction from 0 (free rolling) to 1");
  }
  options.wreckBrake = value;
}
if (args["plate-friction"] !== undefined) {
  const text = args["plate-friction"].trim();
  const value = text === "bolt" ? "bolt" : text === "" ? NaN : Number(text);
  if (!options.boltSlip || !(value === "bolt" || (Number.isFinite(value) && value >= 0))) {
    throw new Error("--plate-friction requires --bolt-slip and either bolt or a finite nonnegative coefficient");
  }
  options.plateFriction = value;
}
if (args["front-profile"] !== undefined) {
  const value = Number(args["front-profile"]);
  if (!options.sprungColt || !Number.isInteger(value) || value < 1 || value > 8) {
    throw new Error("--front-profile requires --sprung-colt and 1 to 8 height bands per edge of the photographed profile");
  }
  options.frontProfile = value;
}
if (args["report-overhang"]) {
  if (!options.sprungColt) throw new Error("--report-overhang requires --sprung-colt");
  options.reportOverhang = true;
}
if (args["report-rear-overhang"]) {
  if (!options.sprungColt) throw new Error("--report-rear-overhang requires --sprung-colt");
  options.reportRearOverhang = true;
}
if (args["released-contact"] !== undefined) {
  const inputs = args["released-contact"].split(",").map(value => value.trim() ? Number(value) : NaN);
  const [stiffness_n_per_m, damping_ns_per_m, compression_limit_m] = inputs;
  if (!options.sprungColt || inputs.length !== 3 || !inputs.every(Number.isFinite) ||
      !(stiffness_n_per_m > 0 && damping_ns_per_m >= 0 && compression_limit_m > 0)) {
    throw new Error("--released-contact requires --sprung-colt and finite positive stiffness and compression limit with nonnegative damping");
  }
  options.releasedContact = { stiffness_n_per_m, damping_ns_per_m, compression_limit_m };
}
if (args["released-crush"] !== undefined) {
  const inputs = args["released-crush"].split(",").map(value => value.trim() ? Number(value) : NaN);
  const [yield_force_n, loading_stiffness_n_per_m] = inputs;
  const contact = options.releasedContact;
  if (!contact || inputs.length !== 2 || !inputs.every(Number.isFinite) ||
      !(yield_force_n > 0 && yield_force_n / contact.stiffness_n_per_m < contact.compression_limit_m &&
        loading_stiffness_n_per_m >= 0 && loading_stiffness_n_per_m < contact.stiffness_n_per_m)) {
    throw new Error("--released-crush requires --released-contact, yield within its stroke and loading stiffness below its elastic stiffness");
  }
  contact.crush = { yield_force_n, loading_stiffness_n_per_m };
}
if (args["height-banded-crush"]) {
  if (!options.releasedContact?.crush) throw new Error("--height-banded-crush requires --released-crush");
  options.releasedContact.crush.height_banded = true;
}
if (args["subsequent-impacts"]) {
  if (!options.releasedContact) throw new Error("--subsequent-impacts requires --released-contact");
  options.releasedContact.subsequent_impacts = true;
}
if (args["pole-bend"] !== undefined) {
  const numbers = args["pole-bend"].split(",").map(value => value.trim() ? Number(value) : NaN);
  const [station_fraction, stiffness_nm_per_rad, damping_nms_per_rad, yield_moment_nm] = numbers;
  if (numbers.length !== 4 || !numbers.every(Number.isFinite) ||
      !(station_fraction > 0 && station_fraction < 1 && stiffness_nm_per_rad > 0 && damping_nms_per_rad >= 0 && yield_moment_nm >= 0)) {
    throw new Error("--pole-bend requires an internal station fraction, positive stiffness and nonnegative damping and yield moment");
  }
  options.poleBend = { station_fraction, stiffness_nm_per_rad, damping_nms_per_rad, yield_moment_nm };
}
if (args["ground-compliance"] !== undefined) {
  const inputs = args["ground-compliance"].split(",").map(value => value.trim() ? Number(value) : NaN);
  const [stiffness_n_per_m, damping_ns_per_m, compression_limit_m] = inputs;
  if (inputs.length !== 3 || !inputs.every(Number.isFinite) ||
      !(stiffness_n_per_m > 0 && Number.isFinite(1 / stiffness_n_per_m) && damping_ns_per_m >= 0 &&
        compression_limit_m > 0 && Number.isFinite(stiffness_n_per_m * compression_limit_m))) {
    throw new Error("--ground-compliance requires finite positive stiffness and travel with nonnegative damping");
  }
  options.groundCompliance = { stiffness_n_per_m, damping_ns_per_m, compression_limit_m };
}
const trial = tests[id];
const compareJsonl = jsonl => {
  const stream = jsonl.trim().split("\n").map(line => JSON.parse(line));
  const frameConfig = stream.find(row => row.type === "scene")?.manifest?.closed_loop?.crash_physics;
  const poleConfig = frameConfig?.breakaway_poles?.[poleId];
  const spatialFall = poleConfig?.fall_spatial_contacts === true || !!poleConfig?.slipbase_upper_plate || !!poleConfig?.fall_bend;
  console.log(JSON.stringify(compare(id, trial, stream.filter(row => row.type === "frame"), spatialFall,
    poleConfig?.released_contact?.subsequent_impacts === true), null, 2));
};
if (args.package) {
  console.log(await writeCorridorPackage(makeScene(id, trial, options), args.package));
} else if (args.frames) {
  compareJsonl(await readFile(args.frames, "utf8"));
} else {
  const temporary = await mkdtemp(join(tmpdir(), "junction-slipbase-"));
  try {
    const directory = join(temporary, "case");
    await writeCorridorPackage(makeScene(id, trial, options), directory);
    const stdout = execFileSync(cli, [directory, "--actions", join(directory, "actions.jsonl")], {
      encoding: "utf8", maxBuffer: 36 << 20,
    });
    compareJsonl(stdout);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
