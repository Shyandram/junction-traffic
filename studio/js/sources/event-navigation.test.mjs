import assert from "node:assert/strict";
import test from "node:test";
import * as common from "./common.js";
import { ReplaySource } from "./replay.js";

const map = {
  movements: [
    { id: "west-left", path_m: [[-3, 0, 4], [-1, 0, 4], [-1, 6, 4]] },
    { id: "east-through", path_m: [[2, -3], [2, 3]] },
  ],
};

function scene(source, { native = false } = {}) {
  source.ingest(JSON.stringify({ type: "scene", protocol_version: 1, map, manifest: {
    step_ns: 100_000_000, ...(native && { sumo_replay: { sample_stride_ticks: 5 } }),
  } }));
}

function frame(source, tick, agents, events = [], extra = {}) {
  source.ingest(JSON.stringify({ type: "frame", events,
    observation: { tick, time_ns: tick * 100_000_000, agents, ...extra } }));
}

test("sampled replay applies native permanent shortening at the recorded pulse completion", () => {
  const replay = new ReplaySource("permanent-crush");
  replay.ingest(JSON.stringify({ type: "scene", protocol_version: 1, map, manifest: {
    step_ns: 100_000_000, closed_loop: { crash_physics: { permanent_contact_deformation: true } },
  } }));
  const agent = { id: "lead", type: "car", length_m: 4, width_m: 2, height_m: 1.5, position_m: [0, 0, 0] };
  const bounds = { min: [-1.7, -1, 0], max: [2, 1, 1.5] };
  const finalBounds = { min: [-1.5, -1, 0], max: [2, 1, 1.5] };
  const pulse = (time, shortening) => ({
    type: "contact", agent_ids: ["lead", "rear"], contact_time_ns: time, contact_pulse: { permanent_shortening_m: [shortening, 0] },
  });
  frame(replay, 0, [agent]);
  const span = { rear: [-0.7, 0.3] }, finalSpan = { rear: [-0.7, 0.8] };
  frame(replay, 1, [{ ...agent, body_bounds_m: bounds, crush_contact_spans_m: span, position_m: [10, 0, 0] }],
    [pulse(74e6, 0.3), pulse(94e6, 0)]);
  frame(replay, 3, [{ ...agent, body_bounds_m: finalBounds, crush_contact_spans_m: finalSpan, position_m: [20, 0, 0] }],
    [pulse(191e6, 0.1), pulse(241e6, 0.1)]);
  frame(replay, 4, [{ ...agent, position_m: [25, 0, 0] }]);
  function sample(time) {
    replay.seek(time);
    return replay.sample().observation.agents[0];
  }
  assert.equal(sample(0.073).body_bounds_m, undefined);
  assert.equal(sample(0.073).crush_contact_spans_m, undefined);
  assert.ok(Math.abs(sample(0.073).position_m[0] - 7.3) < 1e-9);
  assert.deepEqual(sample(0.075).body_bounds_m, bounds);
  assert.deepEqual(sample(0.075).crush_contact_spans_m, span);
  assert.deepEqual(sample(0.24).body_bounds_m, bounds);
  assert.deepEqual(sample(0.242).body_bounds_m, finalBounds);
  assert.deepEqual(sample(0.242).crush_contact_spans_m, finalSpan);
  assert.deepEqual(sample(0.39).body_bounds_m, finalBounds);
  assert.equal(sample(0.4).body_bounds_m, undefined);
});

test("a localized face appears at pulse completion with a full-width nominal envelope", () => {
  const replay = new ReplaySource("localized-crush");
  replay.ingest(JSON.stringify({ type: "scene", protocol_version: 1, map, manifest: {
    step_ns: 100_000_000, closed_loop: { crash_physics: { permanent_contact_deformation: true, localized_contact_deformation: true } },
  } }));
  const actor = { id: "lead", type: "car", length_m: 4, width_m: 2, height_m: 1.5, position_m: [0, 0, 0] };
  const local = { rear: { depth_m: 0.3, lateral_m: [-0.5, -0.2, 0.5, 0.8] } };
  const layers = [{ height_m: [0.2, 0.55], ...local }];
  frame(replay, 0, [actor]);
  frame(replay, 1, [{ ...actor, localized_crush_m: local, height_localized_crush_m: layers,
    body_bounds_m: { min: [-2, -1, 0], max: [2, 1, 1.5] } }], [
    { type: "contact", agent_ids: ["lead", "rear"], contact_time_ns: 80e6, contact_pulse: { permanent_shortening_m: [0.3, 0] } },
  ]);
  replay.seek(0.079);
  assert.equal(replay.sample().observation.agents[0].localized_crush_m, undefined);
  assert.equal(replay.sample().observation.agents[0].height_localized_crush_m, undefined);
  replay.seek(0.081);
  assert.deepEqual(replay.sample().observation.agents[0].localized_crush_m, local);
  assert.deepEqual(replay.sample().observation.agents[0].height_localized_crush_m, layers);
});

