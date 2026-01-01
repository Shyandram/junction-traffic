import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { replaySignals } from "../studio/js/sources/replay-signals.js";

const prefix = "A03-01";
const reference = {
  TRJ: [
    "Timestep,Frame,Vehicle ID,Front X,Front Y,Rear X,Rear Y,Length,Width,Speed,Acceleration,intersection in,intersection out,class",
    "0.1,1,1,-0.4,1,-4.9,1,4.5,1.8,4,0,AI,CO,c",
    "0.1,1,2,-0.3,1.5,-2.2,1.5,1.9,0.7,3,0,AI,CO,m",
    "0.1,1,3,-0.2,4,-2.1,4,1.9,0.7,3,0,AI,CO,m",
    "0.2,2,1,0.2,1,-4.3,1,4.5,1.8,4,0,AI,CO,c",
    "0.2,2,2,0.3,1.5,-1.6,1.5,1.9,0.7,3,0,AI,CO,m",
    "0.2,2,3,0.4,4,-1.5,4,1.9,0.7,3,0,AI,CO,m",
    "0.3,3,2,0.6,1.5,-1.3,1.5,1.9,0.7,3,0,AI,CO,m",
  ],
  linemarking: ["stopline,,,,", "Direction,X1,Y1,X2,Y2", "A,0,0,0,2", ",,,,",
    "exitline,,,,", "Direction,X1,Y1,X2,Y2", "C,3,0,3,2"],
  signal: ["Timestep,Duration,AL,AT,AR,BL,BT,BR,CL,CT,CR,DL,DT,DR", "0,1,r,g,r,r,r,r,r,r,r,-,-,-"],
};

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "junction-amit-"));
  t.after(async () => {
    for (const file of await readdir(directory)) await unlink(join(directory, file));
    await rmdir(directory);
  });
  for (const [kind, lines] of Object.entries(reference)) await writeFile(join(directory, `${prefix}_${kind}.csv`), lines.join("\n") + "\n");
  return join(directory, prefix);
}

function run(recording, args) {
  return spawnSync(process.execPath, ["research/amit-replay-cli.mjs", recording, "--release", "4.3", ...args], { encoding: "utf8" });
}

test("replays measured positions and signal indications in the shared JSONL protocol", async t => {
  const result = run(await fixture(t), ["--stream"]);
  assert.equal(result.status, 0, result.stderr);
  const [scene, ...frames] = result.stdout.trim().split(/\r?\n/).map(JSON.parse);
  let signals = {};
  for (const frame of frames) frame.observation.signals = signals = replaySignals(frame.observation, signals);
  assert.equal(scene.manifest.source.dataset, "AMIT-SI");
  assert.equal(scene.manifest.source.release, "4.3");
  assert.equal(scene.manifest.source.recording_id, "A03-01");
  assert.equal(scene.manifest.coordinate_frame.origin, null);
  assert.equal(scene.map.stop_lines[0].id, "stopline:A");
  assert.equal(frames[1].observation.agents.length, 3);
  assert.equal(frames[1].observation.agents[0].position_m[1], -1);
  assert.equal(frames[1].observation.signals.AT.state, "green");
  assert.equal(frames.at(-1).observation.tick, 3);
  assert.equal(frames.at(-1).done, true);
  const svg = spawnSync(process.execPath, ["research/view-scene.mjs", "--tick", "1"], { encoding: "utf8", input: result.stdout });
  assert.equal(svg.status, 0, svg.stderr);
  assert.match(svg.stdout, /Top · Local X–Y/);
  assert.match(svg.stdout, /<title>exitline:C<\/title>/);
  assert.doesNotMatch(svg.stdout, /East–North|m ENU/);
});

test("counts a measured front crossing only when direction, finite line and labels all match", async t => {
  const recording = await fixture(t);
  const args = ["--approach", "A", "--exit", "CO", "--toward", "1,0"];
  const result = run(recording, args);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.method, "amit-directed-stopline-front-v1");
  assert.deepEqual(report.by_type.car, { labeled_tracks: 1, observed_stopline_crossings: 1 });
  assert.deepEqual(report.by_type.motorcycle, { labeled_tracks: 2, observed_stopline_crossings: 1 });
  const reversed = run(recording, [...args.slice(0, -2), "--toward=-1,0"]);
  assert.equal(reversed.status, 0, reversed.stderr);
  assert.equal(JSON.parse(reversed.stdout).by_type.car.observed_stopline_crossings, 0);
});

test("the field filtering report states its measurement geometry and no rate for incomplete outcomes", async t => {
  const recording = await fixture(t);
  const output = run(recording, ["--filtering-strip", "15"]);
  assert.equal(output.status, 0, output.stderr);
  const report = JSON.parse(output.stdout);
  assert.equal(report.method, "amit-filtering-strip-v1");
  assert.deepEqual(report.analysis_strip.centerline_m, [[-15, -1, 0], [0, -1, 0]]);
  assert.equal(report.analysis_strip.width_m, 2);
  assert.equal(report.entry, "AI");
  assert.equal(report.exit, "CO");
  assert.equal(report.outcome_observed_pairs, 0);
  assert.equal(report.pass_fraction_among_observed_outcomes, null);
});
