import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { toCarlaTransform } from "./frame.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const hasPython = spawnSync("python3", ["--version"]).status === 0;
const skip = hasPython ? false : "python3 is not installed";

function makeExport() {
  const dir = mkdtempSync(join(tmpdir(), "v08-carla-replay-"));
  writeFileSync(join(dir, "map.xodr"), '<?xml version="1.0" encoding="UTF-8"?>\n<OpenDRIVE><header revMajor="1" revMinor="4"/></OpenDRIVE>\n');
  const rows = (tick, a) => ({ tick, time_s: tick * 0.1, a });
  const traj = {
    format: "junction-carla-trajectories-v1", dt_s: 0.1,
    actors: {
      c1: { type: "car" }, m1: { type: "motorcycle" }, b1: { type: "bicycle" }, p1: { type: "pedestrian" }, h1: { type: "heavy_vehicle" }, x1: { type: "bus" },
    },
    ticks: [
      rows(0, [["c1", 10, 20, 0, 0.5, 5, 0, 0], ["m1", 0, 0, 0, 0, 3, 0, 0], ["b1", 1, 1, 0, 0, 1, 0, 0], ["p1", 2, 3, 0, 1.0, 1, 0, 0]]),
      rows(1, [["c1", 11, 20.5, 0, 0.5, 5, 0, 0], ["m1", 0.3, 0, 0, 0, 3, 0, 0], ["p1", 2, 3.1, 0, 1.0, 1, 0, 0], ["h1", -5, 5, 0, Math.PI / 2, 2, 0, 0]]),
      rows(2, [["c1", 12, 21, 0, 0.5, 5, 0, 0], ["h1", -5, 5.2, 0, Math.PI / 2, 2, 0, 0]]),
    ],
  };
  writeFileSync(join(dir, "trajectories.json"), JSON.stringify(traj));
  return { dir, traj };
}