test("tractor drive axle loads and slip interpolate independently", () => {
  const body = { position_m: [0, 0, 0], yaw_rad: 0 };
  const axles = (front, rear, firstSlip, secondSlip) => [
    { offset_m: -0.8, load_n: front, slip_rad: firstSlip },
    { offset_m: -2.65, load_n: rear, slip_rad: secondSlip },
  ];
  const snapshot = (time, drive_axles) => ({ tick: time / 1e8, time_ns: time, agents: [
    { ...body, id: "semi", type: "articulated_vehicle", articulation: { tractor: { ...body, drive_axles }, trailer: body } },
  ] });
  const before = snapshot(0, axles(40_000, 37_500, -0.125, 0.25));
  const after = snapshot(1e8, axles(60_000, 56_250, 0.125, 0.125));
  const result = common.interpolateObservation(before, after, 0.5).agents[0].articulation.tractor;
  assert.deepEqual(result.drive_axles, axles(50_000, 46_875, 0, 0.1875));
});

test("tandem axle loads, suspension travel and roll interpolate independently", () => {
  const body = { position_m: [0, 0, 0], yaw_rad: 0 };
  const axles = (front, rear, frontTravel, frontAngle, rearAngle, frontRate, rearRate) => [
    { offset_m: -2, road_height_m: 4 + frontTravel, suspension_offset_m: frontTravel, wheel_loads_n: [front, front],
      axle_roll_rad: frontAngle, axle_roll_rate_rad_s: frontRate },
    { offset_m: -3.6, road_height_m: 4, suspension_offset_m: 0, wheel_loads_n: [rear, rear],
      axle_roll_rad: rearAngle, axle_roll_rate_rad_s: rearRate },
  ];
  const snapshot = (time, tandem_axles) => ({ tick: time / 1e8, time_ns: time, agents: [
    { ...body, id: "semi", type: "articulated_vehicle", articulation: { tractor: body, trailer: { ...body, tandem_axles } } },
  ] });
  const prior = snapshot(0, axles(0, 40_000, -0.05, 0, -0.125, 0, 0.25));
  const next = snapshot(1e8, axles(20_000, 20_000, 0, 0.25, 0, 0.25, -0.25));
  const result = common.interpolateObservation(prior, next, 0.5).agents[0].articulation.trailer;
  assert.deepEqual(result.tandem_axles, axles(10_000, 30_000, -0.025, 0.125, -0.0625, 0.125, 0));
});

test("native wheel poses interpolate through lift and keep a discrete detachment", () => {
  const wheel = (offset, steer, rate = 0) => ({ offset_m: [1, 0.75, offset], yaw_offset_rad: steer, vertical_rate_mps: rate });
  const snapshot = (time, wheels, detached_wheel_mask = 0) => ({ tick: time / 1e8, time_ns: time, agents: [{
    id: "car", type: "car", position_m: [0, 0, 0], detached_wheel_mask,
    suspension_geometry: { body_pivot_m: [0, 0, 0.55], wheel_diameter_m: 0.62, wheel_width_m: 0.2, wheels },
  }] });
  const prior = snapshot(0, [{ ...wheel(0, 0), tyre_compression_m: 0.016, suspension_travel_m: -0.08,
    spin_angle_rad: 5, spin_rate_rad_s: 36 },
    wheel(0.03, 0), wheel(0, 0), wheel(0, 0)]);
  const next = snapshot(1e8, [{ ...wheel(0.16, 0.24, 2), tyre_compression_m: 0, suspension_travel_m: 0.04,
    beam_tread_patch: { normal: [-0.6, 0, 0.8], plane_m: 0.05, compression_m: 0.02 }, spin_angle_rad: 9, spin_rate_rad_s: 44 },
    null, wheel(0, 0), wheel(0, 0)], 2);
  const before = common.interpolateObservation(prior, next, 0.25).agents[0];
  assert.equal(before.detached_wheel_mask, 0);
  assert.equal(before.suspension_geometry.wheels[1].offset_m[2], 0.03);
  const after = common.interpolateObservation(prior, next, 0.75).agents[0];
  assert.equal(after.detached_wheel_mask, 2);
  assert.equal(after.suspension_geometry.wheels[1], null);
  assert.equal(after.suspension_geometry.wheels[0].offset_m[2], 0.12);
  assert.equal(after.suspension_geometry.wheels[0].vertical_rate_mps, 1.5);
  assert.equal(after.suspension_geometry.wheels[0].tyre_compression_m, 0.004);
  assert.equal(after.suspension_geometry.wheels[0].spin_angle_rad, 8);
  assert.equal(after.suspension_geometry.wheels[0].spin_rate_rad_s, 42);
  assert.ok(Math.abs(after.suspension_geometry.wheels[0].suspension_travel_m - 0.01) < 1e-12);
  const patch = after.suspension_geometry.wheels[0].beam_tread_patch;
  assert.deepEqual(patch.normal, [-0.6, 0, 0.8]);
  assert.ok(Math.abs(patch.plane_m - 0.045) < 1e-12);
  assert.equal(patch.compression_m, 0.015);
  assert.ok(Math.abs(after.suspension_geometry.wheels[0].yaw_offset_rad - 0.18) < 1e-12);
  assert.equal(after.suspension_geometry.wheels[2].offset_m[2], 0);
});

