import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "../../research/corridor-package.mjs";
import { exportCarla } from "./export.mjs";
import { CARS, GRADE, ROLL_DEG, slopeScene } from "./tools/make-slope-scene.mjs";
import { coreCli } from "./test-helpers.mjs";

test("v08 carla slope scene (pitch/roll sign check): lanes rise 6 %, poses carry nose-up pitch and right-side-down roll", () => {
  const scene = slopeScene();
  assert.equal(scene.map.lanes.length, 4);
  for (const lane of scene.map.lanes) for (const [x, , z] of lane.centerline_m) assert.ok(Math.abs(z - GRADE * x) < 1e-9, `${lane.id} at x=${x}`);
  const west = scene.map.lanes.find(lane => lane.id === "l_down").centerline_m;
  assert.ok(west[0][0] > west.at(-1)[0], "the downhill lane runs toward -x");
  const poses = Object.fromEntries(scene.actions[1].physics.moving.map(row => [row.agent_id, row]));
  const slope = Math.atan(GRADE);
  assert.ok(Math.abs(poses.up.pitch_rad - slope) < 1e-12 && poses.up.roll_rad === 0 && poses.up.yaw_rad === 0);
  assert.ok(Math.abs(poses.down.pitch_rad + slope) < 1e-12 && Math.abs(poses.down.yaw_rad - Math.PI) < 1e-12, "heading west downhill: nose down");
  assert.ok(Math.abs(poses.bank_right.roll_rad - ROLL_DEG * Math.PI / 180) < 1e-12 && poses.bank_left.roll_rad < 0);
  for (const car of CARS) assert.ok(Math.abs(poses[car.id].position_m[2] - GRADE * poses[car.id].position_m[0]) < 1e-9, `${car.id} stands on its lane`);
});

test("v08 carla slope scene through the C++ core and the exporter: pitch and roll reach trajectories.json, the xodr climbs 6 %", { skip: coreCli() ? false : "JUNCTION_CORE_CLI is not set" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "v08-carla-slope-"));
  try {
    await writeCorridorPackage(slopeScene(), join(dir, "pkg"));
    const run = spawnSync(coreCli(), [join(dir, "pkg"), "--actions", join(dir, "pkg", "actions.jsonl")], { encoding: "utf8", maxBuffer: 256 << 20 });
    assert.equal(run.status, 0, run.stderr.slice(0, 400));
    writeFileSync(join(dir, "replay.jsonl"), run.stdout);
    await exportCarla({ replay: join(dir, "replay.jsonl"), out: join(dir, "out") });
    const traj = JSON.parse(readFileSync(join(dir, "out", "trajectories.json"), "utf8"));
    const row = Object.fromEntries(traj.ticks.find(tick => tick.tick === 20).a.map(a => [a[0], a]));
    const slope = Math.atan(GRADE);
    assert.ok(Math.abs(row.up[6] - slope) < 1e-4 && row.up[7] === 0);
    assert.ok(Math.abs(row.down[6] + slope) < 1e-4 && Math.abs(Math.abs(row.down[4]) - Math.PI) < 1e-4);
    assert.ok(Math.abs(row.bank_right[7] - ROLL_DEG * Math.PI / 180) < 1e-4 && Math.abs(row.bank_left[7] + ROLL_DEG * Math.PI / 180) < 1e-4);
    assert.match(readFileSync(join(dir, "out", "map.xodr"), "utf8"), /<elevation s="0" a="0" b="0\.06"/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
