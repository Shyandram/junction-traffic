import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { assertVerified, loadLedger } from "../parity/ledger.mjs";
import { amitInsertionEntries, amitSignalScenario, compareAmitLearnedSpeed, prepareAmitSignalClip } from "./amit-calibration.mjs";
import { loadAmitReplay } from "./amit-replay.mjs";
import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";
import { compileDirectedLine } from "./directed-line-observer.mjs";

async function recordings(t) {
  const directory = await mkdtemp(join(process.cwd(), ".amit-calibration-test-"));
  t.after(async () => {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, item.name);
      if (item.isDirectory()) {
        for (const child of await readdir(path)) await unlink(join(path, child));
        await rmdir(path);
      } else await unlink(path);
    }
    await rmdir(directory);
  });
  const prefixes = ["A03-01", "A03-02", "A03-03"].map(id => join(directory, id));
  for (const [index, prefix] of prefixes.entries()) {
    const tracks = [{ id: 1, type: "c", start: 1, speed: 7 + index, length: 4.5, width: 1.8 },
      { id: 2, type: "m", start: 45 + 3 * index, speed: 9 + index, length: 1.9, width: 0.7 }];
    const rows = ["Timestep,Frame,Vehicle ID,Front X,Front Y,Rear X,Rear Y,Length,Width,Speed,Acceleration,intersection in,intersection out,class"];
    for (let frame = 1; frame <= 120; frame++) {
      const time = (frame * 0.1001001).toFixed(2);
      for (const track of tracks.filter(item => item.start <= frame)) {
        const x = ((frame - track.start) * 0.1001001 * track.speed).toFixed(3);
        rows.push(`${time},${frame},${track.id},${x},1,${x - track.length},1,${track.length},${track.width},${track.speed},0,AI,CO,${track.type}`);
      }
    }
    await Promise.all([
      writeFile(`${prefix}_TRJ.csv`, rows.join("\n") + "\n"),
      writeFile(`${prefix}_linemarking.csv`, "stopline,,,,\nDirection,X1,Y1,X2,Y2\nA,14,-2,14,4\n,,,,\nexitline,,,,\nDirection,X1,Y1,X2,Y2\nC,27,-2,27,4\n"),
      writeFile(`${prefix}_signal.csv`, "Timestep,Duration,AL,AT,AR,BL,BT,BR,CL,CT,CR,DL,DT,DR\n0,12,r,g,r,r,r,r,r,r,r,-,-,-\n"),
    ]);
  }
  return { directory, prefixes };
}

function cli(...args) {
  return spawnSync(process.execPath, ["research/amit-calibration-cli.mjs", ...args], { encoding: "utf8" });
}

test("selects from training only, evaluates independent clips, and exports a runnable held-out case", async t => {
  const { directory, prefixes } = await recordings(t);
  const output = cli(...prefixes, "--release", "4.3", "--export-holdout", join(directory, "scene"));
  assert.equal(output.status, 0, output.stderr);
  const report = JSON.parse(output.stdout);
  assert.equal(report.calibration.recording_id, "A03-01");
  assert.equal(report.candidate_scores.length, 9);
  assert.deepEqual(report.holdouts.map(clip => clip.recording_id), ["A03-02", "A03-03"]);
  const each = cli(prefixes[0], prefixes[2]);
  assert.equal(each.status, 0, each.stderr);
  assert.deepEqual(JSON.parse(each.stdout).selected_profile, report.selected_profile);
  assert.deepEqual(JSON.parse(each.stdout).candidate_scores, report.candidate_scores);
  for (const comparison of [report.calibration, ...report.holdouts]) {
    assert.deepEqual(comparison.boundary_demand, { car: 1, motorcycle: 1 });
    assert.equal(comparison.field.by_type.car.entry_to_exit.completed, 1);
    assert.equal(comparison.simulation.by_type.car.counts.entry, 1);
    assert.equal(comparison.simulation.by_type.motorcycle.counts.entry, 1);
    assert.equal(comparison.omitted_unknown_terminal_ticks, 1);
    assert.equal(comparison.stop_observations.field.by_phase.green, 2);
    assert.equal(comparison.stop_observations.field.consecutive_same_green_pairs, 1);
    assert(comparison.stop_observations.field.headway_p50_s > 0);
  }
  const scenario = await loadCorridorScenario(report.exported_manifest);
  assert.equal(scenario.manifest.source.recording_id, "A03-02");
  assert.equal(scenario.arrivals.length, 2);
  assert(scenario.arrivals.every(request => request.entry_front_s_m === 13));
  const run = spawnSync(process.execPath, ["research/corridor-cli.mjs", report.exported_manifest], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout.trim().split(/\r?\n/).at(-1)).done, true);
});