test("wheel contact changes at the native liftoff timestamp between replay samples", () => {
  const snapshot = (time_ns, support, z) => ({ time_ns, agents: [{ id: "colt", type: "car", position_m: [0, 0, 0],
    suspension_geometry: { wheel_diameter_m: 0.5842, wheel_width_m: 0.165, body_pivot_m: [0, 0, 0.52],
      wheels: [{ offset_m: [1, 0.5, z], yaw_offset_rad: 0, road_support: support }, null, null, null] },
  }] });
  const loaded = { airborne: false, liftoffs: 0, touchdowns: 0 };
  const raised = { airborne: true, liftoffs: 1, touchdowns: 0, last_transition_time_ns: 7e7, first_liftoff_time_ns: 7e7 };
  const prior = snapshot(0, loaded, 0), next = snapshot(1e8, raised, 0.04);
  assert.deepEqual(common.interpolateObservation(prior, next, 0.6).agents[0].suspension_geometry.wheels[0].road_support, loaded);
  assert.deepEqual(common.interpolateObservation(prior, next, 0.8).agents[0].suspension_geometry.wheels[0].road_support, raised);
});

test("guardrail tread load is inspectable without entering the collision category", () => {
  const event = common.describeEvent({ type: "guardrail_tread_load", agent_ids: ["rail", "car"],
    tyre_contact: { compression_m: 0.034 } });
  assert.equal(event.category, "other");
  assert.deepEqual(event.ids, ["rail", "car"]);
  assert.match(event.detail, /34\.0 mm/);
});

test("detached wheel replay interpolates through full turns between observations", () => {
  const frame = (time_ns, center_m) => ({ tick: time_ns / 1e8, time_ns, agents: [], physics_objects: [{
    id: "wheel", kind: "detached_component", position_m: [center_m[0], 0, center_m[2] - 0.3],
    wheel_motion: { center_m, orientation_wxyz: [1, 0, 0, 0], angular_velocity_rad_s: [0, 40 * Math.PI, 0] },
  }] });
  const pose = common.interpolateObservation(frame(0, [0, 0, 0.4]), frame(1e8, [2, 0, 0.8]), 0.25).objects[0].wheel_motion;
  assert.deepEqual(pose.center_m, [0.5, 0, 0.5]);
  assert.ok(Math.abs(pose.orientation_wxyz[0]) < 1e-12);
  assert.ok(Math.abs(pose.orientation_wxyz[2] - 1) < 1e-12);
});

test("an emergency event exposes both participants and its movements for search", () => {
  const event = common.describeEvent({
    type: "emergency_signal_priority_phase", agent_id: "CAR-17", emergency_agent_id: "ambulance-8",
    movement_id: "west-left", movement_ids: ["west-left", "east-through"],
  });
  assert.deepEqual(event.ids, ["CAR-17", "ambulance-8"]);
  assert.deepEqual(event.movementIds, ["west-left", "east-through"]);
  assert.equal(event.category, "control");
  assert.equal(common.matchesEventSearch(event, "car-17 east-through"), true);
  assert.equal(common.matchesEventSearch(event, "ambulance-8"), true);
  assert.equal(common.matchesEventSearch(event, "car-17 missing"), false);
});

test("a dynamic guardrail collision displays the measured contact duration and peak deflection", () => {
  const event = common.describeEvent({
    type: "contact", kind: "object", agent_ids: ["striker", "object:rail-4"],
    guardrail_deflection: { model: "dynamic", duration_s: 0.38968, peak_deflection_m: 0.96524, plastic_work_j: 3250 },
  });
  assert.deepEqual(event.ids, ["striker", "object:rail-4"]);
  assert.equal(event.label, "Guardrail impact");
  assert.match(event.detail, /Contact 390 ms.*最大偏移 0.97 m.*屈服耗能 3.25 kJ/);
});

test("a finite vehicle contact shows its duration and peak and distinguishes interruption from unloading", () => {
  const contact = { type: "contact", kind: "rear_end", agent_ids: ["target", "striker"], source: "campbell_coupled",
    damage: [{ crush_m: 0.8, zone: "rear" }] };
  const unloaded = common.describeEvent({ ...contact, contact_pulse: { duration_s: 0.188292, peak_compression_m: 0.57412,
    interrupted: false, residual_compression_m: 0.57071, permanent_shortening_m: [0.52354, 0.04717] } });
  const interrupted = common.describeEvent({ ...contact, contact_pulse: { duration_s: 0.128, peak_compression_m: 0.3, interrupted: true } });
  assert.match(unloaded.detail, /Contact 188.3 ms.*Peak compression 57.4 cm.*Residual compression 57.1 cm/);
  assert.match(unloaded.detail, /Permanent shortening target 52.4 cm、striker 4.7 cm/);
  assert.doesNotMatch(unloaded.detail, /Rear crush/);
  assert.match(interrupted.detail, /Contact 128.0 ms.*Peak compression 30.0 cm.*Contact interrupted/);
  assert.doesNotMatch(interrupted.detail, /Residual compression/);
  assert.doesNotMatch(common.describeEvent(contact).detail, /Peak compression/);
  assert.match(common.describeEvent(contact).detail, /Rear crush 80 cm/);
});

test("guardrail collision details distinguish unloading, edge exit and failed support", () => {
  const contact = { type: "contact", kind: "object", agent_ids: ["pickup", "rail-15"] };
  for (const [end_reason, label, energy] of [
    ["unloaded", "Normal release", 0], ["rail_end", "End of rail", 4643.55], ["support_failure", "Support lost", 4643.55],
  ]) {
    const event = common.describeEvent({ ...contact, guardrail_deflection: { model: "dynamic", end_reason, spring_energy_dissipated_j: energy } });
    assert.ok(event.detail.includes(label));
    if (energy) assert.match(event.detail, /接觸彈簧耗能 4\.64 kJ/);
    else assert.doesNotMatch(event.detail, /接觸彈簧耗能/);
  }
});

