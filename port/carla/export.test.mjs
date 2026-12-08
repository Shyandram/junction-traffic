import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { exportCarla } from "./export.mjs";
import { extractTrajectories, readReplay } from "./trajectories.mjs";
import { runScenario } from "./test-helpers.mjs";
import { nearestOnPolyline, parseXodr, sampleLanes } from "./xodr-sample.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const skip = process.env.JUNCTION_CORE_CLI && existsSync(process.env.JUNCTION_CORE_CLI) ? false : "JUNCTION_CORE_CLI is not set; the C++ core is needed to produce a synthetic replay";
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const tmp = () => mkdtempSync(join(tmpdir(), "v08-carla-out-"));
const cleanup = dir => { if (dir && dir.startsWith(tmpdir())) rmSync(dir, { recursive: true, force: true }); };
const HALF_WIDTH_SLACK_M = 0.25;

// distance of every vehicle sample to the nearest exported lane centre, minus half that lane's width
function worstExcess(xodr, traj) {
  const lanes = sampleLanes(parseXodr(xodr), 0.5);
  let worst = -Infinity, n = 0;
  for (const t of traj.ticks) for (const r of t.a) {
    if (traj.actors[r[0]].type === "pedestrian") continue;
    let best = { d: Infinity, width: 3 };
    for (const lane of lanes) { const q = nearestOnPolyline(lane.centre, [r[1], r[2]]); if (q.d < best.d) best = q; }
    worst = Math.max(worst, best.d - best.width / 2); n++;
  }
  return { worst, n };
}

for (const name of ["straight", "multilane", "crossing", "merge", "bend"]) {
  test(`v08 carla ${name}: exported trajectories sit on the exported lanes (<= half width + ${HALF_WIDTH_SLACK_M} m)`, { skip }, async () => {
    const run = runScenario(name);
    const out = tmp();
    try {
      const manifest = await exportCarla({ replay: run.replay, out });
      const traj = JSON.parse(readFileSync(join(out, "trajectories.json"), "utf8"));
      const xodr = readFileSync(join(out, "map.xodr"), "utf8");
      assert.ok(manifest.actors > 0 && manifest.ticks > 100, `${name}: ${manifest.actors} actors, ${manifest.ticks} ticks`);
      const { worst, n } = worstExcess(xodr, traj);
      assert.ok(n > 500, `${n} vehicle samples`);
      assert.ok(worst <= HALF_WIDTH_SLACK_M, `${name}: worst excess ${worst} m`);
      if (process.env.V08_VERBOSE) console.log(`${name}: ${n} samples, worst excess over half width ${worst.toFixed(4)} m`);
      // negative control: the same check must fail when every position is shifted 10 m sideways
      const shifted = { ...traj, ticks: traj.ticks.map(t => ({ ...t, a: t.a.map(r => [r[0], r[1], r[2] + 10, ...r.slice(3)]) })) };
      assert.ok(worstExcess(xodr, shifted).worst > HALF_WIDTH_SLACK_M, "the lane check detects a 10 m offset");
      assert.equal(manifest.lane_fit.within_half_width_plus_tol, manifest.lane_fit.samples);
    } finally { cleanup(run.dir); cleanup(out); }
  });
}