function runStub(args) {
  const out = spawnSync("python3", [join(HERE, "replay_stub_check.py"), ...args], { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(out.status, 0, out.stderr);
  const line = out.stdout.split("\n").find(l => l.startsWith("RESULT "));
  return { ...JSON.parse(line.slice(7)), stderr: out.stderr };
}

test("v08 carla replay.py compiles and imports only carla + the standard library", { skip }, () => {
  const compile = spawnSync("python3", ["-m", "py_compile", join(HERE, "replay.py")], { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(compile.status, 0, compile.stderr);
  const source = spawnSync("python3", ["-c", `import ast,sys;t=ast.parse(open(sys.argv[1]).read());print(sorted({n.names[0].name.split('.')[0] for n in ast.walk(t) if isinstance(n,(ast.Import,ast.ImportFrom)) and n.names for n in [n]} | {n.module.split('.')[0] for n in ast.walk(t) if isinstance(n,ast.ImportFrom)}))`, join(HERE, "replay.py")], { encoding: "utf8" });
  const modules = JSON.parse(source.stdout.replace(/'/g, '"'));
  assert.deepEqual(modules, ["argparse", "carla", "json", "math", "os", "sys", "time"]);
  for (const f of ["__pycache__"]) if (existsSync(join(HERE, f))) rmSync(join(HERE, f), { recursive: true, force: true });
});

test("v08 carla replay control flow against a fake carla: map first, sync mode at dt, spawn once with physics off, teleport every tick, destroy on exit", { skip }, () => {
  const { dir, traj } = makeExport();
  try {
    const { stats, log, stderr } = runStub(["--dir", dir, "--record", "demo", "--follow", "c1"]);
    const names = log.map(r => r[0]);
    assert.equal(names[0], "Client");
    assert.deepEqual(log[0].slice(1), ["127.0.0.1", 2000]);
    assert.equal(names.indexOf("generate_opendrive_world"), 2, "timeout is set before the map is generated");
    const gen = log.find(r => r[0] === "generate_opendrive_world");
    assert.equal(gen[2], true, "the xodr text is passed (not a path)");
    assert.equal(gen[3], 2.0);
    const sync = log.find(r => r[0] === "apply_settings");
    assert.deepEqual(sync.slice(1), [true, 0.1], "synchronous mode with fixed_delta_seconds = dt");
    assert.ok(names.indexOf("start_recorder") > names.indexOf("apply_settings"));
    assert.deepEqual(log.find(r => r[0] === "start_recorder").slice(1), ["demo", true]);
    assert.equal(names.filter(n => n === "tick").length, traj.ticks.length);
    assert.equal(stats.ticks, 3);
    // c1, m1, p1, h1 spawn; bicycle has no blueprint in the fake server and bus is never present; each spawn is followed by physics off
    assert.equal(stats.spawned, 4);
    assert.equal(stats.no_blueprint, 1);
    assert.match(stderr, /no blueprint for type bicycle/);
    const spawns = log.filter(r => r[0] === "try_spawn_actor");
    assert.deepEqual(spawns.map(r => r[1]), ["vehicle.tesla.model3", "vehicle.kawasaki.ninja", "walker.pedestrian.0001", "vehicle.carlamotors.carlacola"]);
    assert.equal(log.filter(r => r[0] === "set_simulate_physics").every(r => r[2] === false), true);
    assert.equal(log.filter(r => r[0] === "set_simulate_physics").length, 4);
    // actors spawn in private slots 500 m below the map (no overlap check against queued neighbours), then set_transform
    // places them: c1 at tick 0 -> (10, -20, yaw -deg(0.5))
    const expected = toCarlaTransform({ x: 10, y: 20, z: 0, yaw: 0.5 });
    assert.deepEqual(spawns.map(r => r.slice(2)), [[0, 0, -500], [20, 0, -500], [40, 0, -500], [60, 0, -500]]);
    const c1Moves = log.filter(r => r[0] === "set_transform" && r[1] === 1);
    assert.equal(c1Moves.length, 3);
    assert.ok(Math.abs(c1Moves[0][5] - expected.rotation.yaw) < 1e-9);
    assert.deepEqual(c1Moves.map(r => [r[2], r[3]]), [[10, -20], [11, -20.5], [12, -21]]);
    // a person who leaves the scene is destroyed when absent; the rest on shutdown
    const destroys = log.filter(r => r[0] === "destroy").map(r => r[1]);
    assert.equal(destroys.length, 4);
    assert.ok(names.indexOf("stop_recorder") > names.lastIndexOf("tick"));
    assert.deepEqual(log.at(-1), ["apply_settings", false, 0.0], "original settings restored");
    // spectator (serial 0) follows c1: behind it and above, in the CARLA frame
    const cam = log.filter(r => r[0] === "set_transform" && r[1] === 0);
    assert.equal(cam.length, 3);
    assert.equal(cam[0][4], 5);
    assert.ok(cam[0][2] < 10 && Math.abs(cam[0][5] - expected.rotation.yaw) < 1e-9);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("v08 carla replay lifts a walker by half its height (origin in the middle of the body) and leaves vehicles on the exported z", { skip }, () => {
  const { dir } = makeExport();
  try {
    const { log } = runStub(["--dir", dir, "--follow", "none"]);
    const spawned = log.filter(r => r[0] === "try_spawn_actor").map(r => r[1]);
    const zOf = bp => { const serial = spawned.indexOf(bp) + 1; return log.filter(r => r[0] === "set_transform" && r[1] === serial).map(r => r[4]); };
    assert.deepEqual(zOf("walker.pedestrian.0001"), [0.9, 0.9], "the exported z is the ground under the person; the fake walker box is 0.9 m half height");
    assert.deepEqual(zOf("vehicle.tesla.model3"), [0, 0, 0]);
    assert.deepEqual(zOf("vehicle.kawasaki.ninja"), [0, 0]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("v08 carla replay options: --blueprint override, --max-ticks, --follow none, unknown override rejected", { skip }, () => {
  const { dir } = makeExport();
  try {
    const { stats, log } = runStub(["--dir", dir, "--blueprint", "car=vehicle.audi.tt", "--max-ticks", "1", "--follow", "none"]);
    assert.equal(stats.ticks, 1);
    assert.equal(log.find(r => r[0] === "try_spawn_actor")[1], "vehicle.audi.tt");
    assert.equal(log.some(r => r[0] === "set_transform" && r[1] === 0), false, "no spectator movement");
    assert.equal(log.some(r => r[0] === "start_recorder"), false);
    const bad = spawnSync("python3", [join(HERE, "replay_stub_check.py"), "--dir", dir, "--blueprint", "car"], { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /TYPE=BLUEPRINT_ID/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("v08 carla replay.py rejects a trajectories file of another format", { skip }, () => {
  const { dir } = makeExport();
  try {
    writeFileSync(join(dir, "trajectories.json"), JSON.stringify({ format: "other" }));
    const bad = spawnSync("python3", [join(HERE, "replay_stub_check.py"), "--dir", dir], { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /junction-carla-trajectories-v1/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