test("a local guardrail strike identifies the wheel or underside", () => {
  const event = { type: "contact", source: "guardrail_post", kind: "object", agent_ids: ["rail-14", "pickup"] };
  for (const [part, label] of [["front_right_wheel", "Front right wheel"], ["underbody", "Underbody"]]) {
    const info = common.describeEvent({ ...event, contact_parts: ["post", part] });
    assert.equal(info.label, `${label} hit Guardrail post`);
    assert.deepEqual(info.ids, ["rail-14", "pickup"]);
  }
  const stump = common.describeEvent({ ...event, contact_parts: ["stump", "underbody"], breakaway_work_j: 1600 });
  assert.equal(stump.label, "Underbody hit Post stump");
  const moving = common.describeEvent({ ...event, contact_parts: ["post", "front_right_wheel"],
    guardrail_post_contact: { duration_s: 0.0174, peak_deflection_m: 0.2667, contact_height_m: 0.410, wheel_separation_work_j: 450 } });
  assert.deepEqual(moving.ids, ["object:rail-14", "pickup"]);
  assert.match(moving.detail, /撞柱接觸 17\.4 ms/);
  assert.match(moving.detail, /柱身位移 26\.7 cm/);
  assert.match(moving.detail, /撞擊高度 41\.0 cm/);
  assert.match(moving.detail, /輪組分離功 0\.45 kJ/);
  const loose = common.describeEvent({ ...event, agent_ids: ["rail-14", "pickup:wheel-front-right"],
    contact_parts: ["post", "loose_wheel"], guardrail_post_contact: { duration_s: 0.0278 } });
  assert.deepEqual(loose.ids, ["object:rail-14", "object:pickup:wheel-front-right"]);
  assert.equal(loose.label, "Loose wheel hit Guardrail post");
  const beam = common.describeEvent({ ...event, source: "released_guardrail_beam", contact_parts: ["beam", "rear_left_wheel"],
    normal_xyz: [0.6, 0, 0.8], normal_impulse_ns: 100 });
  assert.equal(beam.label, "Rear left wheel hit Detached rail");
  assert.match(beam.detail, /0\.08 kN·s/);
  const supported = common.describeEvent({ ...event, source: "supported_guardrail_beam", contact_parts: ["beam", "underbody"] });
  assert.equal(supported.label, "Underbody hit Rail beam");
});

test("a post crack is selectable while the upright still provides support", () => {
  const event = common.describeEvent({ type: "guardrail_post_cracked", object_id: "rail-14",
    post_crack_axis: "weak", crack_time_ns: 427651773, post_force_n: 63609.57, post_deflection_m: 0.10668 });
  assert.equal(event.label, "Post fracture");
  assert.deepEqual(event.ids, ["object:rail-14"]);
  assert.match(event.detail, /Weak axis.*427\.652 ms.*106\.7 mm.*63\.61 kN/);
});

test("a moving post blends its collision geometry and keeps the stump transition discrete", () => {
  const frame = (time_ns, x, failed = false) => ({ time_ns, agents: [], physics_objects: [{
    id: "rail-14", kind: "guardrail", position_m: [0, 0, 0], velocity_mps: [0, 0, 0],
    guardrail_post: { failed, weak_axis_deflection_m: x, strong_axis_deflection_m: x / 2,
      collision_geometry: { base_m: [x, x / 2, 0], yaw_rad: 0, length_m: 0.152, width_m: 0.203, height_m: failed ? 0.25 : 0.8 } },
  }] });
  const before = frame(0, 0);
  const active = frame(1e7, 0.2);
  const broken = frame(2e7, 0, true);
  const pose = common.interpolateObservation(before, active, 0.5).objects[0].guardrail_post;
  assert.deepEqual(pose.collision_geometry.base_m, [0.1, 0.05, 0]);
  assert.equal(pose.weak_axis_deflection_m, 0.1);
  assert.equal(common.interpolateObservation(active, broken, 0.25).objects[0].guardrail_post.collision_geometry.height_m, 0.8);
  assert.equal(common.interpolateObservation(active, broken, 0.75).objects[0].guardrail_post.collision_geometry.height_m, 0.25);
  for (const [observation, lean] of [[before, [0, 0]], [active, [0.3, -0.2]]]) {
    Object.assign(observation.physics_objects[0].guardrail_post.collision_geometry, {
      base_m: [0, 0, 0], lean_xy_per_m: lean,
    });
  }
  const leaning = common.interpolateObservation(before, active, 0.5).objects[0].guardrail_post.collision_geometry;
  assert.deepEqual(leaning.base_m, [0, 0, 0]);
  assert.deepEqual(leaning.lean_xy_per_m, [0.15, -0.1]);
  assert.equal(common.interpolateObservation(active, broken, 0.75).objects[0].guardrail_post.collision_geometry.lean_xy_per_m,
    undefined);
});

test("a breakaway pole collision displays the compression time before release", () => {
  const contact = { type: "contact", kind: "object", source: "breakaway_pole", agent_ids: ["car", "object:pole"], breakaway_work_j: 3200 };
  const compressed = common.describeEvent({ ...contact, breakaway_compression_s: 0.076554 });
  assert.match(compressed.detail, /釋放前壓縮 76\.6 ms/);
  assert.doesNotMatch(common.describeEvent(contact).detail, /釋放前壓縮/);
});

