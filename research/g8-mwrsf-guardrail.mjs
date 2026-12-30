import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { crashPhysicsBlock } from "./crash-physics-specs.mjs";
import { twoLaneScenario } from "./g32/scripted-actor.mjs";

const dtsAttitude = JSON.parse(await readFile(new URL(
  "./fixtures/engine-field-validation/mgssyp-1-dts-attitude.json", import.meta.url), "utf8"));
const measuredPostModes = {
  rwp2: { file: "mwrsf-rwp2-post.json", axis: "strong" },
  sypw1: { file: "mwrsf-sypw-1-post.json", axis: "weak" },
  "biaxial-post": { file: "mwrsf-rwp2-post.json", axis: "strong" },
  "height-post": { file: "mwrsf-rwp2-post.json", axis: "strong" },
  "height-wheel": { file: "mwrsf-rwp2-post.json", axis: "strong" },
  "height-wheel-crack": { file: "mwrsf-rwp2-post.json", axis: "strong" },
  "soil-pivot": { file: "mwrsf-rwp2-post.json", axis: "strong" },
  "soil-pivot-wheel": { file: "mwrsf-rwp2-post.json", axis: "strong" },
  "sypw1-crack": { file: "mwrsf-sypw-1-post.json", axis: "weak" },
};

async function readPostLaw(mode) {
  const input = measuredPostModes[mode];
  if (!input) return null;
  const fixture = JSON.parse(await readFile(new URL(`./fixtures/engine-field-validation/${input.file}`, import.meta.url), "utf8"));
  return {
    test: fixture.test, source: fixture.source, axis: input.axis,
    force_displacement_curve: fixture.force_displacement_in_kip.map(([x, f]) => [x * 0.0254, f * 4448.2216152605]),
    curve_end_fractures: fixture.curve_end_fractures ?? true,
    first_fracture_displacement_m: fixture.first_fracture_displacement_in === undefined ? undefined :
      fixture.first_fracture_displacement_in * 0.0254,
  };
}

// TRP-03-272-13, Figure 25 (vehicle), Figure 32 and §5.3 (impact and response).
const pickupMeasured = {
  impact_speed_kph: 100.2, impact_angle_deg: 24.9, upstream_of_post_15_m: 3.81,
  mass_kg: 2358, length_m: 5.785, width_m: 1.981, height_m: 1.918,
  rail_top_m: 0.787, post_spacing_m: 1.905, posts: 29,
  peak_deflection_m: 1.016, permanent_set_m: 0.768, working_width_m: 1.367,
  parallel_time_s: 0.290, parallel_speed_kph: 46.8 * 1.609344, parallel_heading_deg: 0,
  exit_time_s: 0.652, exit_speed_kph: 60.8, exit_angle_deg: 15.7,
  post_14_connector_release_time_s: 0.066, post_14_first_fracture_time_s: 0.080, post_14_right_front_wheel_time_s: 0.095,
  post_15_fracture_time_s: 0.100, post_15_connector_release_time_s: 0.112,
  post_16_fracture_time_s: 0.118, post_16_connector_release_time_s: 0.144, post_16_undercarriage_time_s: 0.238,
};

// TRP-03-272-13, Figure 27 (vehicle), Table 10 and Figure 49 (response).
const sedanMeasured = {
  impact_speed_kph: 98.9, impact_angle_deg: 25.3, impact_orientation_deg: 24.9, upstream_of_post_15_m: 2.5,
  mass_kg: 1185, length_m: 4.242, width_m: 1.657, height_m: 1.397,
  rail_top_m: 0.813, post_spacing_m: 1.905, posts: 29,
  peak_deflection_m: 0.564, permanent_set_m: 0.413, working_width_m: 1.008, peak_time_s: 0.186,
  parallel_time_s: 0.260, parallel_speed_kph: 66.3, parallel_heading_deg: 0,
  exit_time_s: 0.484, exit_speed_kph: 57.4, exit_angle_deg: 13.6, exit_heading_deg: 9.0,
  post_15_connector_release_time_s: 0.112, post_15_fracture_time_s: 0.136,
  post_16_fracture_time_s: 0.194, post_16_right_front_wheel_time_s: 0.194, post_17_right_front_wheel_time_s: 0.290,
};

const args = process.argv.slice(2);
const caseName = args[0] === "--case" ? args.splice(0, 2)[1] : "MGSSYP-1";
if (!["MGSSYP-1", "MGSSYP-2"].includes(caseName)) throw new Error("Expected --case MGSSYP-1 or --case MGSSYP-2");
const pickup = caseName === "MGSSYP-1";
const measured = pickup ? pickupMeasured : sedanMeasured;
const vehicleId = pickup ? "pickup" : "sedan";
const defaultPostMode = pickup ? null : "fractured-post";
const scenarioId = `mwrsf-${caseName.toLowerCase()}`;
const uniformSedanScenarioId = "mwrsf-mgssyp-2-uniform-posts";

// Use the existing synthetic dynamic-rail coefficients as an unfitted baseline.
const material = { yield_force_n: 18000, crush_stiffness_n_per_m: 30000, unloading_stiffness_n_per_m: 80000 };
const jointStiffness = 60000;
let supportedJointPlasticity;
let supportedJointTension;
const jointOption = args.indexOf("--joint-plasticity");
if (jointOption !== -1) {
  const inputs = args.splice(jointOption, 2)[1]?.split(",").map(value => value.trim() ? Number(value) : NaN);
  const [yield_force_n, post_yield_stiffness_n_per_m] = inputs ?? [];
  if (inputs?.length !== 2 || !Number.isFinite(yield_force_n) || !(yield_force_n > 0) ||
      !(post_yield_stiffness_n_per_m >= 0 && post_yield_stiffness_n_per_m < jointStiffness) || args.includes("--frames")) {
    throw new Error("--joint-plasticity expects positive yield force and post-yield stiffness from zero to below elastic stiffness for a new replay");
  }
  supportedJointPlasticity = { yield_force_n, post_yield_stiffness_n_per_m };
}
const tensionOption = args.indexOf("--joint-tension");
if (tensionOption !== -1) {
  const inputs = args.splice(tensionOption, 2)[1]?.split(",").map(value => value.trim() ? Number(value) : NaN);
  const [stiffness_n_per_m, slack_m, failure_tension_n] = inputs ?? [];
  if (![2, 3].includes(inputs?.length) || !inputs.every(Number.isFinite) || !(stiffness_n_per_m > 0 && slack_m >= 0) ||
      (failure_tension_n !== undefined && !(failure_tension_n > 0)) || args.includes("--frames")) {
    throw new Error("--joint-tension expects positive stiffness, nonnegative slack and optional positive failure tension for a new replay");
  }
  supportedJointTension = { stiffness_n_per_m, slack_m, ...(failure_tension_n !== undefined && { failure_tension_n }) };
}
const dynamics = { mass_kg_per_m: 85 / 8, support_damping_ns_per_m: 750, contact_stiffness_n_per_m: 180000,
  plastic_support: true, follow_contact: true,
  ...(supportedJointPlasticity && { supported_joint_plasticity: supportedJointPlasticity }),
  ...(supportedJointTension && { supported_joint_tension: supportedJointTension }) };
