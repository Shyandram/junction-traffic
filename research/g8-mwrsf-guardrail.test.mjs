import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("MGSSYP-1 report compares chart samples to bracketed attitude without treating missing channels as zero", async () => {
  const radians = degrees => degrees * Math.PI / 180;
  const frame = (time_ns, yaw, attitude = {}, events = []) => ({
    type: "frame",
    events,
    observation: {
      time_ns,
      agents: [{ id: "pickup", position_m: [0, 0, 0], velocity_mps: [18, 4, 0], yaw_rad: radians(yaw), ...attitude }],
    },
  });
  const impact = { type: "contact", agent_ids: ["pickup", "rail-14"], contact_time_ns: 20_000_000,
    relative_speed_mps: 27.8, guardrail_deflection: { model: "dynamic", duration_s: 0.02, working_width_m: 1.5 } };
  const ground = { type: "vehicle_ground_contact", agent_id: "pickup", contact_time_ns: 242_000_000,
    position_m: [1, 2, 0], normal_impulse_ns: 1200, tangent_impulse_ns: 300, dissipated_energy_j: 450 };
  const stumpStrike = { type: "contact", agent_ids: ["rail-16", "pickup"], contact_time_ns: 238_000_000,
    source: "guardrail_post", contact_parts: ["stump", "underbody"], breakaway_work_j: 1600, normal_impulse_ns: 65 };
  const wheelStrike = { ...stumpStrike, agent_ids: ["rail-14", "pickup"], contact_time_ns: 98_000_000,
    contact_parts: ["post", "front_right_wheel"], breakaway_work_j: undefined };
  const pulseStrike = { ...wheelStrike, contact_time_ns: 96_000_000,
    guardrail_post_contact: { duration_s: 0.002, peak_deflection_m: 0.02, wheel_separation_work_j: 450 } };
  const wheelRelease = { type: "physics_object_spawned", kind: "detached_component", object_id: "pickup:wheel-front-right",
    source_agent_id: "pickup", source_component_id: "front_right_wheel", release_time_ns: 98_000_000, mass_kg: 38 };
  const looseStrike = { ...wheelStrike, agent_ids: ["rail-14", wheelRelease.object_id], contact_time_ns: 99_000_000,
    contact_parts: ["post", "loose_wheel"], guardrail_post_contact: { duration_s: 0.004, peak_deflection_m: 0.03 } };
  const postEvent = (type, object_id, timeMs) => ({ type, object_id, failure_time_ns: timeMs * 1e6 });
  const frames = [
    frame(0, 179),
    frame(200_000_000, 179, { pitch_rad: 0 }, [
      impact, pulseStrike, { ...wheelRelease, release_time_ns: 77_000_000 }, wheelRelease, looseStrike,
      postEvent("guardrail_post_failed", "rail-14", 98), postEvent("guardrail_post_failed", "rail-14", 85),
      postEvent("guardrail_post_failed", "rail-14", -5),
      postEvent("guardrail_post_connector_failed", "rail-14", 64),
      postEvent("guardrail_post_failed", "rail-16", 130),
      postEvent("guardrail_post_connector_failed", "rail-16", 172),
    ]),
    frame(250_000_000, -179, { pitch_rad: radians(2), roll_rad: radians(4) },
      [ground, { ...ground, agent_id: "other-vehicle" },
        { ...stumpStrike, contact_time_ns: 120_000_000, contact_parts: ["post", "underbody"], breakaway_work_j: undefined },
        stumpStrike]),
    frame(700_000_000, -170, { pitch_rad: radians(1), roll_rad: radians(3) }),
  ];
  const directory = await mkdtemp(join(tmpdir(), "junction-mgssyp-attitude-test-"));
  try {
    const path = join(directory, "frames.jsonl");
    await writeFile(path, frames.map(row => JSON.stringify(row)).join("\n") + "\n");
    const script = fileURLToPath(new URL("./g8-mwrsf-guardrail.mjs", import.meta.url));
    const report = JSON.parse(execFileSync(process.execPath, [script, "--frames", path], { encoding: "utf8" }));
    assert.deepEqual(report.simulated.chassis_road_impacts, [{
      time_s: 0.242, position_m: [1, 2, 0], normal_impulse_ns: 1200, tangent_impulse_ns: 300, dissipated_energy_j: 450,
    }]);
    assert.deepEqual(report.simulated.local_post_contacts.at(-1), {
      section: "rail-16", part: "underbody", time_s: 0.238, impulse_ns: 65, stump_failure_work_j: 1600,
    });
    const [mounted, loose] = report.simulated.local_post_contacts;
    assert.equal(mounted.wheel_separation_work_j, 450);
    assert.equal(loose.loose_wheel_id, wheelRelease.object_id);
    assert.equal(loose.duration_s, 0.004);
    const { milestones, intervals } = report.post_timeline;
    assert.equal(milestones.post_14_first_fracture_time_s.simulated_s, 0.085);
    assert.equal(milestones.post_14_right_front_wheel_time_s.simulated_s, 0.098);
    assert.equal(milestones.post_16_undercarriage_time_s.simulated_s, 0.238);
    assert.ok(Math.abs(intervals.post_14_fracture_to_wheel_release.simulated_minus_measured_s + 0.002) < 1e-12);
    assert.ok(Math.abs(intervals.post_16_connector_release_to_stump_strike.simulated_minus_measured_s + 0.028) < 1e-12);
    assert.equal(intervals.post_15_fracture_to_connector_release.simulated_minus_measured_s, null);
    const attitude = report.simulated.dts_attitude;
    assert.equal(attitude.samples.length, 36);
    const midpoint = attitude.samples.find(row => row.time_s === 0.225);
    assert.deepEqual(midpoint.bracket_s, [0.2, 0.25]);
    assert.ok(Math.abs(midpoint.simulated_deg.yaw - 1) < 1e-12);
    assert.ok(Math.abs(midpoint.simulated_deg.pitch - 1) < 1e-12);
    assert.equal(midpoint.simulated_deg.roll, null);
    const stump = attitude.samples.find(row => row.time_s === 0.238);
    assert.deepEqual(stump.measured_deg, { yaw: -20.04, pitch: 0.62, roll: -2.25 });
    const unavailable = attitude.samples.find(row => row.time_s === 0.75);
    assert.equal(unavailable.bracket_s, null);
    assert.deepEqual(unavailable.simulated_deg, { yaw: null, pitch: null, roll: null });
    const { roll } = attitude.rms_magnitude_error_through_measured_exit;
    const differences = attitude.samples.filter(row => row.time_s <= 0.652 && row.simulated_deg.roll !== null)
      .map(row => Math.abs(row.simulated_deg.roll) - Math.abs(row.measured_deg.roll));
    assert.equal(roll.samples, differences.length);
    assert.ok(Math.abs(roll.degrees - Math.hypot(...differences) / Math.sqrt(differences.length)) < 1e-12);

    const scene = { type: "scene", manifest: { closed_loop: { crash_physics: {
      guardrail_vehicle_geometry: { pickup: {
        chassis_clearance_m: 0.413, chassis_rear_clearance_m: 0.610, chassis_front_extension_m: 1.022,
      } },
    } } } };
    const rigidStumpFrames = frames.map(frame => ({ ...frame, events: frame.events.map(event => event === stumpStrike
      ? { ...event, contact_parts: ["post", "underbody"], breakaway_work_j: undefined }
      : event) }));
    await writeFile(path, [scene, ...rigidStumpFrames].map(row => JSON.stringify(row)).join("\n") + "\n");
    const profiled = JSON.parse(execFileSync(process.execPath, [script, "--frames", path], { encoding: "utf8" }));
    assert.equal(profiled.post_timeline.milestones.post_16_undercarriage_time_s.simulated_s, 0.238);
    const underbody = profiled.simulated.underbody_at_measured_post_16_impact;
    assert.deepEqual(underbody.chassis_clearance_at_axles_m, [0.413, 0.61]);
    assert.ok(Math.abs(underbody.chassis_clearance_at_ends_m[0] - 0.3565881199215466) < 1e-12);
    assert.equal(underbody.chassis_clearance_at_ends_m[1], 0.61);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("MGSSYP-2 reuses the pickup's rail coefficients and scores the sedan through its own measured exit", async () => {
  const script = fileURLToPath(new URL("./g8-mwrsf-guardrail.mjs", import.meta.url));
  const directory = await mkdtemp(join(tmpdir(), "junction-mgssyp-sedan-test-"));
  const run = args => execFileSync(process.execPath, [script, ...args], { encoding: "utf8" }).trim();
  const sedanArgs = ["--case", "MGSSYP-2"];
  try {
    const pickupPath = run(["--package", join(directory, "pickup"), "--posts", "fractured-post"]);
    const sedanPath = run([...sedanArgs, "--package", join(directory, "sedan")]);
    const pickupManifest = JSON.parse(await readFile(pickupPath, "utf8"));
    const sedanManifest = JSON.parse(await readFile(sedanPath, "utf8"));
    const pickupCrash = pickupManifest.closed_loop.crash_physics;
    const sedanCrash = sedanManifest.closed_loop.crash_physics;
    assert.equal(sedanManifest.scenario_id, "mwrsf-mgssyp-2");
    assert.deepEqual(sedanCrash.guardrail_runs, pickupCrash.guardrail_runs);
    assert.deepEqual(sedanCrash.guardrail_deflection, pickupCrash.guardrail_deflection);
    const postParameters = crash => Object.entries(crash.guardrail_posts).map(([id, post]) =>
      [id, Object.fromEntries(Object.entries(post).filter(([key]) => key !== "collision_geometry"))]);
    assert.deepEqual(postParameters(sedanCrash), postParameters(pickupCrash));
    assert.deepEqual(sedanCrash.vehicle_mass_kg, { sedan: 1185 });
    assert.equal(sedanCrash.vehicle_specs.car.wheelbase, 2.432);
    assert.equal(sedanCrash.guardrail_posts["rail-16"].collision_geometry.stump_height_m, 0);
    const actions = (await readFile(join(directory, "sedan", "actions.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
    assert.equal(actions[0].arrivals[0].length_m, 4.242);
    assert.equal(actions[1].physics.objects.length, 29);
    const rail = actions[1].physics.objects[14];
    assert.ok(Math.abs(rail.position_m[2] + rail.height_m - 0.813) < 1e-12);

    const uniformPath = run([...sedanArgs, "--package", join(directory, "uniform"), "--posts", "uniform-posts"]);
    const uniformManifest = JSON.parse(await readFile(uniformPath, "utf8"));
    assert.equal(uniformManifest.scenario_id, "mwrsf-mgssyp-2-uniform-posts");
    const expected = structuredClone(sedanManifest);
    expected.scenario_id = uniformManifest.scenario_id;
    const posts = expected.closed_loop.crash_physics.guardrail_posts;
    posts["rail-16"].failure_force_n = posts["rail-17"].failure_force_n;
    delete posts["rail-16"].fractured_stiffness_n_per_m;
    assert.deepEqual(uniformManifest, expected);
    assert.equal(await readFile(join(directory, "uniform", "actions.jsonl"), "utf8"),
      await readFile(join(directory, "sedan", "actions.jsonl"), "utf8"));

    const heading = 25.3 * Math.PI / 180;
    const speed = 57.4 / 3.6;
    const exitTrajectory = heading + 13.6 * Math.PI / 180;
    const exitHeading = heading + 12 * Math.PI / 180;
    const frame = (time_ns, events = [], deflection = 0, physics_state = "settled") => ({
      type: "frame", events, observation: {
        time_ns, agents: [{ id: "sedan", yaw_rad: exitHeading,
          velocity_mps: [speed * Math.cos(exitTrajectory), speed * Math.sin(exitTrajectory), 0] }],
        physics_objects: ["rail-15", "rail-16"].map(id => ({
          id, physics_state, guardrail_profile: { joined: [true, true],
            stations_m: [[deflection - 0.12, deflection + 0.12]
              .map(offset => [offset * Math.sin(heading), -offset * Math.cos(heading), 0.503])] },
        })),
      },
    });
    const contact = { type: "contact", agent_ids: ["sedan", "rail-14"], contact_time_ns: 20_000_000,
      relative_speed_mps: 98.9 / 3.6, guardrail_deflection: { model: "dynamic", duration_s: 0.02,
        working_width_m: 1.008, installation_working_width_m: 1.008, installation_peak_deflection_m: 0.564 } };
    const fracture = { type: "guardrail_post_failed", object_id: "rail-15", failure_time_ns: 139_000_000 };
    const release = { type: "guardrail_post_connector_failed", object_id: "rail-15", failure_time_ns: 113_000_000 };
    const wheelContact = { type: "contact", agent_ids: ["rail-16", "sedan"], source: "guardrail_post",
      contact_parts: ["post", "front_right_wheel"], contact_time_ns: 195_000_000, normal_impulse_ns: 1400 };
    const frames = [{ type: "scene", manifest: sedanManifest }, frame(0, [contact]),
      frame(200_000_000, [fracture, release, wheelContact], 0.5, "moving"),
      frame(480_000_000, [], 0.41, "moving"), frame(490_000_000, [], 0.4)];
    const path = join(directory, "sedan.jsonl");
    await writeFile(path, frames.map(row => JSON.stringify(row)).join("\n") + "\n");
    const report = JSON.parse(run([...sedanArgs, "--frames", path]));
    assert.equal(report.case, "MGSSYP-2");
    assert.equal(report.simulated.sample_time_s, 0.484);
    assert.deepEqual(report.simulated.exit_velocity_sample_bracket_s, [0.48, 0.49]);
    assert.ok(Math.abs(report.simulated_minus_measured.speed_at_measured_exit_kph) < 1e-12);
    assert.ok(Math.abs(report.simulated_minus_measured.angle_at_measured_exit_deg) < 1e-12);
    assert.ok(Math.abs(report.simulated_minus_measured.heading_at_measured_exit_deg - 3) < 1e-12);
    assert.equal(report.simulated_minus_measured.peak_deflection_m, 0);
    assert.equal(report.simulated_minus_measured.working_width_m, 0);
    const midspan = report.simulated.post_15_to_16_midspan;
    assert.equal(midspan.peak_sample_time_s, 0.2);
    assert.ok(Math.abs(midspan.peak_deflection_m - 0.5) < 1e-12);
    assert.ok(Math.abs(midspan.permanent_set_m - 0.4) < 1e-12);
    assert.ok(Math.abs(report.simulated_minus_measured.post_15_to_16_midspan.permanent_set_m + 0.013) < 1e-12);
    assert.equal(report.simulated.dts_attitude, undefined);
    assert.equal(report.post_timeline.milestones.post_16_right_front_wheel_time_s.simulated_s, 0.195);
    assert.equal(report.post_timeline.milestones.post_17_right_front_wheel_time_s.simulated_s, null);
    assert.ok(Math.abs(report.post_timeline.intervals.post_15_connector_release_to_fracture.simulated_minus_measured_s - 0.002) < 1e-12);

    frames[0].manifest = uniformManifest;
    await writeFile(path, frames.map(row => JSON.stringify(row)).join("\n") + "\n");
    const uniform = JSON.parse(run([...sedanArgs, "--frames", path]));
    assert.equal(uniform.role, "unfitted uniform post support sensitivity");
    assert.deepEqual(uniform.post_timeline, report.post_timeline);
    delete frames.at(-1).observation.agents[0].yaw_rad;
    await writeFile(path, frames.map(row => JSON.stringify(row)).join("\n") + "\n");
    const missingHeading = JSON.parse(run([...sedanArgs, "--frames", path]));
    assert.equal(missingHeading.simulated.heading_at_measured_exit_deg, null);
    assert.equal(missingHeading.simulated_minus_measured.heading_at_measured_exit_deg, null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a short MGSSYP replay brackets rail onset and leaves unsettled and exit comparisons empty", async () => {
  const script = fileURLToPath(new URL("./g8-mwrsf-guardrail.mjs", import.meta.url));
  const directory = await mkdtemp(join(tmpdir(), "junction-mgssyp-window-test-"));
  const run = args => execFileSync(process.execPath, [script, ...args], { encoding: "utf8" });
  try {
    const manifestPath = run(["--ticks", "67", "--package", join(directory, "case"), "--posts", "paired-suspension"]).trim();
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    assert.equal(manifest.duration_ticks, 67);
    const actions = (await readFile(join(directory, "case", "actions.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
    assert.equal(actions.length, 67);
    assert.equal(actions.at(-1).target_tick, 67);
    assert.equal(actions[1].physics.objects.length, 29);

    const frame = (time_ns, deflection, events = []) => ({ type: "frame", events, observation: {
      time_ns, agents: [{ id: "pickup", yaw_rad: 0, position_m: [72, 0, 0], velocity_mps: [22, 0, 0] }],
      physics_objects: [{ id: "rail-16", guardrail_deflection_m: deflection, physics_state: "moving" }],
    } });
    const stump = { type: "contact", agent_ids: ["rail-16", "pickup"], contact_time_ns: 550_000_000,
      source: "guardrail_post", contact_parts: ["stump", "underbody"], normal_impulse_ns: 65, breakaway_work_j: 1600 };
    const short = [{ type: "scene", manifest }, frame(310_000_000, 0), frame(320_000_000, -0.01),
      frame(550_000_000, -0.4, [stump]), frame(670_000_000, -0.5)];
    const path = join(directory, "window.jsonl");
    await writeFile(path, short.map(row => JSON.stringify(row)).join("\n") + "\n");
    const report = JSON.parse(run(["--frames", path]));
    const simulated = report.simulated;
    assert.deepEqual(simulated.observation_window, { onset: { source: "first_observed_rail_deflection",
      bracket_ns: [310_000_000, 320_000_000] }, end_s: 0.355 });
    assert.equal(simulated.dynamic_pulses, 0);
    assert.equal(simulated.dynamic_pulse_dissipated_energy_j, null);
    assert.equal(simulated.permanent_set_m, null);
    assert.equal(simulated.working_width_m, null);
    assert.equal(simulated.speed_at_measured_exit_kph, null);
    assert.equal(report.simulated_minus_measured.peak_deflection_m, null);
    assert.equal(report.simulated_minus_measured.speed_at_measured_exit_kph, null);
    assert.equal(report.post_timeline.milestones.post_16_undercarriage_time_s.simulated_s, 0.235);

    assert.equal(manifest.closed_loop.crash_physics.guardrail_runs[0].dynamics.record_contact_start, true);
    const native = { type: "guardrail_contact_start", agent_id: "pickup", object_id: "rail-14",
      contact_time_ns: 312_250_000, relative_speed_mps: 27.8, closing_speed_mps: 12 };
    short[2].events.push({ ...native, agent_id: "other-car", contact_time_ns: 311_500_000 }, native);
    await writeFile(path, short.map(row => JSON.stringify(row)).join("\n") + "\n");
    const exact = JSON.parse(run(["--frames", path]));
    assert.deepEqual(exact.simulated.observation_window.onset,
      { source: "native_guardrail_contact_start", bracket_ns: [312_250_000, 312_250_000] });
    assert.equal(exact.simulated.impact_speed_kph, 100.08);
    assert.equal(exact.post_timeline.milestones.post_16_undercarriage_time_s.simulated_s, 0.23775);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("MGSSYP measured post packages use the same unscaled curve and connector in both vehicles", async () => {
  const script = fileURLToPath(new URL("./g8-mwrsf-guardrail.mjs", import.meta.url));
  const directory = await mkdtemp(join(tmpdir(), "junction-mgssyp-measured-post-test-"));
  const run = args => execFileSync(process.execPath, [script, ...args], { encoding: "utf8" }).trim();
  try {
    for (const [mode, file, axis, fractures] of [
      ["rwp2", "mwrsf-rwp2-post.json", "strong", false],
      ["sypw1", "mwrsf-sypw-1-post.json", "weak", true],
      ["sypw1-crack", "mwrsf-sypw-1-post.json", "weak", true],
      ["biaxial-post", "mwrsf-rwp2-post.json", "strong", false],
      ["height-post", "mwrsf-rwp2-post.json", "strong", false],
      ["height-wheel", "mwrsf-rwp2-post.json", "strong", false],
      ["height-wheel-crack", "mwrsf-rwp2-post.json", "strong", false],
      ["soil-pivot", "mwrsf-rwp2-post.json", "strong", false],
      ["soil-pivot-wheel", "mwrsf-rwp2-post.json", "strong", false],
    ]) {
      const fixture = JSON.parse(await readFile(new URL(`./fixtures/engine-field-validation/${file}`, import.meta.url), "utf8"));
      const knots = fixture.force_displacement_in_kip;
      if (mode === "rwp2") {
        const work = knots.slice(1).reduce((sum, [x, f], i) => sum + (x - knots[i][0]) * (f + knots[i][1]) / 2, 0);
        assert.ok(Math.abs(work - fixture.measured_work_in_kip) < 0.5);
        assert.ok(Math.abs(Math.max(...knots.map(([, force]) => force)) - fixture.peak_force_kip) < 0.03);
      }
      const law = {
        force_displacement_curve: knots.map(([x, f]) => [x * 0.0254, f * 4448.2216152605]),
        curve_end_fractures: fractures, connector_failure_force_n: 16000,
        ...(mode === "sypw1-crack" && { first_fracture_displacement_m: fixture.first_fracture_displacement_in * 0.0254 }),
      };
      const soilPivot = mode.startsWith("soil-pivot");
      const hasCrack = mode.endsWith("-crack") || soilPivot;
      const hasWheelAssembly = mode.startsWith("height-wheel") || mode === "soil-pivot-wheel";
      const heightDependent = mode === "height-post" || hasWheelAssembly || soilPivot;
      const directFixture = mode === "biaxial-post" || heightDependent ? JSON.parse(await readFile(new URL(
        "./fixtures/engine-field-validation/mwrsf-sypw-1-post.json", import.meta.url), "utf8")) : null;
      const runs = [];
      for (const [testCase, id] of [["MGSSYP-1", "pickup"], ["MGSSYP-2", "sedan"]]) {
        if (hasWheelAssembly && id === "sedan") continue;
        const pivotDepth = 2 * (id === "pickup" ? 1.016 : 0.991) / 3;
        const manifestPath = run(["--case", testCase, "--ticks", "104", "--package", join(directory, `${id}-${mode}`), "--posts", mode]);
        const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
        assert.equal(manifest.scenario_id, `mwrsf-${testCase.toLowerCase()}-${mode}`);
        const config = manifest.closed_loop.crash_physics;
        const wheel_assembly = hasWheelAssembly ? {
          mass_kg: 38, separation_work_j: 450, unsprung_vertical: true, spatial_release: true,
        } : undefined;
        assert.deepEqual(config.guardrail_vehicle_geometry[id].wheel_assembly, wheel_assembly);
        if (wheel_assembly) assert.equal(config.guardrail_vehicle_geometry[id].released_beam_contacts, true);
        const posts = Object.values(config.guardrail_posts);
        assert.equal(posts.length, 25);
        for (const { collision_geometry, ...parameters } of posts) {
          assert.ok(collision_geometry);
          assert.deepEqual(parameters, law);
          if (directFixture) assert.deepEqual(collision_geometry.weak_axis_contact, {
            effective_mass_kg: 18, contact_stiffness_n_per_m: 450000, damping_ns_per_m: 250,
            ...(heightDependent && { reference_height_m: 0.635 }),
            ...((mode === "height-wheel-crack" || soilPivot) && { first_fracture_displacement_m: directFixture.first_fracture_displacement_in * 0.0254 }),
            ...(soilPivot && { soil_pivot_depth_m: pivotDepth }),
            force_displacement_curve: directFixture.force_displacement_in_kip.map(([x, f]) => [x * 0.0254, f * 4448.2216152605]),
          });
          else assert.equal(collision_geometry.weak_axis_contact, undefined);
        }
        runs.push(config.guardrail_runs);
        assert.equal(config.guardrail_runs[0].dynamics.event_timed_support_failure, true);
        assert.equal(config.guardrail_runs[0].dynamics.record_contact_start, true);
        const time = 0.31e9;
        const onset = (directFixture ?? fixture).first_fracture_displacement_in * 0.0254;
        const crack = { type: "guardrail_post_cracked", object_id: "rail-14", post_crack_axis: directFixture ? "weak" : "strong",
          crack_time_ns: time + 0.08e9, post_deflection_m: onset, post_force_n: 14.3 * 4448.2216152605 };
        const frame = (timeNs, events = [], physics_objects = []) => ({ type: "frame", events, observation: {
          time_ns: timeNs, agents: [{ id, position_m: [70, 0, 0], velocity_mps: [16, 0, 0], yaw_rad: 0 }],
          physics_objects,
        } });
        const rows = [{ type: "scene", manifest }, frame(time, [{ type: "guardrail_contact_start", agent_id: id,
          object_id: "rail-14", contact_time_ns: time, relative_speed_mps: 27 }]), frame(1.04e9, hasCrack ? [
            crack, { type: "guardrail_post_failed", object_id: "rail-14", failure_time_ns: time + 0.12e9 },
          ] : [], [
          { id: "rail-15", guardrail_post: { peak_deflection_m: 0.031, connector_failed: true } },
          { id: "rail-16", guardrail_post: { peak_deflection_m: 0.25, failed: true } },
          ...(hasCrack ? [{ id: "rail-17", guardrail_post: { peak_deflection_m: 0.18, strong_axis_cracked: true } }] : []),
        ])];
        const replay = join(directory, `${id}-${mode}.jsonl`);
        await writeFile(replay, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
        const report = JSON.parse(run(["--case", testCase, "--frames", replay]));
        assert.equal(report.case, testCase);
        assert.deepEqual(report.post_model, { component_test: fixture.test, source: fixture.source, loading_axis: axis,
          curve_end_fractures: fractures, curve_max_deflection_m: law.force_displacement_curve.at(-1)[0],
          observed_peak_unfractured_post_deflection_m: 0.031, independent_post_contacts: true,
          synthetic_connector_failure_force_n: 16000, event_timed_support_failure: true,
          ...(mode === "sypw1-crack" && { first_fracture_displacement_m: onset }),
          ...(wheel_assembly && { wheel_assembly }),
          ...(directFixture && { weak_axis_contact: { component_test: directFixture.test, source: directFixture.source,
            effective_mass_kg: 18, contact_stiffness_n_per_m: 450000, damping_ns_per_m: 250,
            ...(heightDependent && { reference_height_m: 0.635 }),
            ...((mode === "height-wheel-crack" || soilPivot) && { first_fracture_displacement_m: onset }),
            ...(soilPivot && { soil_pivot_depth_m: pivotDepth }) } }),
        });
        if (hasCrack) {
          assert.deepEqual(report.simulated.post_cracks, [{ section: "rail-14", time_s: 0.08, axis: crack.post_crack_axis,
            deflection_m: onset, force_n: crack.post_force_n }]);
          assert.deepEqual(report.simulated.post_failures, [{ section: "rail-14", time_s: 0.12 }]);
          if (id === "pickup") {
            assert.equal(report.post_timeline.post_14_fracture_stage, "first_crack");
            assert.equal(report.post_timeline.milestones.post_14_first_fracture_time_s.simulated_s, 0.08);
          }
        }
        assert.equal(report.simulated.observation_window.onset.source, "native_guardrail_contact_start");
        assert.equal(report.simulated.speed_at_measured_exit_kph, 57.6);
      }
      if (runs.length === 2) assert.deepEqual(runs[0], runs[1]);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