test("a spatial obstacle contact displays its vertical normal impulse", () => {
  const event = common.describeEvent({ type: "contact", kind: "object", agent_ids: ["truck", "object:beam"],
    source: "spatial_box", normal_xyz: [0, 0, -1], normal_impulse_ns: 10290 });
  assert.equal(event.category, "collision");
  assert.deepEqual(event.ids, ["truck", "object:beam"]);
  assert.match(event.detail, /垂向法向衝量 10\.29 kN·s/);
});

test("a guardrail joint failure names both sections without counting as a vehicle collision", () => {
  const event = common.describeEvent({
    type: "guardrail_joint_failed", section_ids: ["rail-4", "rail-5"], position_m: [5, 8, 0.35],
  });
  assert.deepEqual(event.ids, ["object:rail-4", "object:rail-5"]);
  assert.equal(event.label, "Joint opened");
  assert.equal(event.category, "other");
  assert.equal(event.detail, "rail-4／rail-5");
  const released = common.describeEvent({
    type: "guardrail_joint_failed", source: "released_joint_bending", section_ids: ["rail-4", "rail-5"],
    position_m: [5, 8, 0.35], joint_plastic_work_j: 1700.16, failure_time_ns: 676240492,
  });
  assert.deepEqual(released.ids, event.ids);
  assert.equal(released.category, event.category);
  assert.equal(released.label, "Joint separation");
  assert.match(released.detail, /676\.240 ms/);
  assert.match(released.detail, /塑性耗能 1700.2 J/);
  assert.equal(common.matchesEventSearch(event, "rail-5"), true);
});

test("an articulation self-contact can select the truck without adding a traffic collision", () => {
  const event = common.describeEvent({ type: "articulation_self_contact", agent_id: "truck-7",
    position_m: [11, 3, 1.4], contact_parts: ["tractor", "trailer"], normal_impulse_ns: 2450 });
  assert.deepEqual(event.ids, ["truck-7"]);
  assert.equal(event.category, "other");
  assert.equal(event.important, true);
  assert.equal(event.label, "Trailer cab impact");
  assert.match(event.detail, /2\.45 kN·s/);
  assert.ok(common.matchesEventSearch(event, "truck-7"));
  const spatial = common.describeEvent({ ...event.raw, normal_xyz: [0.6, 0, -0.8] });
  assert.match(spatial.detail, /拖車垂向分量 -1\.96 kN·s/);
});

test("a post failure selects its rail section without adding a vehicle collision", () => {
  const raw = { type: "guardrail_post_failed", object_id: "rail-4", position_m: [5, 8, 0.39], failure_time_ns: 31300000 };
  const event = common.describeEvent(raw);
  assert.deepEqual(event.ids, ["object:rail-4"]);
  assert.equal(event.category, "other");
  assert.equal(event.label, "Post failure");
  assert.equal(event.raw.failure_time_ns, 31300000);
  assert.match(event.detail, /31\.300 ms/);
  const connector = common.describeEvent({ ...raw, type: "guardrail_post_connector_failed" });
  assert.deepEqual(connector.ids, event.ids);
  assert.equal(connector.category, "other");
  assert.equal(connector.label, "Rail detached from post");
  assert.match(connector.detail, /31\.300 ms/);
  const release = common.describeEvent({ type: "guardrail_section_released", object_id: "rail-4", release_time_ns: 31300492 });
  assert.match(release.detail, /31\.300 ms/);
});

test("a body-road impact focuses its truck and reports the impacted end and upward impulse", () => {
  const event = common.describeEvent({ type: "articulation_ground_contact", agent_id: "truck-7",
    position_m: [11, 3, 0], contact_parts: [null, "trailer"], normal_impulse_ns: 2450 });
  assert.deepEqual(event.ids, ["truck-7"]);
  assert.equal(event.category, "other");
  assert.equal(event.label, "Trailer ground contact");
  assert.match(event.detail, /向上衝量 2\.45 kN·s/);
  assert.equal(common.describeEvent({ ...event.raw, contact_parts: [null, "tractor"] }).label, "Tractor ground contact");
  assert.match(common.describeEvent({ ...event.raw, normal_xyz: [0.6, 0, 0.8] }).detail, /向上衝量 1\.96 kN·s/);
  const pickup = common.describeEvent({ ...event.raw, type: "vehicle_ground_contact", agent_id: "pickup",
    contact_parts: [null, "chassis"] });
  assert.deepEqual(pickup.ids, ["pickup"]);
  assert.equal(pickup.category, "other");
  assert.equal(pickup.label, "Underbody contact");
  assert.match(pickup.detail, /向上衝量 2\.45 kN·s/);
});

test("a detached wheel's step impact focuses the wheel and displays the edge impulse", () => {
  const event = common.describeEvent({ type: "wheel_ground_contact", kind: "wheel_road_step",
    object_id: "pickup:wheel-front-right", position_m: [10, 0, 0.3], contact_parts: [null, "loose_wheel"],
    normal_xyz: [-0.8, 0, 0.6], normal_impulse_ns: 232 });
  assert.deepEqual(event.ids, ["object:pickup:wheel-front-right"]);
  const observation = { physics_objects: [{ id: "pickup:wheel-front-right", position_m: [9.8, 0, 0.4] }] };
  assert.equal(common.resolveEventFocus(event, {}, observation).actorPresent, true);
  assert.equal(event.label, "Loose wheel impact");
  assert.match(event.detail, /階差衝量 232\.0 N·s/);
});