const duration = 300;
const limitTicks = args[0] === "--ticks";
const tickCount = limitTicks ? Number(args.splice(0, 2)[1]) : duration;
if (!Number.isInteger(tickCount) || tickCount < 2 || tickCount > duration) {
  throw new Error("Expected --ticks between 2 and " + duration);
}
const stepNs = 10_000_000;
const railWidth = 0.24;
const railYaw = measured.impact_angle_deg * Math.PI / 180;
const speed = measured.impact_speed_kph / 3.6;
const along = [Math.cos(railYaw), Math.sin(railYaw)];
const outward = [along[1], -along[0]];
const arrivalFront = 60;
const trafficFace = [arrivalFront + 0.30 * speed, -measured.width_m / 2];
const sectionIds = Array.from({ length: measured.posts }, (_, index) => `rail-${index + 1}`);
const sectionSet = new Set(sectionIds);
const tyreWidth = pickup ? 0.245 : 0.175;
const tyreDiameter = pickup ? 0.762 : 14 * 0.0254 + 2 * 0.175 * 0.65;
const track = pickup ? (1.724 + 1.715) / 2 : (1.426 + 1.441) / 2;
const chassis = {
  chassis_width_m: track - tyreWidth, chassis_clearance_m: pickup ? 0.413 : 0.171,
  chassis_front_extension_m: pickup ? 1.022 : 0.832,
};
const frontAxle = pickup ? 1.588 : 0.942;
const wheelbase = pickup ? 3.569 : 2.432;
const rearAxle = wheelbase - frontAxle;
const postDepth = 0.203;
const postLength = 0.152;
const blockoutDepth = 0.305;
const post16Stump = pickup ? 0.305 : 0;
const postEmbedment = pickup ? 1.016 : 0.991;