test("rejects repeated recorded IDs before loading their trajectory files", () => {
  const result = cli("first/A03-01", "second/A03-01");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /distinct.*recording/i);
});

test("the learned speed study freezes its weights across holdouts and captures a synchronous replay", async t => {
  const { prefixes } = await recordings(t);
  for (const [index, prefix] of prefixes.entries()) {
    const rows = ["Timestep,Frame,Vehicle ID,Front X,Front Y,Rear X,Rear Y,Length,Width,Speed,Acceleration,intersection in,intersection out,class"];
    for (let frame = 1; frame <= 120; frame++) {
      const time = frame * 0.1001001;
      for (let id = 1; id <= 2; id++) {
        const speed = 2.6 - id * 0.2 + index * 0.05;
        const front = speed * time - (id === 1 ? 2 : 7);
        rows.push(`${time.toFixed(2)},${frame},${id},${front},1,${front - 1.9},1,1.9,0.7,${speed},0,AI,CO,m`);
      }
    }
    await writeFile(`${prefix}_TRJ.csv`, rows.join("\n") + "\n");
  }
  const options = { speeds: { car: 13, motorcycle: 14 }, exportHoldout: true };
  const { report, firstHoldout } = await compareAmitLearnedSpeed(prefixes, options);
  const { report: reversed } = await compareAmitLearnedSpeed([prefixes[0], prefixes[2], prefixes[1]], options);
  assert.equal(report.fitted_on, "A03-01");
  assert.deepEqual(reversed.model, report.model);
  assert.deepEqual(reversed.holdouts, report.holdouts.toReversed());
  assert.equal(report.model.models.car, undefined);
  assert(report.holdouts[0].speed_forecast.motorcycle.samples > 0);
  assert.equal(firstHoldout.actions.length, firstHoldout.scenario.manifest.duration_ticks);
  const world = new CorridorWorld();
  world.reset(firstHoldout.scenario);
  let frame;
  for (const action of firstHoldout.actions) frame = world.step(action);
  assert(frame.done);
});

