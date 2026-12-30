import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { SessionError, createCoreSandboxRoutes, createSessionManager, mergeActions } from "./core-session.mjs";
import { createSandboxPackages } from "./builder/sandbox-open.mjs";
import { canonicalJson } from "./lab/provenance.mjs";

const CLI = process.env.JUNCTION_CORE_CLI;
const real = { skip: CLI ? false : "JUNCTION_CORE_CLI is not set" };
const root = new URL("../", import.meta.url).pathname;
const work = mkdtempSync(join(tmpdir(), "v06-core-session-"));
after(() => rmSync(work, { recursive: true, force: true }));

// T0 smoke package "signal" (3601 frames), written by the existing exporter; the frames below are only the first ones.
const signalDir = join(work, "signal");
if (CLI) {
  const exported = spawnSync(process.execPath, [join(root, "native/core/world/smoke/export-signal-scene.mjs"), signalDir], { cwd: root });
  assert.equal(exported.status, 0, String(exported.stderr));
}

// A stand-in core for the cases a real core cannot show: failures, ignoring EOF, finishing by itself.
const fakeScript = join(work, "fake-core.mjs");
writeFileSync(fakeScript, `
const mode = process.argv[2];
const out = row => process.stdout.write(JSON.stringify(row) + "\\n");
out({ type: "scene" });
out({ type: "frame", observation: { tick: 0 }, events: [], done: false });
let tick = 0;
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", text => {
  buffer += text;
  let at;
  while ((at = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    tick += 1;
    if (mode === "fail") { process.stderr.write("boom: the core broke at tick " + tick + "\\n"); process.exit(3); }
    if (mode === "silent") continue;
    const done = mode === "finish" && tick === 3;
    out({ type: "frame", observation: { tick }, events: [{ type: "e", tick, action: JSON.parse(line) }], done });
    if (done) process.exit(0);
  }
});
process.stdin.on("end", () => {
  if (mode === "ignore-eof") { setInterval(() => {}, 1000); return; }
  if (mode === "eof-other") { process.stderr.write("segmentation fault\\n"); process.exit(1); }
  if (mode === "eof-code2") { process.stderr.write("Missing boundary action for target tick " + (tick + 1) + "\\n"); process.exit(2); }
  process.stderr.write("Missing boundary action for target tick " + (tick + 1) + "\\n");
  process.exit(1);
});
if (mode === "ignore-eof") process.on("SIGTERM", () => {});
`);
const fakeSpawn = mode => (cmd, args, options) => spawn(process.execPath, [fakeScript, mode], options);
const fake = (mode, options = {}) => createSessionManager({ coreCli: "fake", spawnFn: fakeSpawn(mode), killGraceMs: 300, ...options });

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const recorded = () => {
  const children = [];
  const killed = [];
  const spawnFn = (cmd, args, options) => {
    const child = spawn(cmd, args, options);
    const kill = child.kill.bind(child);
    child.kill = signal => { killed.push(signal); return kill(signal); };
    children.push(child);
    return child;
  };
  return { children, killed, spawnFn };
};
const hashFrames = frames => createHash("sha256").update(frames.map(row => JSON.stringify(row)).join("\n")).digest("hex");
// Offline frames carry signals as deltas and stdin frames carry them whole (WorldFrameWriter(out, !stdin_actions)); every other field is compared.
const comparable = row => { const copy = structuredClone(row); delete copy.observation?.signals; delete copy.observation?.signals_delta; return copy; };