test("a breakaway impact targets the configured pole and the striker in either contact order", () => {
  const scene = { manifest: { closed_loop: { crash_physics: { breakaway_poles: { pole: { fall: true } } } } } };
  const observation = { agents: [{ id: "striker", position_m: [4, 0, 0] }],
    physics_objects: [{ id: "pole", position_m: [7, 0, 1.1] }] };
  for (const ids of [["pole", "striker"], ["striker", "pole"]]) {
    const raw = { type: "contact", kind: "object", source: "breakaway_pole", agent_ids: ids, position_m: [5, 0, 0.7] };
    const event = common.describeEvent(raw, scene);
    assert.deepEqual(event.ids, ids.map(id => id === "pole" ? "object:pole" : id));
    assert.equal(event.category, "collision");
    assert.deepEqual(common.resolveEventFocus(event, scene, observation, { actorId: "object:pole" }).position, [7, 0, 1.1]);
    assert.deepEqual(common.resolveEventFocus(event, scene, observation, { actorId: "striker" }).position, [4, 0, 0]);
    assert.deepEqual(common.describeEvent(raw).ids, ids);
    const fallen = common.describeEvent({ ...raw, source: "fallen_pole", object_id: "pole", normal_xyz: [0, 0, 1], normal_impulse_ns: 430 });
    assert.deepEqual(fallen.ids, event.ids);
    assert.equal(fallen.label, "Fallen pole contact");
    assert.match(fallen.detail, /垂向法向衝量 0\.43 kN·s/);
    const anchored = common.describeEvent({ ...raw, source: "anchored_pole", object_id: "pole" });
    assert.deepEqual(anchored.ids, event.ids);
    assert.equal(anchored.label, "Pole impact");
    assert.deepEqual(common.resolveEventFocus(anchored, scene, observation, { actorId: "object:pole" }).position, [7, 0, 1.1]);
    const pulse = common.describeEvent({ ...raw, source: "anchored_pole", object_id: "pole", normal_xyz: [0.6, 0, -0.8],
      normal_impulse_ns: 500, contact_pulse: { duration_s: 0.093131, peak_compression_m: 0.42 } }, scene);
    assert.equal(pulse.label, anchored.label);
    assert.match(pulse.detail, /Contact 93\.1 ms/);
    assert.match(pulse.detail, /垂向法向衝量 0\.40 kN·s/);
    const releasedPulse = common.describeEvent({ ...raw, source: "fallen_pole", object_id: "pole", contact_time_ns: 355_000_000,
      contact_pulse: { duration_s: 0.330, peak_compression_m: 0.30, last_load_time_ns: 93_000_000 } }, scene);
    assert.equal(releasedPulse.label, "Sliding pole contact");
    assert.match(releasedPulse.detail, /承力結束後 262\.0 ms 分離/);
    const subsequentPulse = common.describeEvent({ ...raw, source: "fallen_pole", object_id: "pole",
      contact_pulse: { duration_s: 0.088, peak_compression_m: 0.08, subsequent_pole_impact: true } }, scene);
    assert.equal(subsequentPulse.label, fallen.label);
    assert.match(subsequentPulse.detail, /Contact 88\.0 ms/);
  }
});

test("a released guardrail event can focus the displaced rail without adding a collision", () => {
  const event = common.describeEvent({ type: "guardrail_section_released", object_id: "rail-4", position_m: [5, 8, 0] });
  assert.deepEqual(event.ids, ["object:rail-4"]);
  assert.equal(event.category, "other");
  assert.equal(event.label, "Rail unsupported");
  assert.equal(event.important, true);
});

test("a connected guardrail release selects all displaced sections", () => {
  const event = common.describeEvent({ type: "guardrail_span_released", object_id: "rail-4",
    section_ids: ["rail-4", "rail-5"], position_m: [5, 8, 0] });
  assert.deepEqual(event.ids, ["object:rail-4", "object:rail-5"]);
  assert.equal(event.category, "other");
  assert.equal(event.label, "Rail section detached");
  assert.ok(common.matchesEventSearch(event, "rail-5"));
});

test("a narrow-road priority event identifies the responder and yielding approach", () => {
  const event = common.describeEvent({ type: "single_lane_response_priority", agent_id: "medic", movement_id: "west-left",
    section_id: "ridge", priority_basis: "driver_yield", yielding_agent_ids: ["uphill"] });
  assert.equal(event.label, "Emergency yielding");
  assert.deepEqual(event.ids, ["medic", "uphill"]);
  assert.deepEqual(event.movementIds, ["west-left"]);
  assert.equal(common.matchesEventSearch(event, "ridge uphill"), true);
});

test("an actor jump centers the requested participant and reads its recorded wait reason", () => {
  const event = common.describeEvent({ type: "contact", agent_ids: ["first", "second"], position_m: [0, 1, 5] });
  const actors = {
    agents: [
      { id: "first", position_m: [1, 8] },
      { id: "second", position_m: [9, 6, 5], wait_reason: "downstream_queue" },
    ],
  };
  assert.deepEqual(common.resolveEventFocus(event, { map }, actors).position, [0, 1, 5]);
  const focus = common.resolveEventFocus(event, { map }, actors, { actorId: "second" });
  assert.equal(focus.actorId, "second");
  assert.equal(focus.actorPresent, true);
  assert.equal(focus.waitReason, "downstream_queue");
  assert.deepEqual(focus.position, [9, 6, 5]);
  const departed = common.resolveEventFocus(event, { map }, { agents: [] }, { actorId: "second" });
  assert.equal(departed.actorPresent, false);
  assert.deepEqual(departed.position, [0, 1, 5]);
});