test("v08 carla export writes the documented files, hashes, frame, dt and counts", { skip }, async () => {
  const run = runScenario("crossing");
  const out = tmp();
  try {
    const manifest = await exportCarla({ replay: run.replay, packagePath: run.packageDir, out, csv: true });
    for (const f of ["map.xodr", "trajectories.json", "trajectories.csv", "map-index.json", "manifest.json"]) assert.ok(existsSync(join(out, f)), f);
    assert.equal(manifest.source.replay_sha256, sha(readFileSync(run.replay)));
    assert.equal(manifest.source.map_sha256, sha(readFileSync(join(run.packageDir, "map.json"))));
    assert.match(manifest.source.map_from, /^package:map\.json$/);
    assert.equal(manifest.outputs["map.xodr"], sha(readFileSync(join(out, "map.xodr"))));
    assert.equal(manifest.outputs["trajectories.json"], sha(readFileSync(join(out, "trajectories.json"))));
    assert.equal(manifest.dt_s, 0.1);
    assert.ok(manifest.approximations.length >= 6);
    assert.match(manifest.frame.carla, /-y/);
    assert.match(manifest.verification, /checked in CARLA 0.9.15 on synthetic scenes/);
    const rep = await readReplay(run.replay);
    const traj = extractTrajectories(rep);
    assert.equal(manifest.ticks, rep.frames.length);
    assert.equal(manifest.actors, Object.keys(traj.actors).length);
    assert.equal(manifest.actor_types.car + (manifest.actor_types.motorcycle ?? 0), manifest.actors);
    const csv = readFileSync(join(out, "trajectories.csv"), "utf8").trim().split("\n");
    assert.equal(csv[0], "tick,time_s,id,type,x_m,y_m,z_m,yaw_rad,speed_mps,pitch_rad,roll_rad");
    assert.equal(csv.length - 1, traj.ticks.reduce((n, t) => n + t.a.length, 0));
    // the package map and the map embedded in the replay give the same .xodr
    const out2 = tmp();
    try {
      const again = await exportCarla({ replay: run.replay, out: out2 });
      assert.equal(again.outputs["map.xodr"], manifest.outputs["map.xodr"]);
    } finally { cleanup(out2); }
  } finally { cleanup(run.dir); cleanup(out); }
});

test("v08 carla export is deterministic: same replay, same bytes", { skip }, async () => {
  const run = runScenario("straight");
  const a = tmp(), b = tmp();
  try {
    await exportCarla({ replay: run.replay, out: a });
    await exportCarla({ replay: run.replay, out: b });
    for (const f of ["map.xodr", "trajectories.json", "map-index.json", "manifest.json"]) assert.equal(readFileSync(join(a, f), "utf8"), readFileSync(join(b, f), "utf8"), f);
  } finally { cleanup(run.dir); cleanup(a); cleanup(b); }
});

test("v08 carla export CLI runs end to end and reports errors", { skip }, () => {
  const run = runScenario("straight");
  const out = tmp();
  try {
    const ok = spawnSync("node", [join(HERE, "export.mjs"), "--replay", run.replay, "--package", run.packageDir, "--out", out], { encoding: "utf8" });
    assert.equal(ok.status, 0, ok.stderr);
    assert.ok(JSON.parse(ok.stdout).map.roads >= 1);
    assert.ok(existsSync(join(out, "manifest.json")));
    const bad = spawnSync("node", [join(HERE, "export.mjs"), "--out", out], { encoding: "utf8" });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /usage/);
  } finally { cleanup(run.dir); cleanup(out); }
});

test("v08 carla trajectories: invalid agents are skipped, speed is |velocity|, optional pitch and roll default to 0", () => {
  const scene = { type: "scene", manifest: { step_ns: 50_000_000 }, map: { lanes: [] } };
  const frames = [{ type: "frame", observation: { tick: 3, time_ns: 150_000_000, agents: [
    { id: "a", type: "car", valid: true, position_m: [1, 2, 0.5], yaw_rad: 0.25, velocity_mps: [3, 4, 0], length_m: 4.6, width_m: 1.8 },
    { id: "b", type: "car", valid: false, position_m: [0, 0, 0], yaw_rad: 0, velocity_mps: [0, 0, 0] },
    { id: "p", type: "pedestrian", valid: true, position_m: [5, 5, 0], yaw_rad: 1, velocity_mps: [1, 0, 0], pitch_rad: 0.1 },
  ] } }];
  const t = extractTrajectories({ scene, frames });
  assert.equal(t.dt_s, 0.05);
  assert.equal(t.ticks[0].tick, 3);
  assert.equal(t.ticks[0].a.length, 2);
  assert.deepEqual(t.ticks[0].a[0], ["a", 1, 2, 0.5, 0.25, 5, 0, 0]);
  assert.equal(t.ticks[0].a[1][6], 0.1);
  assert.equal(t.skipped.invalid, 1);
  assert.equal(t.actors.a.length_m, 4.6);
  assert.throws(() => extractTrajectories({ scene: { manifest: {} }, frames }), /step_ns/);
});