test("v06 open then step 20 ticks returns 20 frames whose ticks are 1 to 20 and equals the offline run frame for frame", real, async () => {
  const manager = createSessionManager({ coreCli: CLI });
  try {
    const opened = await manager.open({ packageDir: signalDir });
    assert.equal(opened.scene.type, "scene");
    assert.equal(opened.frame.observation.tick, 0);
    assert.deepEqual(opened.unmapped, []);
    const frames = [];
    for (let batch = 0; batch < 2; batch += 1) frames.push(...(await manager.step(opened.id, { ticks: 10 })).frames);
    assert.deepEqual(frames.map(row => row.observation.tick), Array.from({ length: 20 }, (_, index) => index + 1));
    const offline = spawnSync(CLI, [signalDir, "--vehicle-lights"], { maxBuffer: 1 << 28 }).stdout.toString().split("\n").slice(0, 22).map(line => JSON.parse(line));
    assert.deepEqual(comparable(opened.scene), comparable(offline[0]));
    assert.deepEqual([opened.frame, ...frames].map(comparable), offline.slice(1).map(comparable));
  } finally { await manager.dispose(); }
});

test("v06 step above maxBatchTicks is truncated and says so", real, async () => {
  const manager = createSessionManager({ coreCli: CLI });
  try {
    const { id } = await manager.open({ packageDir: signalDir });
    const reply = await manager.step(id, { ticks: 25 });
    assert.equal(reply.frames.length, 10);
    assert.equal(reply.truncated, true);
    assert.equal(reply.requested_ticks, 25);
    assert.equal(reply.max_batch_ticks, 10);
    assert.equal((await manager.step(id, { ticks: 3 })).truncated, undefined);
    await assert.rejects(manager.step(id, { ticks: 0 }), { code: "bad_request" });
  } finally { await manager.dispose(); }
});

test("v06 a fifth open is refused with session_limit and does not spawn a process", real, async () => {
  const log = recorded();
  const manager = createSessionManager({ coreCli: CLI, spawnFn: log.spawnFn });
  try {
    for (let index = 0; index < 4; index += 1) await manager.open({ packageDir: signalDir });
    assert.equal(log.children.length, 4);
    await assert.rejects(manager.open({ packageDir: signalDir }), { code: "session_limit", status: 429 });
    assert.equal(log.children.length, 4);
  } finally { await manager.dispose(); }
});

test("v06 close ends the child by closing stdin, without a signal", real, async () => {
  const log = recorded();
  const manager = createSessionManager({ coreCli: CLI, spawnFn: log.spawnFn });
  const { id } = await manager.open({ packageDir: signalDir });
  await manager.step(id, { ticks: 2 });
  const [child] = log.children;
  const result = await manager.close(id);
  assert.deepEqual(log.killed, []);
  assert.equal(child.signalCode, null);
  assert.equal(alive(child.pid), false);
  assert.equal(result.clean, true);
  assert.equal(result.forced, false);
  assert.equal(result.exit_code, 1); // the EOF exit of the real core is a normal close
  await manager.dispose();
});

test("v06 idle timeout ends the child process", real, async () => {
  let now = 1_000_000;
  const log = recorded();
  const manager = createSessionManager({ coreCli: CLI, spawnFn: log.spawnFn, clock: { now: () => now } });
  try {
    const { id } = await manager.open({ packageDir: signalDir });
    const [child] = log.children;
    now += 299_000;
    assert.deepEqual(manager.sweep(), []);
    assert.equal(alive(child.pid), true);
    now += 2_000; // 301 s idle, idleMs is 300000
    assert.deepEqual(manager.sweep(), [id]);
    await once(child, "close");
    assert.equal(alive(child.pid), false);
    await assert.rejects(manager.step(id, { ticks: 1 }), { code: "unknown_session" });
  } finally { await manager.dispose(); }
});

test("v06 a child that ignores stdin EOF is killed after killGraceMs", async () => {
  const manager = fake("ignore-eof", { killGraceMs: 300 });
  const { id } = await manager.open({ packageDir: "x" });
  const started = Date.now();
  const result = await manager.close(id);
  const waited = Date.now() - started;
  assert.equal(result.forced, true);
  assert.equal(result.signal, "SIGKILL");
  assert.ok(waited >= 280, `killed after ${waited} ms`);
  assert.ok(waited < 2000, `killed after ${waited} ms`);
  await manager.dispose();
});