async function makeScene(postMode = defaultPostMode) {
  const scene = twoLaneScenario({ length_m: 300, lane_width_m: 3.5, step_ns: stepNs, duration_ticks: tickCount });
  const postLaw = await readPostLaw(postMode);
  const soilPivot = postMode === "soil-pivot" || postMode === "soil-pivot-wheel";
  const heightWheel = postMode === "height-wheel" || postMode === "height-wheel-crack" || postMode === "soil-pivot-wheel";
  const heightDependent = postMode === "height-post" || heightWheel || soilPivot;
  const directPostLaw = postMode === "biaxial-post" || heightDependent ? await readPostLaw("sypw1") : null;
  const pairedSuspension = postMode === "paired-suspension";
  const profiledUnderbody = pairedSuspension || postMode === "profiled-underbody";
  const breakableStump = profiledUnderbody || postMode === "breakable-stump";
  const wheelRelease = breakableStump || postMode === "wheel-release" || heightWheel;
  const heave = wheelRelease || postMode === "heave";
  const uniformPosts = postMode === "uniform-posts";
  const fracturedPost = !postLaw && (heave || postMode === "fractured-post");
  const connectors = postLaw !== null || uniformPosts || fracturedPost || postMode === "connectors";
  const sprung = connectors || postMode === "sprung";
  const extended = sprung || postMode === "front-extension";
  const localPostContact = extended || postMode === "contacts";
  const railBottom = postMode ? (pickup ? 2 * 0.632 - measured.rail_top_m : measured.rail_top_m - 0.31) : 0;
  const rails = sectionIds.map((id, index) => {
    const station = measured.upstream_of_post_15_m + (index - 14) * measured.post_spacing_m;
    const position = trafficFace.map((coordinate, axis) => coordinate + station * along[axis] + railWidth / 2 * outward[axis]);
    return {
      id, kind: "guardrail", physics_state: "settled", position_m: [...position, railBottom],
      yaw_rad: railYaw, length_m: measured.post_spacing_m, width_m: railWidth, height_m: measured.rail_top_m - railBottom,
    };
  });
  const crash = crashPhysicsBlock({
    guardrails: Object.fromEntries(rails.map(({ id }) => [id, material])),
    guardrailRuns: [{ section_ids: rails.map(({ id }) => id), joint_stiffness_n_per_m: jointStiffness,
      continuous_profile: true, dynamics: { ...dynamics } }],
  });
  crash.vehicle_mass_kg = { [vehicleId]: measured.mass_kg };
  Object.assign(crash.vehicle_specs.car, {
    a: frontAxle, b: rearAxle, wheelbase, track, ...(pickup && { cg_height: 0.716 }),
  });
  if (postMode) {
    crash.wreck_planar_speed = true;
    Object.assign(crash.guardrail_runs[0].dynamics, { follow_vehicle_surface: true, contact_friction: 0.20 });
    const linePost = (id, index) => [id, {
      ...(postLaw ? {
        force_displacement_curve: postLaw.force_displacement_curve, curve_end_fractures: postLaw.curve_end_fractures,
        ...(postMode === "sypw1-crack" && { first_fracture_displacement_m: postLaw.first_fracture_displacement_m }),
      } : { stiffness_n_per_m: 80000, failure_force_n: connectors ? 32000 : 16000 }),
      ...(connectors && { connector_failure_force_n: 16000 }),
      // Exercise the observed post-first order at post 16 using synthetic strengths.
      ...(fracturedPost && index === 15 && { failure_force_n: 12000, fractured_stiffness_n_per_m: 60000 }),
      ...(localPostContact && { collision_geometry: {
        length_m: postLength, width_m: postDepth, height_m: 1.829 - postEmbedment, base_offset_m: -railBottom,
        lateral_offset_m: railWidth / 2 - blockoutDepth - postDepth / 2, stump_height_m: index === 15 ? post16Stump : 0,
        ...(breakableStump && index === 15 && { stump_failure_work_j: 1600 }),
        ...(directPostLaw && { weak_axis_contact: {
          // Equivalent mass and tyre/post stiffness for sensitivity only. The measured input is the loading curve.
          effective_mass_kg: 18, contact_stiffness_n_per_m: 450000, damping_ns_per_m: 250,
          ...(heightDependent && { reference_height_m: 0.635 }),
          ...((postMode === "height-wheel-crack" || soilPivot) && { first_fracture_displacement_m: directPostLaw.first_fracture_displacement_m }),
          ...(soilPivot && { soil_pivot_depth_m: 2 * postEmbedment / 3 }),
          force_displacement_curve: directPostLaw.force_displacement_curve,
        } }),
      } }),
    }];
    crash.guardrail_posts = Object.fromEntries(sectionIds.map(linePost).slice(2, 27));
    if (localPostContact) {
      const pitch = crash.vehicle_specs.car;
      const axleArmsSquared = frontAxle ** 2 + rearAxle ** 2;
      const axleRate = pitch.pitch_stiffness / axleArmsSquared;
      const axleDamping = pitch.pitch_damping / axleArmsSquared;
      crash.guardrail_vehicle_geometry = { [vehicleId]: {
        wheel_diameter_m: tyreDiameter, wheel_width_m: tyreWidth,
        chassis_width_m: chassis.chassis_width_m, chassis_clearance_m: chassis.chassis_clearance_m,
        // Figure 25 gives the two frame heights. Use them at the axles and extend the same plane through the overhang.
        ...(profiledUnderbody && { chassis_rear_clearance_m: 0.610 }),
        ...(extended && { chassis_front_extension_m: chassis.chassis_front_extension_m }),
        ...(sprung && { chassis_follow_suspension: true }),
        ...(heave && { chassis_axle_suspension: {
          front_stiffness_n_per_m: axleRate, rear_stiffness_n_per_m: axleRate,
          front_damping_ns_per_m: axleDamping, rear_damping_ns_per_m: axleDamping,
          ...(pairedSuspension && { anti_roll_front_share: 0.5 }),
        } }),
        // Synthetic assembly properties for exercising the observed wheel-first mechanism.
        ...(wheelRelease && { wheel_assembly: { mass_kg: 38, separation_work_j: 450,
          ...(heightWheel && { unsprung_vertical: true, spatial_release: true }),
        } }),
        ...(heightWheel && { released_beam_contacts: true }),
      } };
    }
  }
  if (postLaw) crash.guardrail_runs[0].dynamics.event_timed_support_failure = true;
  if (postLaw || (limitTicks && tickCount < duration)) crash.guardrail_runs[0].dynamics.record_contact_start = true;
  scene.manifest.scenario_id = postLaw ? `${scenarioId}-${postMode}` : uniformPosts ? uniformSedanScenarioId : scenarioId;
  scene.manifest.closed_loop.crash_physics = crash;
  scene.actions = Array.from({ length: tickCount }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 ? { arrivals: [{
      id: vehicleId, type: "car", start_lane_id: "main", end_lane_id: "main", entry_front_s_m: arrivalFront,
      desired_mps: speed, entry_speed_mps: speed, length_m: measured.length_m, width_m: measured.width_m, height_m: measured.height_m,
    }] } : { accelerations: [{ agent_id: vehicleId, acceleration_mps2: 0 }] }),
    ...(index === 1 && { physics: { objects: rails } }),
  }));
  return scene;
}

function vehicleSamplesAt(frames, startNs, elapsedS) {
  const targetNs = startNs + elapsedS * 1e9;
  const before = frames.findLast(frame => frame.observation.time_ns <= targetNs)?.observation;
  const after = frames.find(frame => frame.observation.time_ns >= targetNs)?.observation;
  const vehicle = observation => observation?.agents.find(agent => agent.id === vehicleId);
  const a = vehicle(before), b = vehicle(after);
  if (!a || !b) return null;
  const blend = before.time_ns === after.time_ns ? 0 : (targetNs - before.time_ns) / (after.time_ns - before.time_ns);
  return { a, b, blend, bracket_s: [before.time_ns, after.time_ns].map(time => (time - startNs) / 1e9) };
}

const wrapped = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

function pickupAttitudeComparison(frames, startNs) {
  const radiansToDeg = 180 / Math.PI;
  const origin = vehicleSamplesAt(frames, startNs, 0);
  const yawAt = ({ a, b, blend }) => Number.isFinite(a.yaw_rad) && Number.isFinite(b.yaw_rad)
    ? a.yaw_rad + blend * wrapped(b.yaw_rad - a.yaw_rad) : null;
  const originYaw = origin ? yawAt(origin) : null;
  const rows = dtsAttitude.samples.map(([time_s, yaw_deg, pitch_deg, roll_deg]) => {
    const measured_deg = { yaw: yaw_deg, pitch: pitch_deg, roll: roll_deg };
    const sample = vehicleSamplesAt(frames, startNs, time_s);
    const simulated_deg = { yaw: null, pitch: null, roll: null };
    if (sample) {
      const yaw = yawAt(sample);
      if (yaw !== null && originYaw !== null) simulated_deg.yaw = wrapped(yaw - originYaw) * radiansToDeg;
      const { a, b, blend } = sample;
      for (const axis of ["pitch", "roll"]) {
        const key = axis + "_rad";
        if (Number.isFinite(a[key]) && Number.isFinite(b[key])) {
          simulated_deg[axis] = (a[key] + blend * wrapped(b[key] - a[key])) * radiansToDeg;
        }
      }
    }
    return { time_s, bracket_s: sample?.bracket_s ?? null, measured_deg, simulated_deg };
  });
  // Compare magnitudes until the test instrumentation's signed pitch and roll conventions are verified.
  const untilExit = rows.filter(row => row.time_s <= measured.exit_time_s);
  const rms_magnitude_error = Object.fromEntries(["yaw", "pitch", "roll"].map(axis => {
    const matched = untilExit.filter(row => row.simulated_deg[axis] !== null);
    const sum = matched.reduce((total, row) => total +
      (Math.abs(row.simulated_deg[axis]) - Math.abs(row.measured_deg[axis])) ** 2, 0);
    return [axis, { samples: matched.length, degrees: matched.length ? Math.sqrt(sum / matched.length) : null }];
  }));
  return { source: dtsAttitude.source, figure: dtsAttitude.figure, sampling: dtsAttitude.sampling,
    rms_magnitude_error_through_measured_exit: rms_magnitude_error, samples: rows };
}

