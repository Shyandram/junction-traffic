import assert from "node:assert/strict";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { readAmitFrames, scanAmitTracks } from "./amit-trajectories.mjs";
import { ReplayWorld } from "./replay.mjs";

const HEADER = "Timestep,Frame,Vehicle ID,Front X,Front Y,Rear X,Rear Y,Length,Width,Speed,Acceleration,intersection in,intersection out,class";
const stepNs = 100_100_100;
const row = (time, frame, id, type = "c", precision = "3,6,3,2,4,1.5,5,-1.2,AI,CO") =>
  `${time},${frame},${id},${precision},${type}`;

async function fixture(t, rows, header = HEADER) {
  const directory = await mkdtemp(join(tmpdir(), "junction-amit-fixture-"));
  const file = join(directory, "tracks.csv");
  await writeFile(file, `\uFEFF${[header, ...rows, ""].join("\r\n")}`);
  t.after(async () => {
    await unlink(file);
    await rmdir(directory);
  });
  return file;
}

async function collect(file, profile) {
  const frames = [];
  for await (const frame of readAmitFrames(file, profile)) frames.push(frame);
  return frames;
}

test("reads the source frame clock, actor orientation and raw observation metadata", async t => {
  const file = await fixture(t, [row("0.10", 1, 7), row("0.1", 1, 8, "m"), row("0.2", 2, 7),
    row("0.2", 2, 9, "p"), row("0.3", 3, 10, "t"), row("0.3", 3, 11, "?")]);
  const profile = await scanAmitTracks(file);
  const { first_frame, last_frame, frame_zero, duration_ticks, step_ns, source_time_offset_ns, row_count,
    observation_frames, track_segments, missing_frames, observations_by_source_class } = profile;
  assert.deepEqual({ first_frame, last_frame, frame_zero, duration_ticks, step_ns, source_time_offset_ns, row_count,
    observation_frames, track_segments, missing_frames, observations_by_source_class }, {
    first_frame: 1, last_frame: 3, frame_zero: 0, duration_ticks: 3, step_ns: stepNs, source_time_offset_ns: 0,
    row_count: 6, observation_frames: 3, track_segments: 5, missing_frames: 0,
    observations_by_source_class: { c: 2, m: 1, p: 1, t: 1, "?": 1 },
  });
  const frames = await collect(file, profile);
  assert.deepEqual(frames.map(frame => frame.tick), [0, 1, 2, 3]);
  assert.deepEqual(frames[0].agents, []);
  assert.deepEqual(frames.slice(1).flatMap(frame => frame.agents.map(actor => actor.type)),
    ["car", "motorcycle", "car", "pedestrian", "other", "unknown"]);
  const [actor] = frames[1].agents;
  assert.equal(actor.source_track_id, "7");
  assert.equal(actor.length_m, 4);
  assert.equal(actor.width_m, 1.5);
  assert.equal(actor.source_frame, 1);
  assert.equal(actor.source_time_s, 0.1);
  assert.equal(actor.source_entry_label, "AI");
  assert.equal(actor.source_exit_label, "CO");
  assert.deepEqual(actor.source_front_xy_m, [3, 6]);
  assert.deepEqual(actor.source_rear_xy_m, [3, 2]);
  assert.equal(actor.source_speed_mps, 5);
  assert.equal(actor.source_acceleration_mps2, -1.2);
  assert.deepEqual(actor.position_m, [3, -4, 0]);
  assert.equal(actor.yaw_rad, -Math.PI / 2);
  assert.deepEqual(actor.velocity_mps, [0, -5, 0]);
  assert.equal(frames[2].agents[0].id, actor.id);
  assert.deepEqual(frames[2].events.map(event => event.type).sort(), ["despawn", "spawn"]);
});

test("cropped windows rebase to time zero and gaps split identities without fabricating observations", async t => {
  const file = await fixture(t, [row("1.0", 10, "one"), row("1.3", 13, "one"), row("1.4", 14, "one", "m")]);
  const profile = await scanAmitTracks(file);
  assert.equal(profile.frame_zero, 9);
  assert.equal(profile.duration_ticks, 5);
  assert.equal(profile.source_time_offset_ns, 9 * stepNs);
  assert.equal(profile.missing_frames, 2);
  assert.equal(profile.track_segments, 3);
  const frames = await collect(file, profile);
  assert.deepEqual(frames.map(frame => frame.agents.length), [0, 1, 0, 0, 1, 1]);
  assert.equal(frames[2].events[0].type, "despawn");
  assert.deepEqual(frames[3].events, []);
  const identities = frames.flatMap(frame => frame.agents);
  assert.equal(new Set(identities.map(actor => actor.id)).size, 3);
  assert.deepEqual(identities.map(actor => actor.source_track_id), ["one", "one", "one"]);

  const world = new ReplayWorld();
  await world.reset({
    manifest: { schema_version: "0.1", scenario_id: "fixture", site_id: "fixture", coordinate_frame: { axes: "ENU" },
      step_ns: profile.step_ns, duration_ticks: profile.duration_ticks },
    map: { lanes: [], movements: [], stop_lines: [], signal_groups: [] }, signalIntervals: [],
    frames: () => readAmitFrames(file, profile),
  });
  const observations = [];
  let step;
  do {
    step = await world.step();
    observations.push(step.observation.agents.length);
  } while (!step.done);
  assert.deepEqual(observations, [1, 0, 0, 1, 1]);
  assert.equal(step.observation.time_ns, 5 * stepNs);
});

test("keeps degenerate body axes invalid and retains quoted source fields", async t => {
  const degenerate = '2,9,2,9,1,0.5,0,0,"AI,gate","DO"';
  const file = await fixture(t, [row("0.00", 0, "same", "p", degenerate), row("0.1", 1, "same", "p")]);
  const profile = await scanAmitTracks(file);
  assert.equal(profile.unoriented_observations, 1);
  const frames = await collect(file, profile);
  const [actor] = frames[0].agents;
  assert.equal(actor.valid, false);
  assert.equal(actor.position_m, undefined);
  assert.equal(actor.source_entry_label, "AI,gate");
  assert.deepEqual(actor.source_front_xy_m, actor.source_rear_xy_m);
  assert.equal(frames[1].agents[0].id, actor.id);
  assert.equal(frames[1].agents[0].valid, true);
  assert.deepEqual(frames[1].events, []);
});

test("rejects duplicate rows, unordered frames, malformed numeric fields and mismatched source clock", async t => {
  await assert.rejects(scanAmitTracks(await fixture(t, [row("0.1", 1, 1), row("0.10", 1, 1)])), /duplicate.*row 3/i);
  await assert.rejects(scanAmitTracks(await fixture(t, [row("0.2", 2, 1), row("0.1", 1, 1)])), /frame.*order.*row 3/i);
  await assert.rejects(scanAmitTracks(await fixture(t, [row("0.1", 1, 1), row("0.3", 2, 1)])), /source clock/i);
  await assert.rejects(scanAmitTracks(await fixture(t, [row("0.1", 1, 1, "c", "3,2,1,2,4,1,,1,AI,CO")])), /speed.*row 2/i);
  await assert.rejects(scanAmitTracks(await fixture(t, [], "Unexpected header")), /header/i);
});