test("evaluates a fixed red behavior without fitting it and exports the paired holdout", async t => {
  const { directory, prefixes: [training, held] } = await recordings(t);
  await writeFile(`${held}_signal.csv`, "Timestep,Duration,AT\n0,4.5,g\n4.5,5,r\n9.5,2.5,g\n");
  const config = { seed: 42, min_red_s: 3, clear_s: 0.5, approach_m: 12, willingness_by_type: { motorcycle: 1 } };
  const configPath = join(directory, "red-behavior.json");
  await writeFile(configPath, JSON.stringify(config));
  const baseline = cli(training, held);
  const trial = cli(training, held, "--red-entry-behavior", configPath, "--export-holdout", join(directory, "red-scene"));
  assert.equal(baseline.status, 0, baseline.stderr);
  assert.equal(trial.status, 0, trial.stderr);
  const report = JSON.parse(trial.stdout);
  assert.deepEqual(report.red_entry_behavior, config);
  assert.deepEqual(report.candidate_scores, JSON.parse(baseline.stdout).candidate_scores);
  assert.deepEqual(report.selected_profile, JSON.parse(baseline.stdout).selected_profile);
  const [comparison] = report.holdouts;
  assert.equal(comparison.red_exposure.simulation.motorcycle.crossed_red, 0);
  assert.equal(comparison.red_entry_behavior.identical_routed_requests, true);
  assert.equal(comparison.red_entry_behavior.red_exposure.motorcycle.crossed_red, 1);
  assert.equal(comparison.red_entry_behavior.phase_diagnostics.stop_signal_timing.motorcycle.red_after_onset.at_least_3_s, 1);
  const paired = comparison.red_exposure_pairs;
  assert.equal(paired.compliant.by_type.motorcycle.same_window.outcomes.field_only_crossed, 1);
  assert.equal(paired.candidate.by_type.motorcycle.same_window.outcomes.both_crossed, 1);
  assert.deepEqual(paired.candidate.by_type.motorcycle.same_window.simulation_minus_field_bounds, [0, 0]);
  assert.equal(paired.candidate.pairs.find(row => row.type === "motorcycle").status, "same_window");
  assert.equal(paired.common_window.motorcycle.trips, 1);
  assert.equal(paired.common_window.motorcycle.candidate.outcomes.both_crossed, 1);
  assert.deepEqual((await loadCorridorScenario(report.exported_manifest)).manifest.closed_loop.red_entry_behavior, config);

  const yellowTrial = cli(training, held, "--yellow-commitment", "research/fixtures/amit-yellow-commitment.json");
  assert.equal(yellowTrial.status, 0, yellowTrial.stderr);
  const [yellowClip] = JSON.parse(yellowTrial.stdout).holdouts;
  assert.deepEqual(yellowClip.field_yellow_onset.by_type.motorcycle.early_red, { total: 1, by_status: { no_preceding_yellow: 1 } });
  assert.equal(yellowClip.yellow_commitment.yellow_onset.by_type.motorcycle.early_red.total, 0);

  const adaptive = cli(training, held, "--yellow-commitment", "research/fixtures/amit-yellow-commitment.json",
    "--yellow-admission-audit", "--export-holdout", join(directory, "adaptive"));
  assert.equal(adaptive.status, 0, adaptive.stderr);
  const adaptiveReport = JSON.parse(adaptive.stdout);
  const { yellow_admission_audit: audit } = adaptiveReport.holdouts[0];
  assert.equal(audit.identical_routed_requests, true);
  assert.equal(audit.admission_model, "adaptive-queued-v1");
  assert.equal(audit.reference_admission.by_type.motorcycle.spawned, 1);
  assert.equal(audit.adaptive.admission.by_type.motorcycle.spawned, 1);
  assert.equal((await loadCorridorScenario(adaptiveReport.exported_manifest)).manifest.closed_loop.admission, "adaptive-queued-v1");
});

test("single-lane braking comparison uses a surveyed gate and labels the frozen profile source", async t => {
  const { directory, prefixes } = await recordings(t);
  const gates = join(directory, "gates.json");
  await writeFile(gates, JSON.stringify(Object.fromEntries(["A03-01", "A03-02"].map(id =>
    [id, { meters_per_pixel: 0.5, upstream_gate_px: [[10, -4], [10, 8]] }]))));
  const run = (...arguments_) => spawnSync(process.execPath, ["research/amit-following-cli.mjs", ...arguments_], { encoding: "utf8" });
  const args = ["--movement", "A:C", "--upstream-gates", gates, "--speeds-mps", "13,14", "--profile-source", "A03-01", "--release", "4.3"];
  const output = run(...prefixes.slice(0, 2), ...args, "--leader-headway-s", "0.5", "--adaptive-entry-audit");
  assert.equal(output.status, 0, output.stderr);
  const { clips } = JSON.parse(output.stdout);
  assert.deepEqual(clips.map(clip => clip.used_to_fit_desired_speeds), [true, false]);
  assert.deepEqual(clips[1].braking_audit.window.upstream_line_m, [[5, 2, 0], [5, -4, 0]]);
  assert.equal(clips[1].braking_audit.field.observed_actor_count, 2);
  assert.equal(clips[1].braking_audit.default_following.observed_actor_count, 2);
  assert.equal(clips[1].braking_audit.leader_braking.observed_actor_count, 2);
  assert.equal(clips[1].braking_audit.headway_trial.headway_s, 0.5);
  assert.equal(clips[1].braking_audit.headway_trial.observed_actor_count, 2);
  assert.equal(clips[1].braking_audit.headway_trial.safety.safety_brakes, 0);
  assert.equal(clips[1].braking_audit.adaptive_entry_trial.admission_model, "adaptive-queued-v1");
  assert.equal(clips[1].braking_audit.adaptive_entry_trial.observed_actor_count, 2);
  assert.equal(clips[1].braking_audit.admission.default_following.by_type.motorcycle.spawned, 1);
  assert.equal(clips[1].braking_audit.adaptive_entry_trial.admission.by_type.motorcycle.delayed_spawns, 0);
  const missing = run(prefixes[2], ...args);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /missing.*gate.*A03-03/i);
});