test("a movement jump centers the selected 3D path even when an event has an actor or position", () => {
  const event = common.describeEvent({ type: "pedestrian_conflict_entry", agent_id: "walker",
    movement_ids: ["east-through", "west-left"], position_m: [2, 1, 0] });
  const focus = common.resolveEventFocus(event, { map }, { agents: [{ id: "walker", position_m: [2, 1] }] },
    { movementId: "west-left" });
  assert.equal(focus.actorId, null);
  assert.deepEqual(focus.position, [-1, 2, 4]);
  assert.deepEqual(focus.movementPath, map.movements[0].path_m);
  assert.equal(common.resolveEventFocus(event, { map }, null, { movementId: "missing" }).movementPath, null);
});

test("ordinary corridor events select the exact observation carrying the event", () => {
  const source = new ReplaySource("corridor");
  scene(source);
  frame(source, 10, [{ id: "car", position_m: [0, 0] }]);
  frame(source, 11, [{ id: "car", position_m: [1, 0] }], [], { events: [
    { type: "signal_pass", agent_id: "car", movement_id: "east-through" },
  ] });
  const [event] = source.events;
  assert.equal(event.time, 1.1);
  assert.deepEqual(event.movementIds, ["east-through"]);
  const recorded = source.eventFrame(event, "car");
  assert.equal(recorded.time, 1.1);
  assert.equal(recorded.observation.tick, 11);
  source.seek(recorded.time);
  assert.deepEqual(source.sample().observation.agents[0].position_m, [1, 0, 0]);
});

test("radar dropout uses hard detections and identifies the capture and delivery steps", () => {
  const watcher = new common.SensorWatch();
  const scan = (tick, detections) => ({ type: "radar", sensor_id: "radar", tick, available_tick: tick + 3,
    mount_agent_id: "car", detections });
  const clutter = { return_kind: "rain_clutter" }, car = { return_kind: "hard_target" };
  assert.deepEqual(watcher.update({ range_measurements: [scan(7, [car, clutter])] }, 10), []);
  const [dropout] = watcher.update({ range_measurements: [scan(8, [clutter])], weather: { ambient: { condition: "rain" } } }, 11);
  assert.equal(dropout.raw.type, "sensor_target_lost");
  assert.equal(dropout.tick, 11);
  assert.equal(dropout.raw.capture_tick, 8);
  assert.equal(dropout.raw.available_tick, 11);
  assert.equal(dropout.detail.includes("rain"), false);
});

test("radar health gaps do not fabricate changes in target detections", () => {
  const watcher = new common.SensorWatch();
  const scan = (tick, detections, status) => ({ type: "radar", sensor_id: "radar", tick, available_tick: tick + 2,
    mount_agent_id: "car", detections, status });
  watcher.update({ range_measurements: [scan(10, [{ return_kind: "hard_target" }])] }, 12);
  const [damaged] = watcher.update({ range_measurements: [scan(11, [], "mount_damaged")] }, 13);
  assert.equal(damaged.raw.type, "sensor_mount_damaged");
  assert.equal(damaged.raw.capture_tick, 11);
  const resumed = watcher.update({ range_measurements: [scan(12, [])] }, 14);
  assert.deepEqual(resumed.map(row => row.raw.type), ["sensor_mount_restored"]);
  assert.equal(resumed[0].raw.available_tick, 14);
});

test("coalesced SUMO lifecycle events retain their original time and jump to recorded actor observations", () => {
  const source = new ReplaySource("native");
  scene(source, { native: true });
  frame(source, 0, []);
  frame(source, 5, [{ id: "car", position_m: [2, 0] }], [{ type: "spawn", tick: 2, agent_id: "car" }]);
  frame(source, 10, [], [{ type: "despawn", tick: 8, agent_id: "car", reason: "route_completed" }]);
  const [spawn, despawn] = source.events;
  assert.deepEqual(source.events.map(event => [event.tick, event.time]), [[2, 0.2], [8, 0.8]]);
  assert.equal(source.eventFrame(spawn).time, 0.5);
  assert.equal(source.eventFrame(despawn).time, 1);
  assert.equal(source.eventFrame(despawn, "car").time, 0.5);
});

test("departure inspection never takes an actor position across a scene revision", () => {
  const source = new ReplaySource("revised");
  scene(source);
  frame(source, 7, [{ id: "car", position_m: [1, 0] }]);
  scene(source);
  frame(source, 8, [], [{ type: "despawn", agent_id: "car" }]);
  const [event] = source.events;
  const recorded = source.eventFrame(event, "car");
  assert.equal(recorded.observation.tick, 8);
  assert.equal(recorded.scene, source.scenes[1]);
});

test("an overrun of an off run is labelled as a vehicle that cannot stop (G27 R28); safety_brake keeps its pre-g27 label", () => {
  const overrun = common.describeEvent({ type: "queue_overrun", agent_id: "car-1", reason: "queue", onset: "model", tick: 4 });
  assert.equal(overrun.label, `停不下（含越線）（${common.WAIT_LABELS.queue}）`);
  assert.equal(overrun.category, "control");
  assert.equal(overrun.important, true);
  assert.equal(overrun.detail, "car-1");
  const unnamed = common.describeEvent({ type: "boundary_overrun", agent_id: "car-2", reason: "boundary_queue", tick: 5 });
  assert.equal(unnamed.label.startsWith("停不下（含越線）"), true);
  assert.equal(common.describeEvent({ type: "safety_brake", agent_id: "car-1", reason: "queue", tick: 4 }).label, `安全煞停（${common.WAIT_LABELS.queue}）`);
});