test("v06 dispose called from the server shutdown leaves no child process and registers no second signal handler", async () => {
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  const before = signals.map(name => process.listenerCount(name));
  const log = [];
  const manager = createSessionManager({ coreCli: "fake", killGraceMs: 300,
    spawnFn: (cmd, args, options) => { const child = spawn(process.execPath, [fakeScript, log.length === 2 ? "ignore-eof" : "ok"], options); log.push(child); return child; } });
  await manager.open({ packageDir: "a" });
  await manager.open({ packageDir: "b" });
  await manager.open({ packageDir: "c" }); // ignores EOF: dispose must still end it
  assert.deepEqual(signals.map(name => process.listenerCount(name)), before);
  await manager.dispose();
  assert.deepEqual(signals.map(name => process.listenerCount(name)), before);
  assert.ok(log.every(child => !alive(child.pid)));
  await assert.rejects(manager.open({ packageDir: "d" }), { code: "disposed" });
  // The server wiring: one dispose after stopLive in shutdown, and the three signal handlers it already had.
  const server = readFileSync(join(root, "studio/server.mjs"), "utf8");
  assert.equal((server.match(/process\.on\("SIG/gu) ?? []).length, 3);
  assert.equal((server.match(/sessions\.dispose\(\)/gu) ?? []).length, 1);
  assert.ok(server.indexOf("sessions.dispose()") > server.lastIndexOf("await stopLive()"));
});

test("v06 a scripter's action is merged with the user's action on every tick of a step", async () => {
  const seen = [];
  const scripter = { next(frame) { seen.push(frame.observation.tick); return frame.observation.tick === 1 ? { accelerations: [{ agent_id: "lead", acceleration_mps2: -4 }] } : null; } };
  const manager = fake("echo", { maxBatchTicks: 10 });
  const { id } = await manager.open({ packageDir: "x", scripter });
  const reply = await manager.step(id, { ticks: 3, action: [{ accelerations: [{ agent_id: "user", acceleration_mps2: 1 }] }, {}, { target_speeds: [{ agent_id: "u2", speed_mps: 3 }] }] });
  assert.deepEqual(seen, [0, 1, 2], "the scripter sees the frame before each tick, starting with the opening frame");
  const actions = reply.frames.map(frame => frame.events[0].action);
  assert.deepEqual(actions[0], { accelerations: [{ agent_id: "user", acceleration_mps2: 1 }] });
  assert.deepEqual(actions[1], { accelerations: [{ agent_id: "lead", acceleration_mps2: -4 }] });
  assert.deepEqual(actions[2], { target_speeds: [{ agent_id: "u2", speed_mps: 3 }] });
  await manager.dispose();
});

test("v06 mergeActions joins lists, keeps the user's value on a clash and does not modify its inputs", () => {
  const user = { accelerations: [{ agent_id: "a", acceleration_mps2: 1 }], target_tick: 5 };
  const script = { accelerations: [{ agent_id: "b", acceleration_mps2: -2 }], target_tick: 9, speed_caps: [{ agent_id: "c", max_speed_mps: 0 }] };
  const merged = mergeActions(user, script);
  assert.deepEqual(merged.accelerations.map(row => row.agent_id), ["a", "b"]);
  assert.equal(merged.target_tick, 5);
  assert.deepEqual(merged.speed_caps, [{ agent_id: "c", max_speed_mps: 0 }]);
  assert.deepEqual(user.accelerations.length, 1);
  assert.deepEqual(mergeActions({}, null), {});
});

test("v06 a core that exits non-zero ends the session with the exit code and the stderr tail in the error", async () => {
  const manager = fake("fail");
  const { id } = await manager.open({ packageDir: "x" });
  await assert.rejects(manager.step(id, { ticks: 3 }), error => {
    assert.ok(error instanceof SessionError);
    assert.equal(error.code, "core_exit");
    assert.equal(error.exitCode, 3);
    assert.match(error.stderrTail, /boom: the core broke at tick 1/u);
    assert.match(error.message, /3/u);
    assert.match(error.message, /boom/u);
    return true;
  });
  assert.equal(manager.state(id).status, "failed");
  await assert.rejects(manager.step(id, { ticks: 1 }), { code: "core_exit" }); // stays failed
  const closed = await manager.close(id);
  assert.equal(closed.clean, false);
  assert.equal(closed.exit_code, 3);
  await manager.dispose();
});

test("v06 EOF exit 1 with only the missing-action message is a normal close, any other exit after a close request is not", async () => {
  const normal = fake("ok");
  const { id } = await normal.open({ packageDir: "x" });
  assert.equal((await normal.close(id)).clean, true);
  for (const mode of ["eof-other", "eof-code2"]) {
    const manager = fake(mode);
    const opened = await manager.open({ packageDir: "x" });
    const result = await manager.close(opened.id);
    assert.equal(result.clean, false, mode);
    assert.equal(result.forced, false, mode);
    assert.ok(result.error, mode);
  }
});

test("v06 a core that finishes by itself returns done and later steps are refused", async () => {
  const manager = fake("finish");
  const { id } = await manager.open({ packageDir: "x" });
  const reply = await manager.step(id, { ticks: 10 });
  assert.equal(reply.frames.length, 3);
  assert.equal(reply.done, true);
  assert.equal(reply.events.length, 3);
  await assert.rejects(manager.step(id, { ticks: 1 }), { code: "session_done" });
  assert.equal((await manager.close(id)).clean, true);
  await manager.dispose();
});

test("v06 a core that does not answer within the request timeout fails the session and is ended", async () => {
  const log = recorded();
  const manager = createSessionManager({ coreCli: "fake", killGraceMs: 300, requestTimeoutMs: 150,
    spawnFn: (cmd, args, options) => { const child = spawn(process.execPath, [fakeScript, "silent"], options); log.children.push(child); return child; } });
  const { id } = await manager.open({ packageDir: "x" });
  await assert.rejects(manager.step(id, { ticks: 1 }), { code: "timeout", status: 504 });
  await once(log.children[0], "close");
  assert.equal(alive(log.children[0].pid), false);
  await manager.dispose();
});

test("v06 open fails with the exit code and stderr tail when the core refuses the package", real, async () => {
  const manager = createSessionManager({ coreCli: CLI });
  await assert.rejects(manager.open({ packageDir: join(work, "no-such-package") }), error => {
    assert.equal(error.code, "core_exit");
    assert.equal(error.exitCode, 1);
    assert.match(error.stderrTail, /manifest not found/u);
    return true;
  });
  await manager.dispose();
});

// T7: exact save by re-running. frames_sha256 is the stream hash of port/native-backend.mjs (one canonical JSON line per frame).
const streamHash = frames => { const hash = createHash("sha256"); for (const row of frames) hash.update(`${canonicalJson(row)}\n`); return hash.digest("hex"); };
// Steps `count` ticks in batches; `script(tick)` gives the action object for the tick being sent (default `{}`).
async function drive(manager, id, count, script = () => ({})) {
  const frames = [];
  let tick = (await manager.state(id)).tick;
  while (frames.length < count) {
    const size = Math.min(10, count - frames.length);
    const action = Array.from({ length: size }, (_, index) => script(tick + index + 1));
    frames.push(...(await manager.step(id, { ticks: size, action })).frames);
    tick += size;
  }
  return frames;
}
const viaJson = value => JSON.parse(JSON.stringify(value)); // a save file travels as JSON
const SAVE_KEYS = ["actions", "frames_sha256", "package_sha256", "schema", "tick"];

test("v06 save at tick 300 then restore and run 300 more equals one uninterrupted 600-tick run by frames_sha256", real, async () => {
  const manager = createSessionManager({ coreCli: CLI });
  try {
    const first = await manager.open({ packageDir: signalDir });
    const head = await drive(manager, first.id, 300);
    const save = manager.save(first.id);
    await manager.close(first.id);
    assert.deepEqual(Object.keys(save).sort(), SAVE_KEYS);
    assert.equal(save.schema, "core-session-save-v1");
    assert.equal(save.tick, 300);
    assert.equal(save.actions.length, 300);
    assert.deepEqual(save.actions[0], {});
    assert.match(save.package_sha256, /^[0-9a-f]{64}$/u);
    assert.equal(save.frames_sha256, streamHash(head));

    const restored = await manager.open({ packageDir: signalDir, restore: viaJson(save) });
    assert.equal(restored.scene.type, "scene");
    assert.equal(restored.frame.observation.tick, 300);
    assert.deepEqual(restored.frame, head.at(-1));
    const tail = await drive(manager, restored.id, 300);
    const resumed = manager.save(restored.id);

    const straight = await manager.open({ packageDir: signalDir });
    const whole = await drive(manager, straight.id, 600);
    const reference = manager.save(straight.id);
    assert.equal(resumed.tick, 600);
    assert.equal(resumed.frames_sha256, reference.frames_sha256);
    assert.equal(resumed.frames_sha256, streamHash(whole));
    assert.deepEqual(tail, whole.slice(300));
    assert.deepEqual(resumed.actions, reference.actions);
  } finally { await manager.dispose(); }
});

test("v06 the same holds when actions were sent before the save", real, async () => {
  const manager = createSessionManager({ coreCli: CLI });
  try {
    const probe = await manager.open({ packageDir: signalDir });
    const seen = await drive(manager, probe.id, 100);
    const target = seen.at(-1).observation.agents.find(agent => agent.id.startsWith("wave-"))?.id;
    assert.ok(target, "a wave vehicle is on the road at tick 100");
    await manager.close(probe.id);
    // Ticks 101 to 120 hold the vehicle at standstill; every other tick is `{}`.
    const script = tick => (tick > 100 && tick <= 120 ? { speed_caps: [{ agent_id: target, max_speed_mps: 0 }] } : {});

    const straight = await manager.open({ packageDir: signalDir });
    const whole = await drive(manager, straight.id, 200, script);
    const reference = manager.save(straight.id);
    const idle = await manager.open({ packageDir: signalDir });
    const free = await drive(manager, idle.id, 200);
    assert.notEqual(manager.save(idle.id).frames_sha256, reference.frames_sha256, "the speed caps changed the run");

    const first = await manager.open({ packageDir: signalDir });
    await drive(manager, first.id, 120, script);
    const save = viaJson(manager.save(first.id));
    await manager.close(first.id);
    assert.equal(save.actions.length, 120);
    assert.deepEqual(save.actions[0], {});
    assert.deepEqual(save.actions[110], script(111));
    assert.deepEqual(save.actions, reference.actions.slice(0, 120));
    const restored = await manager.open({ packageDir: signalDir, restore: save });
    const tail = await drive(manager, restored.id, 80, script);
    assert.deepEqual(tail, whole.slice(120));
    assert.equal(manager.save(restored.id).frames_sha256, reference.frames_sha256);
    assert.notDeepEqual(whole.at(-1), free.at(-1));
  } finally { await manager.dispose(); }
});

test("v06 save and restore of the crash scene across its scripted brake match the uninterrupted run", real, async () => {
  const pool = createSandboxPackages({ parentDir: work });
  const manager = createSessionManager({ coreCli: CLI });
  const open = async restore => {
    const source = await pool.packageFor("crash", { seed: 2 }, 120);
    assert.ok(source.scripter, "the crash scene has a scripter of its own for every open");
    return manager.open({ packageDir: source.packageDir, unmapped: source.unmapped, onClose: source.release, scripter: source.scripter, ...(restore ? { restore } : {}) });
  };
  const scripted = log => log.filter(line => line.accelerations?.length).length;
  try {
    const whole = await open();
    // Run until the script has started to brake, then 20 ticks into it, and save there.
    let frames = [];
    while (scripted(manager.save(whole.id).actions) === 0) {
      frames.push(...await drive(manager, whole.id, 10));
      assert.ok(frames.length <= 900, "the scripted brake starts within 90 s");
    }
    frames.push(...await drive(manager, whole.id, 20));
    const save = viaJson(manager.save(whole.id));
    assert.ok(scripted(save.actions) >= 1, "the saved log holds the scripted lines that were written");
    assert.equal(save.tick, frames.length);
    // The uninterrupted session goes on; a restored one replays the log (script lines included) and runs the same 150 ticks.
    const rest = await drive(manager, whole.id, 150);
    const reference = manager.save(whole.id);
    const restored = await open(save);
    assert.equal(restored.frame.observation.tick, save.tick);
    assert.deepEqual(restored.frame, frames.at(-1));
    const tail = await drive(manager, restored.id, 150);
    const resumed = manager.save(restored.id);
    assert.deepEqual(tail, rest);
    assert.equal(resumed.frames_sha256, reference.frames_sha256);
    assert.deepEqual(resumed.actions, reference.actions, "the script goes on from the same state after a restore");
    assert.ok(scripted(resumed.actions) > scripted(save.actions), "the script was still braking after the save point");
  } finally { await manager.dispose(); await pool.dispose(); }
});

test("v06 a save whose package_sha256 differs is refused with restore_mismatch", real, async () => {
  const log = recorded();
  const manager = createSessionManager({ coreCli: CLI, spawnFn: log.spawnFn });
  try {
    const first = await manager.open({ packageDir: signalDir });
    await drive(manager, first.id, 20);
    const save = viaJson(manager.save(first.id));
    await manager.close(first.id);
    const spawned = log.children.length;
    // Same files, one byte more in signals.json: still valid JSON, a different package.
    const other = join(work, "signal-other");
    mkdirSync(other);
    for (const name of readdirSync(signalDir)) writeFileSync(join(other, name), readFileSync(join(signalDir, name)));
    writeFileSync(join(other, "signals.json"), `${readFileSync(join(signalDir, "signals.json"), "utf8")}\n`);
    await assert.rejects(manager.open({ packageDir: other, restore: save }), { code: "restore_mismatch", status: 409 });
    assert.equal(log.children.length, spawned, "no process is started for a different package");
    // The same package and the same save still restore.
    const again = await manager.open({ packageDir: signalDir, restore: save });
    assert.equal(again.frame.observation.tick, 20);
  } finally { await manager.dispose(); }
});

test("v06 a tampered frames_sha256 is refused", real, async () => {
  const log = recorded();
  const manager = createSessionManager({ coreCli: CLI, spawnFn: log.spawnFn, maxSessions: 1 });
  try {
    const first = await manager.open({ packageDir: signalDir });
    await drive(manager, first.id, 30);
    const save = viaJson(manager.save(first.id));
    await manager.close(first.id);
    const flipped = { ...save, frames_sha256: `${save.frames_sha256[0] === "0" ? "1" : "0"}${save.frames_sha256.slice(1)}` };
    await assert.rejects(manager.open({ packageDir: signalDir, restore: flipped }), { code: "restore_mismatch" });
    // Changing a recorded action that matters changes the replayed frames, so the stored hash no longer matches.
    const idle = await manager.open({ packageDir: signalDir });
    const seen = await drive(manager, idle.id, 100);
    const target = seen.at(-1).observation.agents.find(agent => agent.id.startsWith("wave-")).id;
    await drive(manager, idle.id, 10, () => ({ speed_caps: [{ agent_id: target, max_speed_mps: 0 }] }));
    const longer = viaJson(manager.save(idle.id));
    await manager.close(idle.id);
    const tampered = structuredClone(longer);
    tampered.actions[105] = {};
    await assert.rejects(manager.open({ packageDir: signalDir, restore: tampered }), { code: "restore_mismatch" });
    // Malformed save files are bad requests, and none of this leaves a child behind or uses up the single slot.
    for (const broken of [{ ...save, schema: "other" }, { ...save, tick: save.tick - 1 }, { ...save, actions: [...save.actions.slice(1), 5] }, { ...save, frames_sha256: "xyz" }, { ...save, package_sha256: 7 }, "save", []]) {
      await assert.rejects(manager.open({ packageDir: signalDir, restore: broken }), { code: "bad_request" }, JSON.stringify(broken)?.slice(0, 60));
    }
    for (const child of log.children) { if (child.exitCode === null && child.signalCode === null) await once(child, "close"); assert.equal(alive(child.pid), false); }
    const fresh = await manager.open({ packageDir: signalDir, restore: save });
    assert.equal(fresh.frame.observation.tick, 30);
  } finally { await manager.dispose(); }
});

test("v06 a restored session counts toward maxSessions and is cleaned up like any other", real, async () => {
  const log = recorded();
  const clock = { time: 1000, now() { return this.time; } };
  const manager = createSessionManager({ coreCli: CLI, spawnFn: log.spawnFn, maxSessions: 2, idleMs: 60000, clock });
  try {
    const first = await manager.open({ packageDir: signalDir });
    await drive(manager, first.id, 15);
    const save = viaJson(manager.save(first.id));
    const restored = await manager.open({ packageDir: signalDir, restore: save });
    const spawned = log.children.length;
    await assert.rejects(manager.open({ packageDir: signalDir }), { code: "session_limit" });
    await assert.rejects(manager.open({ packageDir: signalDir, restore: save }), { code: "session_limit" });
    assert.equal(log.children.length, spawned, "a refused restore starts no process");
    // close() ends a restored child by closing stdin, like any other.
    const restoredChild = log.children.at(-1);
    const closed = await manager.close(restored.id);
    assert.equal(closed.clean, true);
    assert.equal(alive(restoredChild.pid), false);
    assert.deepEqual(log.killed, []);
    // The freed slot takes another restore; the idle sweep then closes it with the other session.
    const again = await manager.open({ packageDir: signalDir, restore: save });
    const againChild = log.children.at(-1);
    clock.time += 61000;
    assert.deepEqual(manager.sweep().sort(), [first.id, again.id].sort());
    if (againChild.exitCode === null && againChild.signalCode === null) await once(againChild, "close");
    assert.equal(alive(againChild.pid), false);
    assert.equal((await manager.open({ packageDir: signalDir })).frame.observation.tick, 0);
  } finally { await manager.dispose(); }
});

test("v06 two sessions of the same package and seed give the same frames_sha256", real, async () => {
  const manager = createSessionManager({ coreCli: CLI });
  try {
    const hashes = [];
    for (let run = 0; run < 2; run += 1) {
      const { id, frame } = await manager.open({ packageDir: signalDir });
      const frames = [frame];
      for (let batch = 0; batch < 3; batch += 1) frames.push(...(await manager.step(id, { ticks: 10, action: batch === 1 ? [{}, {}] : {} })).frames);
      hashes.push(hashFrames(frames));
    }
    assert.equal(hashes[0], hashes[1]);
    assert.match(hashes[0], /^[0-9a-f]{64}$/u);
  } finally { await manager.dispose(); }
});

async function withRoutes(options, work) {
  const manager = createSessionManager({ coreCli: CLI ?? "fake", ...options.manager });
  const send = (response, status, body) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(body)); };
  const readBody = async request => { const chunks = []; for await (const chunk of request) chunks.push(chunk); return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}; };
  const routes = createCoreSandboxRoutes({ manager, readBody, packageFor: options.packageFor });
  const server = createServer((request, response) => {
    const route = new URL(request.url, "http://x").pathname.slice("/studio-api".length);
    routes(request, response, route, send).then(done => { if (!done) send(response, 404, { error: "nope" }); }, error => send(response, 500, { error: error.message }));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  try {
    await work(async (path, method = "GET", body) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/studio-api${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    });
  } finally {
    await manager.dispose();
    await new Promise(done => server.close(done));
  }
}

test("v06 the open route rejects a body carrying packageDir", async () => {
  const spawned = [];
  const packageFor = async () => { throw new Error("packageFor must not run"); };
  await withRoutes({ packageFor, manager: { spawnFn: (...args) => { spawned.push(args); throw new Error("must not spawn"); } } }, async call => {
    for (const body of [{ scenarioId: "junction", packageDir: "/tmp/x" }, { packageDir: join(work, "signal") }, { scenarioId: "junction", settings: {}, durationS: 60, packageDir: "../../x" }]) {
      const { status, body: reply } = await call("/core-sandbox/open", "POST", body);
      assert.equal(status, 400, JSON.stringify(reply));
      assert.equal(reply.code, "bad_request");
    }
  });
  assert.equal(spawned.length, 0);
});

test("v06 without a package source every open answers 501 not_available and spawns nothing", async () => {
  const spawned = [];
  await withRoutes({ manager: { spawnFn: (...args) => { spawned.push(args); throw new Error("must not spawn"); } } }, async call => {
    const { status, body } = await call("/core-sandbox/open", "POST", { scenarioId: "junction", settings: {}, durationS: 60 });
    assert.equal(status, 501);
    assert.equal(body.code, "not_available");
    assert.equal((await call("/core-sandbox/open", "POST", { scenarioId: 5 })).status, 400);
  });
  assert.equal(spawned.length, 0);
});

test("v06 the routes open, step, read the state of and close a session, and release the package at the end", real, async () => {
  const calls = [];
  let released = 0;
  const packageFor = async (scenarioId, settings, durationS) => { calls.push({ scenarioId, settings, durationS }); return { packageDir: signalDir, unmapped: [{ key: "flagger", level: "ignored", reason: "x" }], release: () => { released += 1; } }; };
  await withRoutes({ packageFor }, async call => {
    const opened = await call("/core-sandbox/open", "POST", { scenarioId: "junction", settings: { weather: "rain" }, durationS: 60 });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    assert.deepEqual(calls, [{ scenarioId: "junction", settings: { weather: "rain" }, durationS: 60 }]);
    assert.equal(opened.body.unmapped[0].key, "flagger");
    const { id } = opened.body;
    const step = await call(`/core-sandbox/${id}/step`, "POST", { ticks: 4 });
    assert.equal(step.status, 200);
    assert.equal(step.body.frames.length, 4);
    const state = await call(`/core-sandbox/${id}/state`);
    assert.equal(state.body.status, "running");
    assert.equal(state.body.tick, 4);
    assert.equal((await call(`/core-sandbox/${id}/step`, "POST", { ticks: -1 })).status, 400);
    const closed = await call(`/core-sandbox/${id}`, "DELETE");
    assert.equal(closed.status, 200);
    assert.equal(closed.body.clean, true);
    assert.equal(released, 1);
    assert.equal((await call(`/core-sandbox/${id}/state`)).status, 404);
    assert.equal((await call("/core-sandbox/not-an-id/state")).status, 404);
  });
});

test("v06 a failing core is reported by the step route with the exit code and the stderr tail", async () => {
  const packageFor = async () => ({ packageDir: "x" });
  await withRoutes({ packageFor, manager: { coreCli: "fake", spawnFn: fakeSpawn("fail"), killGraceMs: 300 } }, async call => {
    const { body: opened } = await call("/core-sandbox/open", "POST", { scenarioId: "junction" });
    const step = await call(`/core-sandbox/${opened.id}/step`, "POST", { ticks: 2 });
    assert.equal(step.status, 502);
    assert.equal(step.body.exit_code, 3);
    assert.match(step.body.stderr_tail, /boom/u);
  });
});