const AMIT = resolve(dirname(fileURLToPath(import.meta.url)), "../.junction-env/data/amit-si-4.3");
const hasAmit = existsSync(`${AMIT}/A03/A03-01_TRJ.csv`);

test("line-fraction capture leaves AMIT field passages unchanged", { skip: !hasAmit && "AMIT data absent" }, async () => {
  // Field observation only: no Junction or SUMO run on AMIT before the G15 protocol lock (plan Global Constraints).
  await assertVerified(loadLedger(), "amit-A03-01", "develop");
  const options = { release: "4.3", movement: { approach: "A", exit: "C" } };
  const withFraction = await prepareAmitSignalClip(`${AMIT}/A03/A03-01`, options);
  const without = await prepareAmitSignalClip(`${AMIT}/A03/A03-01`, { ...options, lineFraction: false });
  assert.ok(withFraction.cohort.length > 0);
  assert.ok(withFraction.cohort.every(record => Number.isFinite(record.line_fraction)));
  assert.ok(without.cohort.every(record => !("line_fraction" in record)));
  const strip = records => records.map(({ line_fraction: _, ...rest }) => rest);
  assert.deepEqual(strip(withFraction.cohort), without.cohort);
  assert.deepEqual(strip(withFraction.entries), without.entries);
  assert.deepEqual(withFraction.field, without.field);
  assert.deepEqual(withFraction.fieldSignalDischarge, without.fieldSignalDischarge);
  assert.deepEqual(withFraction.fieldQueue, without.fieldQueue);
  assert.deepEqual(withFraction.fieldSignalMotion, without.fieldSignalMotion);
  // The scenario builder only reads the clip; building it runs nothing.
  // 13 and 14 m/s: the A03-01 selection, docs/engine-field-validation-results.md:190 (plan R19).
  const scenario = amitSignalScenario(withFraction, { car: 13, motorcycle: 14 });
  assert.equal(scenario.manifest.closed_loop.study.fitted_on, withFraction.id);
  assert.equal(scenario.arrivals.length, withFraction.entries.length);
  assert.ok(scenario.map.movements.every(movement => movement.allow_concurrent_followers === true));
});

// G15 I3 (plan Task 10, R18). The offsets are field-probes.json visibility.<clip>.insertion_offset_m.
const PROBES = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "fixtures/g15/field-probes.json"), "utf8"));

