import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { nativeCore } from "../physics/native-core.js";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { twoLaneScenario } from "./g32/scripted-actor.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const dt = 0.1;
const scenario = (duration_ticks, extra = {}) =>
  twoLaneScenario({ length_m: 900, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks, ...extra });
const arrival = (id, lane, front, speed) => ({
  id, type: "car", start_lane_id: lane, end_lane_id: lane, entry_front_s_m: front,
  desired_mps: speed, entry_speed_mps: speed,
});
const agent = (frame, id) => frame.observation.agents.find(row => row.id === id);

async function replay(t, scene, interaction, action) {
  const temp = await mkdtemp(join(tmpdir(), "junction-interaction-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const dir = join(temp, "scene");
  const { duration_ticks } = scene.manifest;
  scene.actions = Array.from({ length: duration_ticks }, (_, index) => ({
    target_tick: index + 1, ...action(index + 1),
  }));
  const path = await writeCorridorPackage(scene, dir);
  const manifest = JSON.parse(await readFile(path, "utf8"));
  if (interaction) manifest.closed_loop.interaction = { version: "g32-v1", ...interaction };
  await writeFile(path, JSON.stringify(manifest));
  const run = spawnSync(cli, [dir, "--actions", join(dir, "actions.jsonl")], { encoding: "utf8", maxBuffer: 16 << 20 });
  const lastTick = run.stdout?.match(/"tick":\d+/g)?.at(-1);
  assert.equal(run.status, 0, run.error?.message ?? `${run.stderr.trim()} (last ${lastTick ?? "no frame"})`);
  return run.stdout.trim().split("\n").map(JSON.parse).filter(row => row.type === "frame" && row.observation.tick > 0);
}

function close(actual, expected, label) {
  assert(Math.abs(actual - expected) < 1e-8, `${label}: got ${actual}, expected ${expected}`);
}

test("lateral_targets follow the rear-axle trajectory and report rate clipping", { skip: !cli || !nativeCore }, async t => {
  const speed = 10;
  const frames = await replay(t, scenario(50), { lateral: true }, tick => tick === 1
    ? { arrivals: [arrival("ego", "main", 50, speed)] }
    : { lateral_targets: [{ agent_id: "ego", offset_m: tick <= 35 ? 1 : 0 }] });
  const initial = agent(frames[0], "ego");
  const kin = nativeCore.createRearAxleKinematics("car", 4.63, 1.78, 0.47, Float64Array.of(0, 0, 900, 0));
  let state = kin.place(initial.s_m, 0);
  let sawClip = false;
  for (const frame of frames.slice(1)) {
    const row = agent(frame, "ego");
    const applied = frame.applied_actions.ego;
    const target = frame.observation.tick <= 35 ? 1 : 0;
    const desiredHeading = Math.atan2(Math.max(-1, Math.min(1, 1.1 * (target - state[5]))), speed);
    const curvature = 4 * (desiredHeading - state[6]) / speed;
    state = kin.step(state, speed, curvature, 1, dt);
    close(row.s_m, state[7], "station");
    close(row.position_m[1], state[8], "position");
    close(row.lateral_offset_m, state[8], "offset");
    close(row.yaw_rad, state[2], "heading");
    close(applied.requested_lateral_offset_m, target, "requested offset");
    close(applied.lateral_offset_m, state[8], "applied offset");
    sawClip ||= applied.lateral_rate_limited;
    assert.equal(row.physics_state, undefined);
  }
  assert(sawClip);
});

const accel = (frame, id) => frame.applied_actions[id]?.acceleration_mps2 ?? 0;
const contacts = frames => frames.flatMap(frame => frame.events.filter(event =>
  event.type === "contact" || event.counts_as_collision));
const fixedReaction = {
  reaction_time_median_s: 0.4, reaction_time_log_sigma: 0,
  brake_jerk_center_mps3: 8, brake_jerk_half_width_mps3: 0,
};

for (const [cell, lead, follower] of [["E3", "ego", "rear"], ["L3", "lead", "ego"]]) {
  test(`${cell}: scripted hard brake, follower perception delay and jerk ramp`, { skip: !cli }, async t => {
    const brakeTick = 40;
    const frames = await replay(t, scenario(150), {
      reaction: true, jerk: true, params: { ...fixedReaction, max_decel_override_mps2: { [lead]: 6 } },
    }, tick => ({
      ...(tick === 1 && { arrivals: [arrival(lead, "main", 170, 20)] }),
      ...(tick === 2 && { arrivals: [arrival(follower, "main", 125, 20), arrival("other", "adjacent", 125, 20)] }),
      ...(tick >= brakeTick && tick < brakeTick + 38 && {
        accelerations: [{ agent_id: lead, acceleration_mps2: -6 }],
      }),
    }));
    const started = frames.find(frame => accel(frame, follower) < -1e-7);
    assert(started, "follower brakes");
    assert.equal(started.observation.tick, brakeTick + 4);
    assert.equal(started.applied_actions[follower].longitudinal_path, "scalar");
    close(accel(started, follower), -0.4, "integrated first jerk step");
    assert.equal(started.applied_actions.other.longitudinal_path, undefined);
    close(accel(frames[brakeTick - 1], lead), -6, "scripted deceleration");
    const deceleration = frames.map(frame => Math.max(0, -accel(frame, follower)));
    const peak = Math.max(...deceleration);
    assert(peak > 1 && peak <= 4 + 1e-8, `follower peak deceleration ${peak}`);
    assert(deceleration.every((brake, index) => !index || brake - deceleration[index - 1] <= 8 * dt + 1e-8));
    assert.deepEqual(contacts(frames), []);
    t.diagnostic(`delay 4 ticks, scripted 6 m/s², follower peak ${peak.toFixed(3)} m/s², zero collisions`);
  });
}

test("enabled normal flow uses the sampled D54 baseline and R4 loss for a core cut-in", { skip: !cli }, async t => {
  const { targetBrakeScene } = await import("./corridor-lane-change-target-brake-scene.mjs");
  const run = gap => {
    const scene = targetBrakeScene({
      speedMps: 15, sourceGapM: 45, targetGapM: 100, sourceSpeedMps: 8, durationTicks: 110,
    });
    scene.arrivals.push({ ...arrival("target-rear", "tgt", 60 - 4.63 - gap, 15), tick: 2 });
    return replay(t, scene, { reaction: true, jerk: true, params: { ...fixedReaction, unexpected_delay_s: 2 } }, () => ({}));
  };
  const below = await run(37);
  const above = await run(41);
  const allEvents = frames => frames.flatMap(frame => frame.events);
  const blocked = allEvents(below).find(event => event.type === "lane_change_blocked" && event.reason === "target_follower");
  const started = allEvents(above).find(event => event.type === "lane_change_start");
  assert(blocked, "the tight gap must be deferred");
  close(blocked.required_gap_m, 15 * (0.4 + 4 / 8 / 2) + 15 ** 2 / (2 * 4), "D35 follower allowance");
  assert(started && started.decision_source !== "external_policy", "the core starts the ordinary cut-in");
  assert(!allEvents(above).some(event => event.type === "interaction_perceived"), "normal flow has no delayed perception");
  assert.deepEqual(contacts(below), []);
  assert.deepEqual(contacts(above), []);
  t.diagnostic(`D35: required ${blocked.required_gap_m} m, ordinary cut-in at tick ${started.tick}, zero collisions`);
});

test("the scripted car's deceleration override respects road grip and applies only to its ID", { skip: !cli }, async t => {
  const frames = await replay(t, scenario(12), {
    params: { max_decel_override_mps2: { lead: 6 } },
  }, tick => ({
    ...(tick === 1 && { arrivals: [arrival("lead", "main", 150, 18), arrival("other", "adjacent", 150, 18)] }),
    ...(tick === 3 && { physics: { surface_patches: [{
      id: "spill", kind: "oil", min_m: [90, -2, -0.25], max_m: [250, 6, 0.25], grip_scale: 0.5,
    }] } }),
    ...(tick >= 3 && { accelerations: ["lead", "other"].map(id => ({ agent_id: id, acceleration_mps2: -6 })) }),
  }));
  close(accel(frames[3], "lead"), -3, "overridden cap at half grip");
  close(accel(frames[3], "other"), -2, "ordinary cap at half grip");
});

const fixedIntrusion = {
  ...fixedReaction, reaction_time_median_s: 0.1,
  prediction_horizon_center_s: 0.5, prediction_horizon_half_width_s: 0,
  intrusion_speed_center_mps: 0.2, intrusion_speed_half_width_mps: 0,
};
const eventFrames = (frames, type, id) => frames.filter(frame =>
  frame.events.some(event => event.type === type && (id === undefined || event.agent_id === id)));
const edge = row => row.position_m[1] + (Math.abs(Math.cos(row.yaw_rad)) * row.width_m +
  Math.abs(Math.sin(row.yaw_rad)) * row.length_m) / 2;

for (const [offset, detected, threshold] of [[0.3, false], [0.5, true], [1.0, true], [0.5, false, 2]]) {
  const label = threshold ? "with a 2 m/s inward threshold" : "with the 0.2 m/s inward threshold";
  test(`E2: ${offset.toFixed(1)} m excursion ${label}`, { skip: !cli }, async t => {
    const { excursionProfile, excursionVelocity, movingRow } = await import("./g32/scripted-actor.mjs");
    const injection = 12;
    const profile = { ramp_s: 0.5, hold_s: 0.4, back_s: 0.6, offset_m: offset };
    const excursion = excursionProfile(profile), lateralSpeed = excursionVelocity(profile);
    const frames = await replay(t, scenario(60), {
      intrusion: true, reaction: true, params: { ...fixedIntrusion, intrusion_speed_center_mps: threshold ?? 0.2 },
    }, tick => {
      if (tick === 1) return { arrivals: [arrival("ego", "main", 120, 12)] };
      if (tick === 2) return { arrivals: [arrival("rear", "adjacent", 103, 13)] };
      if (tick < injection) return {};
      const time = (tick - injection) * dt;
      const y = excursion(time);
      const vy = lateralSpeed(time);
      const row = movingRow({ id: "ego", x_m: 120 - 4.63 / 2 + (tick - 1) * 1.2, y_m: y, speed_mps: 12, vy_mps: vy });
      return { physics: { moving: [row] } };
    });
    const first = eventFrames(frames, "interaction_intrusion", "rear")[0];
    assert.equal(Boolean(first), detected);
    const brake = frames.find(frame => accel(frame, "rear") < -1e-7);
    assert.equal(Boolean(brake), detected);
    if (first) {
      assert(edge({ ...agent(first, "ego"), width_m: 1.78, length_m: 4.63 }) < 1.75, "detects before crossing");
      assert(brake.observation.tick >= first.observation.tick + 1, "reaction delay follows detection");
    }
    assert.deepEqual(contacts(frames), []);
    t.diagnostic(first ? `detected tick ${first.observation.tick}, braked tick ${brake.observation.tick}` : "no detection or braking");
  });
}

test("R1 tracks longitudinal speed for an in-lane external moving leader", { skip: !cli }, async t => {
  const { movingRow } = await import("./g32/scripted-actor.mjs");
  const frames = await replay(t, scenario(200), { intrusion: true, params: fixedIntrusion }, tick => {
    if (tick === 1) return { arrivals: [arrival("body", "main", 155, 10)] };
    if (tick === 2) return { arrivals: [arrival("ego", "main", 100, 18)] };
    return { physics: { moving: [movingRow({
      id: "body", x_m: 155 - 4.63 / 2 + tick - 1, y_m: 0, speed_mps: 10,
    })] } };
  });
  const finalSpeed = frames.at(-1).applied_actions.ego.speed_mps;
  assert(Math.abs(finalSpeed - 10) < 0.1, `follower speed ${finalSpeed}`);
  t.diagnostic(`follower converged to ${finalSpeed.toFixed(3)} m/s behind the 10 m/s body`);
  assert.equal(eventFrames(frames, "interaction_intrusion", "ego").length, 0);
  assert.deepEqual(contacts(frames), []);
});

test("E1: a tight lateral-target cut-in is detected and braked for before the body crosses", { skip: !cli }, async t => {
  const frames = await replay(t, scenario(110), {
    lateral: true, intrusion: true, reaction: true, jerk: true, params: fixedIntrusion,
  }, tick => ({
    ...(tick === 1 && { arrivals: [arrival("ego", "main", 135, 12)] }),
    ...(tick === 2 && { arrivals: [arrival("rear", "adjacent", 112, 14)] }),
    ...(tick >= 12 && { lateral_targets: [{ agent_id: "ego", offset_m: 3.5 }] }),
  }));
  const noticed = eventFrames(frames, "interaction_intrusion", "rear")[0];
  const crossing = frames.find(frame => edge(agent(frame, "ego")) >= 1.75);
  const brake = frames.find(frame => accel(frame, "rear") < -1e-7);
  assert(noticed && crossing && brake);
  assert(noticed.observation.tick < brake.observation.tick && brake.observation.tick < crossing.observation.tick);
  const gap = agent(noticed, "ego").position_m[0] - agent(noticed, "rear").position_m[0] - 4.63;
  const headway = gap / brake.applied_actions.rear.speed_mps;
  assert(headway >= 0.6 && headway <= 1.5, `cut-in headway ${headway}`);
  assert.deepEqual(contacts(frames), []);
  assert.equal(eventFrames(frames, "lane_change_start", "ego").length, 0);
  t.diagnostic(`headway ${headway.toFixed(2)} s, detected/braked/crossed at ticks ${noticed.observation.tick}/${brake.observation.tick}/${crossing.observation.tick}`);
});

const crate = (lane, x = 260, y = lane === "main" ? 0 : 3.5) => ({
  id: "crate", kind: "debris", physics_state: "settled", position_m: [x, y, 0], yaw_rad: 0,
  length_m: 0.5, width_m: 0.5, height_m: 0.5,
});

test("K4: insufficient braking distance permits a sidestep within the lane", { skip: !cli }, async t => {
  const frames = await replay(t, scenario(100), {
    intrusion: true, jerk: true, sidestep: true,
    params: { ...fixedIntrusion, sidestep_probability_center: 1, sidestep_probability_half_width: 0 },
  }, tick => ({
    ...(tick === 1 && { arrivals: [arrival("ego", "main", 150, 8)] }),
    ...(tick === 10 && { physics: { objects: [crate("main", 165, 0.9)] } }),
  }));
  assert(eventFrames(frames, "interaction_sidestep", "ego").length > 0);
  const steered = frames.map(frame => agent(frame, "ego")).filter(row => row.lateral_offset_m !== undefined);
  assert(Math.min(...steered.map(row => row.lateral_offset_m)) < -0.19);
  for (const row of steered) {
    assert(edge(row) <= 1.75 && row.position_m[1] - (edge(row) - row.position_m[1]) >= -1.75);
  }
  assert.deepEqual(contacts(frames), []);
});

for (const [cells, lane, faulty] of [
  ["E4/L4", "main", "lead"], ["S4", "adjacent", "lead"], ["R4", "main", "rear"],
  ["E6/L6", "main", null], ["S6", "adjacent", null],
]) {
  test(`K5 ${cells}: the obstructed queue stops while unaffected cars continue`, { skip: !cli }, async t => {
    const follower = faulty === "rear" ? "tail" : "rear";
    const unaffected = faulty === "rear" ? ["lead", "other"] : ["other"];
    const frames = await replay(t, scenario(210), {
      reaction: true, jerk: true, intrusion: true, sidestep: true, params: fixedIntrusion,
    }, tick => ({
      ...(tick === 1 && { arrivals: [arrival("lead", lane, 182, 12)] }),
      ...(tick === 2 && { arrivals: [arrival("rear", lane, 130, 12),
        arrival("other", lane === "main" ? "adjacent" : "main", 130, 12)] }),
      ...(tick === 3 && faulty === "rear" && { arrivals: [arrival("tail", lane, 75, 12)] }),
      ...(tick === 35 && (faulty ? { vehicle_failures: [{ agent_id: faulty, max_speed_mps: 0 }] }
        : { physics: { objects: [crate(lane)] } })),
    }));
    assert(frames.some(frame => Math.hypot(...(agent(frame, follower)?.velocity_mps ?? [12])) < 0.01));
    assert(unaffected.every(id => frames.every(frame => accel(frame, id) >= -1e-8)));
    assert.deepEqual(contacts(frames), []);
    assert.equal(eventFrames(frames, "lane_change_start").length, 0);
  });
}

test("K5: a marked lane-change zone still permits a stopped-queue bypass", { skip: !cli }, async t => {
  const scene = scenario(180, {
    destination_groups: [{ id: "through", lane_ids: ["main", "adjacent"] }],
    lane_change_zones: [{ id: "marked-bypass", source_lane_id: "main", target_lane_id: "adjacent",
      source_s_m: [70, 235], target_s_m: [70, 235], allowed_types: ["car"], source: "synthetic dashed line",
      trigger: "stopped-queue" }],
    arrivals: [
      { ...arrival("blocker", "main", 245, 0), desired_mps: 2, tick: 1 },
      { ...arrival("ego", "main", 130, 10), destination_group_id: "through", tick: 2 },
    ],
  });
  const frames = await replay(t, scene, { reaction: true, jerk: true, intrusion: true, sidestep: true, params: fixedIntrusion },
    tick => tick === 3 ? { vehicle_failures: [{ agent_id: "blocker", max_speed_mps: 0 }] } : {});
  assert(eventFrames(frames, "lane_change_end", "ego").some(frame =>
    frame.events.some(event => event.target_lane_id === "adjacent" && event.trigger === "stopped-queue")));
  assert.deepEqual(contacts(frames), []);
});

test("K5: congestion routing still detours around a queued branch", { skip: !cli }, async t => {
  const { createRoadIncidentScene } = await import("./corridor-road-incident-demo.mjs");
  const scene = createRoadIncidentScene();
  scene.manifest.duration_ticks = 240;
  Object.assign(scene.manifest.closed_loop, {
    routing: "free-flow-time",
    congestion_routing: { update_interval_s: 0.1, minimum_saving_s: 0.5, cooldown_s: 1, queue_headway_s: 6 },
  });
  const frames = await replay(t, scene, { reaction: true, jerk: true, intrusion: true, sidestep: true, params: fixedIntrusion },
    tick => ({
      ...(tick === 1 && { arrivals: [{ ...arrival("blocker", "span", 30, 0), desired_mps: 8 }] }),
      ...(tick === 2 && { vehicle_failures: [{ agent_id: "blocker", max_speed_mps: 0 }] }),
      ...(tick === 3 && { arrivals: [{ ...arrival("ego", "ramp", 10, 8), end_lane_id: "exit" }] }),
    }));
  assert(eventFrames(frames, "route_changed", "ego").some(frame =>
    frame.events.some(event => event.reason === "congestion" && event.next_lane_id === "bypass")));
  assert(frames.some(frame => agent(frame, "ego")?.lane_id === "bypass"));
  assert.deepEqual(contacts(frames), []);
});

test("a failed lateral-scripted car keeps its physical pose synchronized while slowing", { skip: !cli }, async t => {
  const frames = await replay(t, scenario(70), { lateral: true }, tick => ({
    ...(tick === 1 && { arrivals: [arrival("ego", "main", 120, 10)] }),
    ...(tick >= 2 && { lateral_targets: [{ agent_id: "ego", offset_m: 0.5 }] }),
    ...(tick === 20 && { vehicle_failures: [{ agent_id: "ego", max_speed_mps: 3 }] }),
  }));
  const after = frames.slice(19).map(frame => agent(frame, "ego"));
  assert(after[8].position_m[0] - after[0].position_m[0] > 5, "the car travels while braking");
  assert(after.every((row, index) => !index || row.position_m[0] >= after[index - 1].position_m[0]));
  for (const row of after) close(row.s_m, row.position_m[0], "failed-car station and pose");
  assert.equal(frames[19].applied_actions.ego.reason, "lateral_unavailable");
});

test("R1 keeps physical occupancy on a movement between lanes", { skip: !cli }, async t => {
  const { movingRow } = await import("./g32/scripted-actor.mjs");
  const scene = scenario(110);
  const main = scene.map.lanes[0];
  main.centerline_m[1][0] = 100;
  main.successors = ["out"];
  scene.map.lanes.push({ ...main, id: "out", centerline_m: [[140, 0, 0], [900, 0, 0]], successors: [] });
  scene.map.movements = [{ id: "crossing", incoming_lane_id: "main", outgoing_lane_id: "out",
    path_m: [[100, 0, 0], [140, 0, 0]] }];
  const frames = await replay(t, scene, { intrusion: true, params: fixedIntrusion }, tick => {
    if (tick === 1) return { arrivals: [{ ...arrival("body", "main", 95, 8), end_lane_id: "out" }] };
    return {
      ...(tick === 2 && { arrivals: [{ ...arrival("ego", "main", 75, 12), end_lane_id: "out" }] }),
      physics: { moving: [movingRow({
        id: "body", x_m: 120 + (tick - 2) * 0.1, y_m: 0, speed_mps: 1,
      })] },
    };
  });
  const slowdown = frames.find(frame => accel(frame, "ego") < -1e-7);
  assert(slowdown, "the approaching car brakes for the actor on the movement");
  const gap = agent(slowdown, "body").position_m[0] - agent(slowdown, "ego").position_m[0] - 4.63;
  assert(gap > 5, `braking starts with ${gap} m of bumper clearance`);
  assert.deepEqual(contacts(frames), []);
});

test("a one-tick brake pulse remains pending for the full reaction delay", { skip: !cli }, async t => {
  const frames = await replay(t, scenario(45), { reaction: true, jerk: true, params: fixedReaction }, tick => ({
    ...(tick === 1 && { arrivals: [arrival("lead", "main", 150, 20)] }),
    ...(tick === 2 && { arrivals: [arrival("ego", "main", 126, 20)] }),
    ...(tick === 12 && { accelerations: [{ agent_id: "lead", acceleration_mps2: -4 }] }),
  }));
  const perceived = eventFrames(frames, "interaction_perceived", "ego");
  assert.deepEqual(perceived.map(frame => frame.observation.tick), [16]);
  assert(frames.slice(11, 15).every(frame => accel(frame, "ego") >= -1e-8));
  assert.deepEqual(contacts(frames), []);
});

test("rear-axle steering uses planar travel on a graded lane", { skip: !cli }, async t => {
  const scene = scenario(30);
  scene.map.lanes[0].centerline_m[1][2] = 180;
  const frames = await replay(t, scene, { lateral: true }, tick => tick === 1
    ? { arrivals: [arrival("ego", "main", 50, 10)] }
    : { lateral_targets: [{ agent_id: "ego", offset_m: 0 }] });
  const initial = agent(frames[0], "ego");
  const xPerStation = 1 / Math.hypot(1, 0.2);
  for (const frame of frames.slice(1)) {
    const row = agent(frame, "ego");
    const advance = frame.observation.tick - 1;
    close(row.s_m, initial.s_m + advance, "3D route station");
    close(row.position_m[0], initial.position_m[0] + advance * xPerStation, "planar position");
    close(Math.hypot(...row.velocity_mps), 10, "3D speed");
  }
});