function vehicleMotionAt(frames, startNs, elapsedS) {
  const sample = vehicleSamplesAt(frames, startNs, elapsedS);
  if (!sample) return null;
  const { a, b, blend, bracket_s } = sample;
  const v1 = a.velocity_mps, v2 = b.velocity_mps;
  if (!v1 || !v2 || ![v1[0], v1[1], v2[0], v2[1]].every(Number.isFinite)) return null;
  const [vx, vy] = v1.slice(0, 2).map((component, axis) => component + blend * (v2[axis] - component));
  const alongSpeed = vx * along[0] + vy * along[1];
  const awaySpeed = -(vx * outward[0] + vy * outward[1]);
  const heading = Number.isFinite(a.yaw_rad) && Number.isFinite(b.yaw_rad) ?
    wrapped(a.yaw_rad + blend * wrapped(b.yaw_rad - a.yaw_rad) - railYaw) * 180 / Math.PI : null;
  return {
    sample_time_s: elapsedS,
    bracket_s,
    speed_kph: Math.hypot(vx, vy) * 3.6,
    trajectory_angle_deg: Math.atan2(awaySpeed, alongSpeed) * 180 / Math.PI,
    heading_angle_deg: heading,
  };
}

function underbodyAtMeasuredImpact(frames, startNs, profile) {
  const elapsed = measured.post_16_undercarriage_time_s;
  const sample = vehicleSamplesAt(frames, startNs, elapsed);
  if (!sample) return null;
  const { a, b, blend } = sample;
  if (![a.yaw_rad, b.yaw_rad, ...(a.position_m ?? []), ...(b.position_m ?? [])].every(Number.isFinite) ||
      a.position_m?.length !== 3 || b.position_m?.length !== 3) return null;
  const [x, y, z] = a.position_m.map((value, i) => value + blend * (b.position_m[i] - value));
  const heading = a.yaw_rad + blend * wrapped(b.yaw_rad - a.yaw_rad);
  const poseAt = key => Number.isFinite(a[key]) && Number.isFinite(b[key]) ? a[key] + blend * (b[key] - a[key]) : null;
  const forward = [Math.cos(heading), Math.sin(heading)];
  const side = [-forward[1], forward[0]];
  const station = measured.upstream_of_post_15_m + measured.post_spacing_m;
  const post = trafficFace.map((value, i) => value + station * along[i] + (blockoutDepth + postDepth / 2) * outward[i]);
  const dot = (u, v) => u[0] * v[0] + u[1] * v[1];
  const gap = extension => {
    const middle = (frontAxle + extension - rearAxle) / 2;
    const relative = [post[0] - x - middle * forward[0], post[1] - y - middle * forward[1]];
    return Math.max(...[forward, side, along, outward].map(axis => Math.abs(dot(relative, axis)) -
      (frontAxle + rearAxle + extension) / 2 * Math.abs(dot(forward, axis)) -
      chassis.chassis_width_m / 2 * Math.abs(dot(side, axis)) -
      postLength / 2 * Math.abs(dot(along, axis)) - postDepth / 2 * Math.abs(dot(outward, axis))));
  };
  const rearClearance = profile?.chassis_rear_clearance_m;
  const frontClearance = profile?.chassis_clearance_m ?? chassis.chassis_clearance_m;
  const profiled = Number.isFinite(rearClearance);
  const floorSlope = profiled ? (frontClearance - rearClearance) / (frontAxle + rearAxle) : 0;
  return {
    sample_time_s: elapsed, section: "rail-16", bracket_s: sample.bracket_s,
    axle_span_horizontal_gap_m: gap(0),
    front_extension_horizontal_gap_m: gap(chassis.chassis_front_extension_m),
    upright_vertical_gap_m: z + frontClearance - post16Stump,
    ...(profiled && { chassis_clearance_at_axles_m: [frontClearance, rearClearance],
      chassis_clearance_at_ends_m: [frontClearance + floorSlope * (profile.chassis_front_extension_m ?? 0),
        rearClearance - floorSlope * (profile.chassis_rear_extension_m ?? 0)] }),
    ...(poseAt("suspension_heave_m") !== null && { sampled_heave_m: poseAt("suspension_heave_m") }),
    sampled_pitch_rad: poseAt("pitch_rad"), sampled_roll_rad: poseAt("roll_rad"),
  };
}