function syntheticInsertionClip() {
  const observation = { upstream_offset_m: 12, entry_front_s_m: 31, insertion_offset_m: 30, insertion_front_s_m: 13 };
  const entry = (agent_id, type, time_ns, speed_mps) => ({ line_id: "entry", agent_id, type, time_ns, speed_mps });
  const crossing = (agent_id, type, time_ns, speed_mps) => ({ line_id: "insertion", agent_id, type, time_ns, speed_mps });
  return {
    id: "synthetic", source: { recording_id: "synthetic" }, siteId: "fixture", map: { coordinate_frame: {}, movements: [] }, observation,
    step_ns: 100_000_000, duration_ticks: 400, signalIntervals: [],
    entries: [entry("a", "car", 3_000_000_000, 9), entry("b", "motorcycle", 3_500_000_000, 16), entry("c", "car", 5_000_000_000, 8),
      entry("e", "car", 6_000_000_000, 7)],
    // b crosses the insertion line before a does; c is first seen downstream of L (no insertion crossing); d never reaches 12 m;
    // a also has a later insertion crossing (a re-acquired fragment) that must not replace its earlier one; e was present in
    // the first frame, so it is censored and keeps its 12 m entry although it crosses L.
    insertionEntries: [crossing("e", "car", 100_000_000, 12), crossing("b", "motorcycle", 500_000_000, 17),
      crossing("a", "car", 1_050_000_000, 11), crossing("d", "car", 2_000_000_000, 10), crossing("a", "car", 9_000_000_000, 3)],
    insertionCensoredIds: ["e"],
  };
}

test("upstream insertion pairs each 12 m entry with its insertion crossing and keeps the 12 m entry otherwise", () => {
  const clip = syntheticInsertionClip();
  const speeds = { car: 10, motorcycle: 14 };
  const line12 = amitSignalScenario(clip, speeds);
  const upstream = amitSignalScenario(clip, speeds, { insertion: "upstream" });
  const pick = ({ id, tick, entry_speed_mps, entry_front_s_m }) => ({ id, tick, entry_speed_mps, entry_front_s_m });
  assert.deepEqual(line12.arrivals.map(pick), [
    { id: "a", tick: 30, entry_speed_mps: 9, entry_front_s_m: 31 },
    { id: "b", tick: 35, entry_speed_mps: 14, entry_front_s_m: 31 },
    { id: "c", tick: 50, entry_speed_mps: 8, entry_front_s_m: 31 },
    { id: "e", tick: 60, entry_speed_mps: 7, entry_front_s_m: 31 }]);
  // Insertion ticks use the 12 m rule max(1, ceil(time / step)); speeds are clipped to the desired speed like the 12 m entry.
  assert.deepEqual(upstream.arrivals.map(pick), [
    { id: "b", tick: 5, entry_speed_mps: 14, entry_front_s_m: 13 },
    { id: "a", tick: 11, entry_speed_mps: 10, entry_front_s_m: 13 },
    { id: "c", tick: 50, entry_speed_mps: 8, entry_front_s_m: 31 },
    { id: "e", tick: 60, entry_speed_mps: 7, entry_front_s_m: 31 }]);
  assert.equal(upstream.arrivals.length, line12.arrivals.length);
  assert.deepEqual(upstream.manifest.closed_loop.study.insertion,
    { line: "upstream", offset_m: 30, front_s_m: 13, inserted: 2, kept_12m: 2 });
  assert.equal("insertion" in line12.manifest.closed_loop.study, false);
  assert.deepEqual(amitInsertionEntries(clip).map(({ agent_id, line, time_ns, speed_mps }) => [agent_id, line, time_ns, speed_mps]),
    [["b", "insertion", 500_000_000, 17], ["a", "insertion", 1_050_000_000, 11], ["c", "line12", 5_000_000_000, 8],
      ["e", "line12", 6_000_000_000, 7]]);
  assert.throws(() => amitSignalScenario({ ...clip, insertionEntries: undefined }, speeds, { insertion: "upstream" }), /insertionOffsetM/);
  assert.throws(() => amitSignalScenario(clip, speeds, { insertion: "line6" }), /insertion/);
});

