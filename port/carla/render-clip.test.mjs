import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";

const HERE = new URL(".", import.meta.url).pathname;
const hasPython = spawnSync("python3", ["--version"]).status === 0;
const skip = hasPython ? false : "python3 is not installed";
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test("v08 carla render_clip helpers: tick interpolation, shortest-arc yaw, jump hold, camera path in the bridge frame", { skip }, () => {
  const run = spawnSync("python3", [join(HERE, "render_clip_check.py")], { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout.split("\n").find(l => l.startsWith("RESULT ")).slice(7));
  // halfway between ticks 0 and 1: positions average, yaw 3.0 -> -3.0 goes through pi (the short way, 6 rad would be the long way), pitch averages
  close(out.mid.a_x, 0.5); close(out.mid.a_y, 1.0); close(out.mid.a_pitch, 0.05);
  assert.ok(Math.abs(out.mid.a_yaw) > 3.0 && Math.abs(out.mid.a_yaw) < Math.PI + 0.2, `yaw ${out.mid.a_yaw}`);
  close(out.mid.b_x, 0.0);            // b jumps 50 m between ticks: held, not slid across the map
  assert.equal(out.mid.c_present, true); // c leaves at tick 1: kept until then
  assert.deepEqual(out.mid.ids, ["a", "b", "c"]);
  assert.equal(out.exact, 1);
  assert.equal(out.end, 2);
  assert.equal(out.past, null);
  close(out.angle[1], 0.25);
  // camera: looks along +x from above -> pitch -atan(10/10); a point to the ENU north (+y) is to the CARLA right/-y, yaw -90; south is +90
  close(out.look[0][0], -45, 1e-9); close(out.look[0][1], 0);
  close(out.look[1][1], -90, 1e-9);
  close(out.look[2][1], 90, 1e-9);
  assert.deepEqual(out.cam_start[0], [0, 0, 10]);
  assert.deepEqual(out.cam_start[1], [0, 0, 10]);
  close(out.cam_start[2][1], 10);     // smoothstep(0.5) = 0.5
  assert.deepEqual(out.cam_start[3], [0, 20, 10]);
  assert.deepEqual(out.cam_start[4], [0, 20, 10]);
  assert.deepEqual(out.cam_tf, [0, -20]); // CARLA y is -ENU y
});