function comparePostTimeline(simulated, postContacts, startNs, firstFractureMode) {
  const firstTime = rows => rows.reduce((earliest, row) => {
    if (!Number.isFinite(row.time_s) || row.time_s < 0) return earliest;
    return earliest === null ? row.time_s : Math.min(earliest, row.time_s);
  }, null);
  const postTime = (rows, section) => firstTime(rows.filter(row => row.section === section));
  const matchingContacts = (section, vehiclePart) => postContacts.filter(row =>
    row.agent_ids.includes(section) && row.contact_parts?.[1] === vehiclePart).map(row => ({
    post_part: row.contact_parts[0], time_s: (row.contact_time_ns - startNs) / 1e9, guardrail_post_contact: row.guardrail_post_contact,
  }));
  const comparison = (measured_s, simulated_s) => ({
    measured_s, simulated_s, simulated_minus_measured_s: simulated_s === null ? null : simulated_s - measured_s,
  });
  const milestones = times => Object.fromEntries(Object.entries(times).map(([key, value]) => [key, comparison(measured[key], value)]));
  if (!pickup) {
    const post15Release = postTime(simulated.connector_failures, "rail-15");
    const post15Fracture = postTime(simulated.post_failures, "rail-15");
    return {
      source: "https://rosap.ntl.bts.gov/view/dot/26471/dot_26471_DS1.pdf#page=84",
      milestones: milestones({
        post_15_connector_release_time_s: post15Release,
        post_15_fracture_time_s: post15Fracture,
        post_16_fracture_time_s: postTime(simulated.post_failures, "rail-16"),
        post_16_right_front_wheel_time_s: firstTime(matchingContacts("rail-16", "front_right_wheel")),
        post_17_right_front_wheel_time_s: firstTime(matchingContacts("rail-17", "front_right_wheel")),
      }),
      intervals: {
        post_15_connector_release_to_fracture: comparison(measured.post_15_fracture_time_s - measured.post_15_connector_release_time_s,
          post15Release === null || post15Fracture === null ? null : post15Fracture - post15Release),
      },
    };
  }
  const post14WheelTimes = matchingContacts("rail-14", "front_right_wheel").flatMap(row => {
    const pulse = row.guardrail_post_contact;
    if (!pulse) return [row.time_s];
    return pulse.wheel_separation_work_j > 0 ? [row.time_s + pulse.duration_s] : [];
  });
  const post16Fracture = postTime(simulated.post_failures, "rail-16");
  // Rigid stump contacts retain the post tag in native replays.
  const stumpContacts = matchingContacts("rail-16", "underbody").filter(row => row.post_part === "stump" ||
    (row.post_part === "post" && post16Fracture !== null && row.time_s >= post16Fracture));
  const simulatedTimes = {
    post_14_connector_release_time_s: postTime(simulated.connector_failures, "rail-14"),
    post_14_first_fracture_time_s: postTime(firstFractureMode ? simulated.post_cracks : simulated.post_failures, "rail-14"),
    post_14_right_front_wheel_time_s: firstTime(simulated.wheel_assembly_releases.filter(row =>
      row.part === "front_right_wheel" && post14WheelTimes.some(time => Math.abs(time - row.time_s) <= 1.5e-9))),
    post_15_fracture_time_s: postTime(simulated.post_failures, "rail-15"),
    post_15_connector_release_time_s: postTime(simulated.connector_failures, "rail-15"),
    post_16_fracture_time_s: post16Fracture,
    post_16_connector_release_time_s: postTime(simulated.connector_failures, "rail-16"),
    post_16_undercarriage_time_s: firstTime(stumpContacts),
  };
  const interval = (from, to) => comparison(measured[to] - measured[from],
    simulatedTimes[from] === null || simulatedTimes[to] === null ? null : simulatedTimes[to] - simulatedTimes[from]);
  return {
    source: "https://mwrsf.unl.edu/researchhub/files/Report282/TRP-03-272-13.pdf#page=58",
    ...(firstFractureMode && { post_14_fracture_stage: "first_crack" }),
    milestones: milestones(simulatedTimes),
    intervals: {
      post_14_connector_release_to_fracture: interval("post_14_connector_release_time_s", "post_14_first_fracture_time_s"),
      post_14_fracture_to_wheel_release: interval("post_14_first_fracture_time_s", "post_14_right_front_wheel_time_s"),
      post_15_fracture_to_connector_release: interval("post_15_fracture_time_s", "post_15_connector_release_time_s"),
      post_16_fracture_to_connector_release: interval("post_16_fracture_time_s", "post_16_connector_release_time_s"),
      post_16_connector_release_to_stump_strike: interval("post_16_connector_release_time_s", "post_16_undercarriage_time_s"),
    },
  };
}

function sedanMidspanDeflection(frames, startNs, shortWindow) {
  // The field measurements use the rail seam between the two post centers.
  const samples = frames.flatMap(({ observation }) => {
    const rails = observation.physics_objects ?? [];
    const left = rails.find(rail => rail.id === "rail-15");
    const right = rails.find(rail => rail.id === "rail-16");
    if (!left?.guardrail_profile?.joined[1] || !right?.guardrail_profile?.joined[0]) return [];
    const edges = left.guardrail_profile.stations_m.at(-1);
    if (!edges?.length) return [];
    const position = edges.reduce((sum, [x, y]) => sum + x * outward[0] + y * outward[1], 0) / edges.length;
    return [{ time_s: (observation.time_ns - startNs) / 1e9, position,
      settled: left.physics_state === "settled" && right.physics_state === "settled" }];
  });
  const origin = samples.find(sample => sample.time_s <= 0);
  const moving = samples.filter(sample => sample.time_s >= 0);
  if (!origin || !moving.length) return null;
  const peak = moving.reduce((a, b) => a.position >= b.position ? a : b);
  const final = moving.at(-1);
  const permanent = !shortWindow && final.time_s === (frames.at(-1).observation.time_ns - startNs) / 1e9 && final.settled
    ? final.position - origin.position : null;
  return {
    peak_deflection_m: Math.max(0, peak.position - origin.position), peak_sample_time_s: peak.time_s,
    permanent_set_m: permanent,
  };
}

function provisionalImpact(frames) {
  const firstMoving = frames.findIndex(({ observation }) => (observation.physics_objects ?? []).some(rail =>
    sectionSet.has(rail.id) && Math.abs(rail.guardrail_deflection_m ?? 0) > 1e-7));
  if (firstMoving < 1) throw new Error(caseName + " short replay does not bracket the first rail displacement");
  const ends = [frames[firstMoving - 1], frames[firstMoving]].map(frame => frame.observation.time_ns);
  return { startNs: (ends[0] + ends[1]) / 2,
    onset: { source: "first_observed_rail_deflection", bracket_ns: ends } };
}