test("upstream insertion arrivals use insertion crossings and fall back to the 12 m line", { skip: !hasAmit && "AMIT data absent" }, async () => {
  // Field observation and scenario building only; nothing runs a model here.
  await assertVerified(loadLedger(), "amit-A03-01", "develop");
  const movement = { approach: "A", exit: "C" };
  const offset = PROBES.visibility["A03-01"].insertion_offset_m;
  const speeds = { car: 13, motorcycle: 14 };
  const clip = await prepareAmitSignalClip(`${AMIT}/A03/A03-01`, { release: "4.3", movement, insertionOffsetM: offset });
  const { arrivals } = amitSignalScenario(clip, speeds, { insertion: "upstream" });
  assert.ok(arrivals.some(a => a.entry_front_s_m === clip.observation.insertion_front_s_m));
  assert.equal(arrivals.length, amitSignalScenario(clip, speeds).arrivals.length);
  assert.ok(arrivals.some(a => a.entry_front_s_m === clip.observation.entry_front_s_m), "some vehicle is first seen downstream of L");
  assert.ok(clip.insertionEntries.length > 0 && clip.insertionEntries.every(row => row.line_id === "insertion"));
  // The insertion line adds no record to any scoring set: the field side is identical to a clip prepared without it.
  const plain = await prepareAmitSignalClip(`${AMIT}/A03/A03-01`, { release: "4.3", movement });
  for (const key of ["cohort", "entries", "field", "all", "field_stops", "fieldSignalDischarge", "fieldQueue", "fieldSignalMotion", "lines"])
    assert.deepEqual(clip[key], plain[key], key);
  assert.equal("insertionEntries" in plain, false);
  for (const key of ["upstream", "stop", "exit_line", "upstream_offset_m"]) assert.deepEqual(clip.observation[key], plain.observation[key], key);
});

// The R18 oracle is the probe's own measurement (parity/probes.mjs firstSeenUpstream): the perpendicular distance of a
// track's first observation upstream of the stop line, and whether the track was already in the first non-empty frame.
// A vehicle is inserted at L exactly when it was first seen at distance ≥ L and was not in the first frame.
const R18_CLIPS = ["A02-01", "A02-02", "A02-03", "A03-01", "A03-02", "A03-03"];
for (const id of R18_CLIPS) {
  test(`on ${id} a vehicle is inserted at L iff the probe first saw it at least L upstream of the stop line (R18)`, { skip: !hasAmit && "AMIT data absent" }, async () => {
    // Field observation only.
    await assertVerified(loadLedger(), `amit-${id}`, "develop");
    const prefix = `${AMIT}/${id.slice(0, 3)}/${id}`;
    const L = PROBES.visibility[id].insertion_offset_m;
    const clip = await prepareAmitSignalClip(prefix, { release: "4.3", movement: { approach: "A", exit: "C" }, insertionOffsetM: L });
    const rows = amitInsertionEntries(clip);
    const stop = compileDirectedLine(clip.observation.stop);
    const source = await loadAmitReplay(prefix, { release: "4.3" });
    const first = new Map();
    let firstTick = null;
    for await (const frame of source.frames()) {
      if (frame.agents.length && firstTick === null) firstTick = frame.tick;
      for (const agent of frame.agents) {
        if (agent.valid !== true || first.has(agent.id)) continue;
        const distance = -stop.project([agent.source_front_xy_m[0], -agent.source_front_xy_m[1], agent.position_m[2]]).distance;
        first.set(agent.id, { distance, firstFrame: frame.tick === firstTick });
      }
    }
    const expected = rows.map(row => {
      const seen = first.get(row.agent_id);
      assert.ok(seen, `${row.agent_id} has a first observation`);
      return seen.distance >= L && !seen.firstFrame ? "insertion" : "line12";
    });
    const disagree = rows.filter((row, i) => row.line !== expected[i]).map(row => `${row.agent_id} ${row.line} at ${first.get(row.agent_id).distance.toFixed(2)} m`);
    assert.deepEqual(disagree, []);
    // L is the 5th percentile of first-seen distance (R18), so most vehicles are inserted at L.
    assert.ok(rows.filter(row => row.line === "insertion").length > 0.9 * rows.length);
  });
}