test("replay seeks through signal deltas, keyframes, and scene changes", () => {
  const source = new ReplaySource("signals");
  const red = { state: "red" }, green = { state: "green" };
  scene(source);
  frame(source, 0, [], [], { signals: { a: red, b: red } });
  frame(source, 4, [], [], { signals_delta: true, signals: { a: green } });
  frame(source, 8, [], [], { signals_delta: true });
  frame(source, 12, [], [], { signals_delta: true, signals: { b: null } });
  frame(source, 601, [], [], { signals: { b: green } });
  scene(source);
  frame(source, 602, [], [], { signals: { c: red } });
  frame(source, 606, [], [], { signals_delta: true });

  assert.deepEqual(source.frame(6).signals, { c: red });
  assert.deepEqual(source.frame(4).signals, { b: green });
  assert.deepEqual(source.frame(2).signals, { a: green, b: red });
  assert.deepEqual(source.frame(3).signals, { a: green });
  assert.deepEqual(source.frame(0).signals, { a: red, b: red });
  source.seek(0.6);
  assert.deepEqual(source.sample().observation.signals, { a: green, b: red });
});

test("AV interaction events are labelled, shown by default and name both the driver and the hazard", () => {
  const intrusion = common.describeEvent({ type: "interaction_intrusion", tick: 6, agent_id: "adj", other_id: "ego", predicted_intrusion_m: 0.146,
    inward_speed_mps: 0.759, decision_tick: 5 });
  assert.equal(intrusion.label, "Predicted intrusion");
  assert.equal(intrusion.category, "swerve");
  assert.deepEqual(intrusion.ids, ["adj", "ego"]);
  assert.match(intrusion.detail, /adj ← ego.*0\.15 m.*0\.76 m\/s/u);
  assert.equal(common.matchesEventSearch(intrusion, "ego interaction_intrusion"), true);
  const perceived = common.describeEvent({ type: "interaction_perceived", tick: 13, agent_id: "ego", other_id: "lead" });
  assert.equal(perceived.label, "Driver reacted");
  assert.equal(perceived.category, "control");
  assert.equal(common.describeEvent({ type: "interaction_sidestep", tick: 20, agent_id: "ego", other_id: "side" }).category, "swerve");
});

test("a guardrail start selects both participants without counting as another collision", () => {
  const event = common.describeEvent({ type: "guardrail_contact_start", agent_id: "pickup", object_id: "rail-14",
    contact_time_ns: 310_000_000, closing_speed_mps: 12, position_m: [1, 2, 0.7] });
  assert.deepEqual(event.ids, ["pickup", "object:rail-14"]);
  assert.equal(event.category, "other");
  assert.equal(event.label, "Guardrail contact");
  assert.match(event.detail, /310\.000 ms/);
  assert.match(event.detail, /12\.0 m\/s/);
  assert.deepEqual(event.position, [1, 2, 0.7]);
});

test("any event of a vehicle that is gone by its frame goes to the last frame that still has it", () => {
  const source = new ReplaySource("cleared");
  scene(source);
  frame(source, 10, [{ id: "car", position_m: [0, 0] }]);
  frame(source, 11, [{ id: "car", position_m: [1, 0] }]);
  frame(source, 12, [], [{ type: "vehicle_cleared", agent_id: "car", reason: "removed_by_recovery" }]);
  frame(source, 13, [], [{ type: "wreck_cleared", agent_ids: ["car"] }]);
  const [cleared, wreck] = source.events;
  assert.equal(source.eventFrame(cleared, "car").observation.tick, 11);
  assert.equal(source.eventFrame(wreck, "car").observation.tick, 11); // two frames after it went
  assert.equal(source.eventFrame(cleared).observation.tick, 12); // nothing was asked for: the event's own frame
  assert.equal(source.eventFrame(cleared, "nobody").observation.tick, 12);
});

test("a car asked for before it could enter is shown where it entered", () => {
  const source = new ReplaySource("queued");
  scene(source);
  frame(source, 10, [], [{ type: "arrival_requested", agent_id: "late" }, { type: "arrival_requested", agent_id: "never" }]);
  frame(source, 11, []);
  frame(source, 12, [{ id: "late", position_m: [0, 0] }], [{ type: "spawn", agent_id: "late" }]);
  const [late, never] = source.events;
  assert.equal(source.eventFrame(late, "late").observation.tick, 12);
  assert.equal(source.eventFrame(never, "never").observation.tick, 10);
});

test("what a motorcycle or a queue did is listed in words, not by its code", () => {
  const types = ["seam_filter_start", "seam_filter_retreat", "seam_filter_clear", "filter_start", "filter_end", "filter_pass",
    "gap_intrusion", "yellow_decision", "pedestrian_wait_vehicle", "pedestrian_wait_gap", "pedestrian_step_off", "tolerated_touch",
    "junction_alternation", "merge_standoff"];
  for (const type of types) assert.match(common.describeEvent({ type, agent_id: "a" }).label, /^[A-Z][A-Za-z -]+$/, type);
});