function compare(frames, profile, shortWindow, firstFractureMode) {
  const events = frames.flatMap(frame => frame.events);
  const allContacts = events.filter(event => event.type === "contact" &&
    event.agent_ids.includes(vehicleId) && event.agent_ids.some(id => sectionSet.has(id)));
  const contacts = allContacts.filter(event => event.source !== "guardrail_post");
  const pulses = contacts.filter(event => event.guardrail_deflection?.model === "dynamic");
  if (!pulses.length && !shortWindow) throw new Error(`${caseName} baseline produced no dynamic guardrail contact (${contacts.length} contacts)`);
  const lastPulse = pulses.reduce((a, b) => !a || a.contact_time_ns < b.contact_time_ns ? b : a, null);
  const contactOnset = row => row.contact_time_ns - (row.guardrail_deflection?.duration_s ?? 0) * 1e9;
  const first = contacts.reduce((a, b) => !a || contactOnset(b) < contactOnset(a) ? b : a, null);
  const recordedStart = events.filter(row => row.type === "guardrail_contact_start" && row.agent_id === vehicleId &&
    sectionSet.has(row.object_id) && Number.isFinite(row.contact_time_ns))
    .reduce((a, b) => !a || b.contact_time_ns < a.contact_time_ns ? b : a, null);
  const nativeStart = recordedStart && (!pulses.length || recordedStart.contact_time_ns <= contactOnset(first) + 1) ? recordedStart : null;
  const provisional = shortWindow && !pulses.length && !nativeStart ? provisionalImpact(frames) : null;
  const startNs = nativeStart?.contact_time_ns ?? provisional?.startNs ?? contactOnset(first);
  const targetNs = startNs + measured.exit_time_s * 1e9;
  const parallel = vehicleMotionAt(frames, startNs, measured.parallel_time_s);
  const exit = vehicleMotionAt(frames, startNs, measured.exit_time_s);
  if (!exit && !shortWindow) throw new Error(`${caseName} replay does not bracket the measured exit time with vehicle velocities`);
  const rails = observation => (observation.physics_objects ?? []).filter(rail => sectionSet.has(rail.id));
  const framesRail = frames.flatMap(frame => rails(frame.observation));
  const lastRails = rails(frames.at(-1).observation);
  const lastContactTimeNs = Math.max(...contacts.map(event => event.contact_time_ns));
  const lastObservedNs = frames.at(-1).observation.time_ns;
  const measurementEndNs = shortWindow ? lastObservedNs : Math.max(targetNs, lastContactTimeNs);
  // The observed deflection is positive toward the rail's left, which is the traffic side in this layout.
  const deflection = rail => -(rail.guardrail_deflection_m ?? 0);
  let railEnvelopeWidth = 0;
  for (const { observation } of frames) {
    if (observation.time_ns < startNs || observation.time_ns > measurementEndNs) continue;
    for (const rail of rails(observation)) {
      for (const station of rail.guardrail_profile?.stations_m ?? []) {
        for (const edge of station) {
          railEnvelopeWidth = Math.max(railEnvelopeWidth, (edge[0] - trafficFace[0]) * outward[0] + (edge[1] - trafficFace[1]) * outward[1]);
        }
      }
    }
  }
  const installationWidths = pulses.map(row => row.guardrail_deflection.installation_working_width_m);
  const springLosses = pulses.map(row => row.guardrail_deflection.spring_energy_dissipated_j);
  const tangentImpulses = pulses.map(row => row.tangent_impulse_ns);
  const contactLosses = pulses.map(row => row.dissipated_energy_j);
  const wheelReleases = events.filter(row => row.type === "physics_object_spawned" &&
    row.kind === "detached_component" && row.source_agent_id === vehicleId && Number.isFinite(row.release_time_ns));
  const looseWheels = new Set(wheelReleases.map(row => row.object_id));
  const postContacts = events.filter(row => row.type === "contact" && row.source === "guardrail_post" &&
    row.agent_ids.some(id => sectionSet.has(id)) &&
    (row.agent_ids.includes(vehicleId) || row.agent_ids.some(id => looseWheels.has(id))));
  const simulated = {
    impact_speed_kph: provisional ? vehicleMotionAt(frames, startNs, 0)?.speed_kph ?? null :
      (nativeStart ?? first).relative_speed_mps * 3.6,
    ...(shortWindow && { observation_window: {
      onset: provisional?.onset ?? { source: nativeStart ? "native_guardrail_contact_start" : "contact_event",
        bracket_ns: [startNs, startNs] },
      end_s: (lastObservedNs - startNs) / 1e9,
    } }),
    peak_deflection_m: Math.max(0, ...framesRail.map(deflection),
      ...pulses.map(row => row.guardrail_deflection.installation_peak_deflection_m ?? 0)),
    permanent_set_m: !shortWindow && lastRails.length === measured.posts && lastRails.every(rail =>
      rail.physics_state === "settled" && Number.isFinite(rail.guardrail_deflection_m)) ? Math.max(0, ...lastRails.map(deflection)) : null,
    working_width_m: !shortWindow && installationWidths.every(Number.isFinite) ? Math.max(railEnvelopeWidth, ...installationWidths) : null,
    contact_working_width_m: pulses.length ? Math.max(...pulses.map(row => row.guardrail_deflection.working_width_m)) : null,
    working_width_window_end_s: (measurementEndNs - startNs) / 1e9,
    sample_time_s: measured.exit_time_s,
    exit_velocity_sample_bracket_s: exit?.bracket_s ?? null,
    speed_at_measured_exit_kph: exit?.speed_kph ?? null,
    angle_at_measured_exit_deg: exit?.trajectory_angle_deg ?? null,
    ...(!pickup && { heading_at_measured_exit_deg: exit?.heading_angle_deg ?? null }),
    motion_at_measured_parallel_time: parallel,
    ...(pickup && { dts_attitude: pickupAttitudeComparison(frames, startNs),
      underbody_at_measured_post_16_impact: underbodyAtMeasuredImpact(frames, startNs, profile) }),
    ...(!pickup && { post_15_to_16_midspan: sedanMidspanDeflection(frames, startNs, shortWindow) }),
    last_guardrail_contact_s: contacts.length ? (lastContactTimeNs - startNs) / 1e9 : null,
    last_dynamic_pulse_end_reason: lastPulse?.guardrail_deflection.end_reason ?? null,
    dynamic_pulse_spring_energy_dissipated_j: springLosses.length && springLosses.every(Number.isFinite) ? springLosses.reduce((sum, value) => sum + value, 0) : null,
    sum_absolute_pulse_tangent_impulse_ns: tangentImpulses.length && tangentImpulses.every(Number.isFinite)
      ? tangentImpulses.reduce((sum, value) => sum + Math.abs(value), 0) : null,
    dynamic_pulse_dissipated_energy_j: contactLosses.length && contactLosses.every(Number.isFinite)
      ? contactLosses.reduce((sum, value) => sum + value, 0) : null,
    local_post_contacts: postContacts.map(row => ({
      section: row.agent_ids.find(id => sectionSet.has(id)), part: row.contact_parts?.[1] ?? null,
      time_s: (row.contact_time_ns - startNs) / 1e9, impulse_ns: row.normal_impulse_ns,
      ...(row.contact_parts?.[1] === "loose_wheel" && { loose_wheel_id: row.agent_ids.find(id => looseWheels.has(id)) }),
      ...(row.normal_xyz && { normal_xyz: row.normal_xyz }),
      ...(row.guardrail_post_contact && { duration_s: row.guardrail_post_contact.duration_s,
        direct_peak_deflection_m: row.guardrail_post_contact.peak_deflection_m,
        ...(Number.isFinite(row.guardrail_post_contact.contact_height_m) && {
          contact_height_m: row.guardrail_post_contact.contact_height_m,
          reference_height_m: row.guardrail_post_contact.reference_height_m,
        }),
        ...(Number.isFinite(row.guardrail_post_contact.wheel_separation_work_j) && {
          wheel_separation_work_j: row.guardrail_post_contact.wheel_separation_work_j,
        }) }),
      ...(row.contact_parts?.[0] === "stump" && { stump_failure_work_j: row.breakaway_work_j }),
    })),
    chassis_road_impacts: events.filter(row => row.type === "vehicle_ground_contact" && row.agent_id === vehicleId)
      .map(row => ({
        time_s: (row.contact_time_ns - startNs) / 1e9, position_m: row.position_m, normal_impulse_ns: row.normal_impulse_ns,
        tangent_impulse_ns: row.tangent_impulse_ns, dissipated_energy_j: row.dissipated_energy_j,
      })),
    wheel_assembly_releases: wheelReleases.map(row => ({
      object_id: row.object_id, part: row.source_component_id, mass_kg: row.mass_kg,
      time_s: (row.release_time_ns - startNs) / 1e9,
    })),
    connector_failures: events.filter(row => row.type === "guardrail_post_connector_failed" &&
      sectionSet.has(row.object_id) && Number.isFinite(row.failure_time_ns)).map(row => ({
      section: row.object_id, time_s: (row.failure_time_ns - startNs) / 1e9,
    })),
    post_failures: events.filter(row => row.type === "guardrail_post_failed" && sectionSet.has(row.object_id) &&
      Number.isFinite(row.failure_time_ns)).map(row => ({
      section: row.object_id, time_s: (row.failure_time_ns - startNs) / 1e9,
    })),
    ...(firstFractureMode && { post_cracks: events.filter(row => row.type === "guardrail_post_cracked" &&
      sectionSet.has(row.object_id) && Number.isFinite(row.crack_time_ns)).map(row => ({
      section: row.object_id, time_s: (row.crack_time_ns - startNs) / 1e9, axis: row.post_crack_axis,
      deflection_m: row.post_deflection_m, force_n: row.post_force_n,
    })) }),
    contacts: contacts.length,
    dynamic_pulses: pulses.length,
  };
  const simulatedMinusMeasured = {
    peak_deflection_m: shortWindow ? null : simulated.peak_deflection_m - measured.peak_deflection_m,
    permanent_set_m: simulated.permanent_set_m === null ? null : simulated.permanent_set_m - measured.permanent_set_m,
    working_width_m: simulated.working_width_m === null ? null : simulated.working_width_m - measured.working_width_m,
    speed_at_measured_exit_kph: exit ? exit.speed_kph - measured.exit_speed_kph : null,
    angle_at_measured_exit_deg: exit ? exit.trajectory_angle_deg - measured.exit_angle_deg : null,
    ...(!pickup && { heading_at_measured_exit_deg: Number.isFinite(exit?.heading_angle_deg) ?
      exit.heading_angle_deg - measured.exit_heading_deg : null }),
    speed_at_measured_parallel_time_kph: parallel ? parallel.speed_kph - measured.parallel_speed_kph : null,
    heading_at_measured_parallel_time_deg: Number.isFinite(parallel?.heading_angle_deg) ?
      parallel.heading_angle_deg - measured.parallel_heading_deg : null,
  };
  if (!shortWindow && simulated.post_15_to_16_midspan) {
    const midspan = simulated.post_15_to_16_midspan;
    simulatedMinusMeasured.post_15_to_16_midspan = {
      peak_deflection_m: midspan.peak_deflection_m - measured.peak_deflection_m,
      peak_sample_time_s: midspan.peak_sample_time_s - measured.peak_time_s,
      permanent_set_m: midspan.permanent_set_m === null ? null : midspan.permanent_set_m - measured.permanent_set_m,
    };
  }
  return { case: caseName, role: pickup ? "unfitted development comparison" : "independent unfitted comparison", measured, simulated,
    simulated_minus_measured: simulatedMinusMeasured, post_timeline: comparePostTimeline(simulated, postContacts, startNs, firstFractureMode) };
}

const cli = process.env.JUNCTION_CORE_CLI;
const compareJsonl = async jsonl => {
  const rows = jsonl.trim().split("\n").map(line => JSON.parse(line));
  const frames = rows.filter(row => row.type === "frame" && (!limitTicks || row.observation.tick <= tickCount));
  const manifest = rows[0]?.manifest;
  const replayId = manifest?.scenario_id;
  const uniformSedan = replayId === uniformSedanScenarioId;
  const replayCase = /^mwrsf-(mgssyp-[12])(?:-([a-z0-9-]+))?$/.exec(replayId);
  if (replayCase && replayCase[1].toUpperCase() !== caseName) {
    throw new Error(`Expected a ${caseName} replay, received ${replayId}`);
  }
  const config = manifest?.closed_loop?.crash_physics;
  const profile = config?.guardrail_vehicle_geometry?.[vehicleId];
  const firstFractureMode = Object.values(config?.guardrail_posts ?? {}).some(post =>
    Number.isFinite(post.first_fracture_displacement_m) ||
    Number.isFinite(post.collision_geometry?.weak_axis_contact?.first_fracture_displacement_m));
  const shortWindow = tickCount < duration || (Number.isInteger(manifest?.duration_ticks) && manifest.duration_ticks < duration);
  const report = compare(frames, profile, shortWindow, firstFractureMode);
  if (uniformSedan) report.role = "unfitted uniform post support sensitivity";
  const jointLaw = config?.guardrail_runs?.[0]?.dynamics?.supported_joint_plasticity;
  if (jointLaw) {
    const work = new Map();
    let maximumOffset = 0;
    for (const { observation } of frames) {
      for (const rail of observation.physics_objects ?? []) {
        const joint = rail.guardrail_next_joint_plastic;
        if (!joint || !sectionSet.has(rail.id)) continue;
        work.set(rail.id, Math.max(work.get(rail.id) ?? 0, joint.plastic_work_j));
        maximumOffset = Math.max(maximumOffset, Math.abs(joint.permanent_offset_m));
      }
    }
    report.supported_joint_model = { ...jointLaw, maximum_sampled_offset_m: maximumOffset,
      observed_plastic_work_j: [...work.values()].reduce((sum, value) => sum + value, 0) };
  }
  const tensionLaw = config?.guardrail_runs?.[0]?.dynamics?.supported_joint_tension;
  if (tensionLaw) {
    let peakTension = 0, peakExtension = 0;
    for (const { observation } of frames) {
      for (const rail of observation.physics_objects ?? []) {
        const joint = rail.guardrail_next_joint_tension;
        if (!joint || !sectionSet.has(rail.id)) continue;
        peakTension = Math.max(peakTension, joint.tension_n);
        peakExtension = Math.max(peakExtension, joint.extension_m);
      }
    }
    report.supported_joint_tension = { ...tensionLaw, peak_sampled_tension_n: peakTension, peak_sampled_extension_m: peakExtension };
  }
  const postLaw = await readPostLaw(replayCase?.[2]);
  if (postLaw) {
    const post = config?.guardrail_posts?.["rail-15"];
    if (!post?.force_displacement_curve) throw new Error(`Expected a measured post curve in ${replayId}`);
    let peakUnfracturedDisplacement = null;
    for (const { observation } of frames) {
      for (const rail of observation.physics_objects ?? []) {
        const state = rail.guardrail_post;
        if (sectionSet.has(rail.id) && !state?.failed && !state?.weak_axis_cracked && !state?.strong_axis_cracked &&
            Number.isFinite(state?.peak_deflection_m)) {
          peakUnfracturedDisplacement = Math.max(peakUnfracturedDisplacement ?? 0, state.peak_deflection_m);
        }
      }
    }
    report.role = postLaw.axis === "strong" ? "unfitted component-curve sensitivity" : "unfitted cross-axis sensitivity";
    report.post_model = {
      component_test: postLaw.test, source: postLaw.source, loading_axis: postLaw.axis,
      curve_end_fractures: post.curve_end_fractures ?? true,
      curve_max_deflection_m: post.force_displacement_curve.at(-1)[0],
      ...(Number.isFinite(post.first_fracture_displacement_m) && {
        first_fracture_displacement_m: post.first_fracture_displacement_m,
      }),
      observed_peak_unfractured_post_deflection_m: peakUnfracturedDisplacement,
      independent_post_contacts: Object.values(config.guardrail_posts).some(spec => spec.collision_geometry),
      synthetic_connector_failure_force_n: post.connector_failure_force_n ?? null,
      event_timed_support_failure: config.guardrail_runs?.[0]?.dynamics?.event_timed_support_failure === true,
    };
    const direct = post.collision_geometry?.weak_axis_contact;
    if (direct) {
      const source = await readPostLaw("sypw1");
      report.post_model.weak_axis_contact = {
        component_test: source.test, source: source.source, effective_mass_kg: direct.effective_mass_kg,
        contact_stiffness_n_per_m: direct.contact_stiffness_n_per_m, damping_ns_per_m: direct.damping_ns_per_m,
        ...(Number.isFinite(direct.reference_height_m) && { reference_height_m: direct.reference_height_m }),
        ...(Number.isFinite(direct.soil_pivot_depth_m) && { soil_pivot_depth_m: direct.soil_pivot_depth_m }),
        ...(Number.isFinite(direct.first_fracture_displacement_m) && {
          first_fracture_displacement_m: direct.first_fracture_displacement_m,
        }),
      };
    }
    const wheelAssembly = config.guardrail_vehicle_geometry?.[vehicleId]?.wheel_assembly;
    if (wheelAssembly) report.post_model.wheel_assembly = wheelAssembly;
  }
  console.log(JSON.stringify(report, null, 2));
};
const postModes = ["supports", "contacts", "front-extension", "sprung", "connectors", "fractured-post", "heave",
  ...Object.keys(measuredPostModes).filter(mode => pickup || (!mode.startsWith("height-wheel") && mode !== "soil-pivot-wheel"))];
if (pickup) postModes.push("wheel-release", "breakable-stump", "profiled-underbody", "paired-suspension");
else postModes.push("uniform-posts");
if (args[0] === "--package" && (args.length === 2 || (args.length === 4 && args[2] === "--posts" && postModes.includes(args[3])))) {
  console.log(await writeCorridorPackage(await makeScene(args[3]), args[1]));
  process.exit(0);
}
if (args.length === 2 && args[0] === "--frames") {
  await compareJsonl(await readFile(args[1], "utf8"));
  process.exit(0);
}
if (args.length !== 0 || !cli) {
  throw new Error(`Set JUNCTION_CORE_CLI, or pass [--case MGSSYP-1|MGSSYP-2] [--ticks N] --package <new-directory> [--posts ${postModes.join("|")}] [--joint-plasticity <yield-force,loading-stiffness>] [--joint-tension <stiffness,slack[,failure-tension]>] or --frames <replay.jsonl>`);
}
const temporary = await mkdtemp(join(tmpdir(), `junction-${scenarioId}-`));
try {
  const directory = join(temporary, "case");
  await writeCorridorPackage(await makeScene(), directory);
  const stdout = execFileSync(cli, [directory, "--actions", join(directory, "actions.jsonl")], {
    encoding: "utf8", maxBuffer: 64 << 20,
  });
  await compareJsonl(stdout);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
