import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";

import { Episode } from "./episode.mjs";
import { corridorVehicleProfile } from "../research/corridor-world.mjs";
import { buildScenario } from "./suite/index.mjs";
import { handleMessage, initialState, PROTOCOL_VERSION } from "./protocol.mjs";
import { listScenarios, SUITE_VERSION } from "./suite/index.mjs";

const SERVER = new URL("./server.mjs", import.meta.url).pathname;
const FIRST = listScenarios()[0].id;
const REPLY_TIMEOUT_MS = 30_000;
const HELLO = { type: "hello", protocol_version: "1.0", client: "server.test/0" };
// The capped-then-released action sequence the in-process comparison replays (episode ticks).
const actionAt = tick => (tick <= 80 ? { max_speed_mps: 4 } : null);

// One server process with a line queue: send() writes a request line, next() resolves the next reply line.
function startServer(env = process.env, flags = []) {
  const child = spawn(process.execPath, [...flags, SERVER], { stdio: ["pipe", "pipe", "pipe"], env });
  const lines = [], waiters = [];
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  createInterface({ input: child.stdout }).on("line", line => {
    const waiter = waiters.shift();
    if (waiter) waiter(line);
    else lines.push(line);
  });
  const exited = new Promise(resolve => child.on("exit", code => resolve(code)));
  return {
    child, exited,
    get stderr() { return stderr; },
    sendRaw(text) { child.stdin.write(`${text}\n`); },
    send(message) { child.stdin.write(`${JSON.stringify(message)}\n`); },
    next() {
      if (lines.length) return Promise.resolve(JSON.parse(lines.shift()));
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no reply within ${REPLY_TIMEOUT_MS} ms; stderr: ${stderr}`)),
          REPLY_TIMEOUT_MS);
        waiters.push(line => { clearTimeout(timer); resolve(JSON.parse(line)); });
      });
    },
    async request(message) { this.send(message); return this.next(); },
    async close() {
      if (child.exitCode === null) {
        child.stdin.end();
        const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
        await exited;
        clearTimeout(timer);
      }
    },
  };
}

async function withServer(fn, env, flags) {
  const server = startServer(env, flags);
  try {
    return await fn(server);
  } finally {
    await server.close();
  }
}

test("hello handshake", () => withServer(async server => {
  const reply = await server.request(HELLO);
  assert.equal(reply.type, "hello_ok");
  assert.equal(reply.protocol_version, PROTOCOL_VERSION);
  assert.equal(PROTOCOL_VERSION, "1.0");
  assert.equal(reply.suite_version, SUITE_VERSION);
  assert.match(reply.engine.source_sha256, /^[0-9a-f]{64}$/);
  if (process.env.JUNCTION_NATIVE_CORE) assert.match(reply.engine.native_core_sha256, /^[0-9a-f]{64}$/);
  else assert.equal(reply.engine.native_core_sha256, null);
  assert.equal(reply.engine.node, process.version);
  assert.deepEqual(reply.capabilities, { action_levels: ["L0", "pedals"], backends: ["corridor", "hybrid"],
    observations: ["objects", "route", "map", "signals", "weather"] });
}));

test("major version mismatch is fatal", () => withServer(async server => {
  const reply = await server.request({ ...HELLO, protocol_version: "2.0" });
  assert.deepEqual([reply.type, reply.code, reply.fatal], ["error", "version_mismatch", true]);
  assert.equal(await server.exited, 2);
}));

test("a minor version is accepted", () => withServer(async server => {
  assert.equal((await server.request({ ...HELLO, protocol_version: "1.7" })).type, "hello_ok");
}));

test("reset then 20 steps", () => withServer(async server => {
  await server.request(HELLO);
  const reset = await server.request({ type: "reset", id: 1, scenario_id: FIRST, seed: 7, action_level: "L0",
    options: { radius_m: 100, max_objects: 64 } });
  assert.equal(reset.type, "observation");
  assert.equal(reset.id, 1);
  assert.deepEqual([reset.tick, reset.time_ns], [0, 0]);
  assert.ok(Number.isSafeInteger(reset.world_tick) && reset.world_tick > 0);
  assert.match(reset.scenario_sha256, /^[0-9a-f]{64}$/);
  assert.equal(typeof reset.episode_id, "string");
  assert.ok(Array.isArray(reset.map.lanes) && reset.map.lanes.length > 0);
  assert.equal(reset.obs.ego.id, "ego");
  assert.equal(reset.action_space.level, "L0");
  for (let tick = 1; tick <= 20; tick++) {
    const reply = await server.request({ type: "step", id: tick + 1, tick, action: tick % 2 ? { max_speed_mps: 8.3 } : {} });
    assert.equal(reply.type, "step_result", JSON.stringify(reply));
    assert.deepEqual([reply.id, reply.tick, reply.world_tick], [tick + 1, tick, reset.world_tick + tick]);
    for (const key of ["obs", "applied", "rejected", "events", "reward_terms", "terminated", "truncated", "end_reason"]) {
      assert.ok(Object.hasOwn(reply, key), key);
    }
    assert.equal(reply.applied.requested_speed_cap_mps, tick % 2 ? 8.3 : null);
    assert.deepEqual([reply.shield, reply.map_update], [null, null]);
    assert.ok(!Object.hasOwn(reply, "episode_hashes"));
  }
  const closed = await server.request({ type: "close", id: 99 });
  assert.deepEqual([closed.type, closed.id], ["close_ok", 99]);
  assert.equal(await server.exited, 0);
}));

test("resent tick is tick_mismatch and recoverable", () => withServer(async server => {
  await server.request(HELLO);
  await server.request({ type: "reset", id: 1, scenario_id: FIRST, seed: 1, action_level: "L0" });
  assert.equal((await server.request({ type: "step", id: 2, tick: 1, action: {} })).tick, 1);
  for (const tick of [1, 3]) {
    const resent = await server.request({ type: "step", id: 3, tick, action: {} });
    assert.deepEqual([resent.type, resent.id, resent.code, resent.fatal, resent.tick], ["error", 3, "tick_mismatch", false, 1]);
  }
  const next = await server.request({ type: "step", id: 4, tick: 2, action: {} });
  assert.deepEqual([next.type, next.tick], ["step_result", 2]);
}));

test("invalid action is non-fatal", () => withServer(async server => {
  await server.request(HELLO);
  await server.request({ type: "reset", id: 1, scenario_id: FIRST, seed: 1, action_level: "L0" });
  // JSON has no NaN; a negative cap, a string cap and an unknown zone take the same invalid_action path.
  for (const action of [{ max_speed_mps: -1 }, { max_speed_mps: "fast" }, { lane_change_zone_id: "no-such-zone" }]) {
    const reply = await server.request({ type: "step", id: 2, tick: 1, action });
    assert.deepEqual([reply.type, reply.code, reply.fatal, reply.tick], ["error", "invalid_action", false, 0]);
  }
  const fixed = await server.request({ type: "step", id: 3, tick: 1, action: { max_speed_mps: 5 } });
  assert.deepEqual([fixed.type, fixed.tick, fixed.applied.requested_speed_cap_mps], ["step_result", 1, 5]);
}));

test("malformed line is fatal and exits 2", () => withServer(async server => {
  await server.request(HELLO);
  server.sendRaw("{not json");
  const reply = await server.next();
  assert.deepEqual([reply.type, reply.code, reply.fatal], ["error", "protocol", true]);
  assert.equal(await server.exited, 2);
}));

test("a message before hello and an unknown type are fatal protocol errors", async () => {
  await withServer(async server => {
    const reply = await server.request({ type: "reset", id: 1, scenario_id: FIRST, seed: 1 });
    assert.deepEqual([reply.type, reply.id, reply.code, reply.fatal], ["error", 1, "protocol", true]);
    assert.equal(await server.exited, 2);
  });
  await withServer(async server => {
    await server.request(HELLO);
    const reply = await server.request({ type: "teleport", id: 5 });
    assert.deepEqual([reply.code, reply.fatal], ["protocol", true]);
    assert.equal(await server.exited, 2);
  });
});

test("same seed and actions give the same episode_hashes over the wire as in-process", () => withServer(async server => {
  const dir = mkdtempSync(join(tmpdir(), "server-record-"));
  try {
    await server.request(HELLO);
    await server.request({ type: "reset", id: 1, scenario_id: FIRST, seed: 1, action_level: "L0",
      options: { record: join(dir, "run") } });
    let reply, tick = 0;
    do {
      tick += 1;
      reply = await server.request({ type: "step", id: tick + 1, tick, ...(actionAt(tick) && { action: actionAt(tick) }) });
      assert.equal(reply.type, "step_result", JSON.stringify(reply));
    } while (!reply.terminated && !reply.truncated);
    assert.equal(reply.end_reason, "goal_reached");
    assert.ok(Object.hasOwn(reply, "end_detail"));
    const episode = new Episode({ scenarioId: FIRST, seed: 1 });
    episode.reset();
    while (!episode.ended) episode.step(actionAt(episode.tick + 1));
    const { frames_sha256, actions_sha256, scenario_sha256, actions } = episode.record();
    assert.deepEqual(reply.episode_hashes, { scenario_sha256, actions_sha256, frames_sha256 });
    // The step after the end is a defined, non-fatal error (ruling P5) and the server stays up.
    const after = await server.request({ type: "step", id: 999, tick: tick + 1, action: {} });
    assert.deepEqual([after.code, after.fatal, after.tick], ["episode_ended", false, tick]);
    // options.record: actions.jsonl replays to the same frames_sha256.
    const lines = readFileSync(join(dir, "run", "actions.jsonl"), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
    assert.deepEqual(lines, actions);
    // Final review fix 2: the file is canonical JSON lines, so its bytes hash to the reported actions_sha256.
    assert.equal(createHash("sha256").update(readFileSync(join(dir, "run", "actions.jsonl"))).digest("hex"),
      reply.episode_hashes.actions_sha256);
    assert.equal(Episode.replay(FIRST, 1, lines, { scenarioSha256: scenario_sha256 }), frames_sha256);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "run", "episode.json"), "utf8")).episode_hashes, reply.episode_hashes);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}));

test("handleMessage is a dispatcher over parsed or raw messages", () => {
  const engine = { source_sha256: "0".repeat(64), native_core_sha256: null, node: process.version };
  let { state, reply } = handleMessage(initialState({ engine }), JSON.stringify(HELLO));
  assert.equal(reply.type, "hello_ok");
  ({ state, reply } = handleMessage(state, { type: "reset", id: 1, scenario_id: "no/such-scenario", seed: 1 }));
  assert.deepEqual([reply.type, reply.code, reply.fatal], ["error", "invalid_request", false]);
  ({ state, reply } = handleMessage(state, { type: "step", id: 2, tick: 1 }));
  assert.deepEqual([reply.code, reply.fatal], ["invalid_request", false]);
  ({ state, reply } = handleMessage(state, { type: "reset", id: 3, scenario_id: FIRST, seed: 1, action_level: "L1" }));
  assert.deepEqual([reply.code, reply.fatal], ["invalid_request", false]);
  ({ reply } = handleMessage(state, { type: "reset", id: 4, scenario_id: FIRST, seed: 1 }));
  assert.equal(reply.type, "observation");
});

// Steps the open episode to its end with empty actions and returns the last reply.
async function runToEnd(server, firstId = 2) {
  let reply, tick = 0;
  do {
    tick += 1;
    reply = await server.request({ type: "step", id: firstId + tick, tick, action: {} });
    assert.equal(reply.type, "step_result", JSON.stringify(reply));
  } while (!reply.terminated && !reply.truncated);
  return { reply, tick };
}

test("an unwritable record path is invalid_request at reset and the server stays up", () => withServer(async server => {
  await server.request(HELLO);
  // ENOTDIR, a missing /proc entry (where a recursive mkdir used to spin), and EACCES for a non-root user.
  const paths = ["/etc/passwd/run", "/proc/nope/run", ...(process.getuid?.() === 0 ? [] : ["/root/run"])];
  for (const [index, record] of paths.entries()) {
    const reply = await server.request({ type: "reset", id: index + 1, scenario_id: FIRST, seed: 1, options: { record } });
    assert.deepEqual([reply.type, reply.code, reply.fatal], ["error", "invalid_request", false], JSON.stringify(reply));
    assert.match(reply.message, /record/);
  }
  const ok = await server.request({ type: "reset", id: 9, scenario_id: FIRST, seed: 1 });
  assert.equal(ok.type, "observation");
}));

test("a record write that fails at episode end still sends the step_result", () => withServer(async server => {
  const dir = mkdtempSync(join(tmpdir(), "server-record-fail-"));
  try {
    const record = join(dir, "run");
    await server.request(HELLO);
    assert.equal((await server.request({ type: "reset", id: 1, scenario_id: FIRST, seed: 1, options: { record } })).type,
      "observation");
    // The directory passed the reset probe; replace it with a file so the end-of-episode write fails (ENOTDIR / EEXIST).
    rmSync(record, { recursive: true, force: true });
    writeFileSync(record, "not a directory");
    const { reply, tick } = await runToEnd(server);
    assert.equal(reply.end_reason, "goal_reached");
    assert.match(reply.episode_hashes.frames_sha256, /^[0-9a-f]{64}$/);
    assert.match(reply.record_error, /\S/);
    const after = await server.request({ type: "step", id: 999, tick: tick + 1, action: {} });
    assert.equal(after.code, "episode_ended");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}));

test("engine_error ends the episode but not the session", () => {
  // Synthetic build (ruling P3, as in episode.test.mjs): twenty cars queue ahead of the ego and the entry cap is 10 ticks.
  const blocked = structuredClone(buildScenario(FIRST, 1));
  const { entryTick, route } = blocked.ego;
  blocked.limits.entryCapTicks = 10;
  const input = blocked.schedule.get(entryTick);
  input.arrivals = [...Array.from({ length: 20 }, (_, index) => ({ id: `blocker-${index}`, type: "car",
    start_lane_id: route.start_lane_id, end_lane_id: route.end_lane_id, desired_mps: 8,
    entry_front_s_m: corridorVehicleProfile("car").length })), ...input.arrivals];
  const createEpisode = options => new Episode(options.scenarioId === "blocked" ? { ...options, build: blocked } : options);
  const engine = { source_sha256: "0".repeat(64), native_core_sha256: null, node: process.version };
  let { state } = handleMessage(initialState({ engine, createEpisode }), HELLO);
  let result = handleMessage(state, { type: "reset", id: 1, scenario_id: "blocked", seed: 1 });
  assert.deepEqual([result.reply.code, result.reply.fatal, result.reply.tick, result.exit], ["engine_error", true, 0, undefined]);
  result = handleMessage(result.state, { type: "step", id: 2, tick: 1 });
  assert.equal(result.reply.code, "episode_ended");
  result = handleMessage(result.state, { type: "reset", id: 3, scenario_id: FIRST, seed: 1 });
  assert.equal(result.reply.type, "observation");
  // Only protocol and version_mismatch end the process.
  assert.equal(handleMessage(result.state, "{bad").exit, 2);
});

// A downloaded archive has no .git: the server still starts, and says it has no source hash rather than a made-up one.
test("the server starts in a copy that is no git checkout", { timeout: 60_000 }, async () => {
  const server = startServer({ ...process.env, GIT_DIR: "/nonexistent" });
  try {
    const ready = await server.request(HELLO);
    assert.notEqual(ready.type, "error", JSON.stringify(ready));
    assert.equal(ready.engine.source_sha256, null, JSON.stringify(ready));
  } finally {
    await server.close();
  }
});

// The C++ backend runs one core process per drive. A drive left unfinished must not leave its process behind.
const cores = { skip: process.env.JUNCTION_CORE_CLI ? false : "needs JUNCTION_CORE_CLI" };
const PLACE = { id: "place-chicago-pilsen", traffic: "quiet", entry_time_s: 200, duration_s: 45 }; // 25 s from the car's entry to the end
const childrenOf = parent => readdirSync("/proc").filter(pid => {
  try {
    const [state, ppid] = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1).split(" ");
    return Number(ppid) === parent && state !== "Z";
  } catch {
    return false; // no process, or gone meanwhile
  }
});
const running = pid => {
  try {
    return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)[0] !== "Z";
  } catch {
    return false;
  }
};
async function until(holds, what) {
  for (let tries = 0; !holds(); tries++) {
    assert.ok(tries < 100, what());
    await wait(50);
  }
}
async function begin(server, place = PLACE) {
  const reply = await server.request({ type: "reset", place });
  assert.equal(reply.type, "observation", JSON.stringify(reply).slice(0, 300));
  for (let tick = 1; tick <= 5; tick++) await server.request({ type: "step", tick, action: null });
  return reply;
}

// What the program loads and reads while it runs, one path a line. Not seen: the source hash of the hello reply (fs/promises), which is
// over the bytes of every source file.
const listing = file => ["--import", `data:text/javascript,${encodeURIComponent(`import fs from "node:fs"; import { registerHooks, syncBuiltinESMExports } from "node:module";
const append = fs.appendFileSync, note = path => { if (typeof path !== "number") append(${JSON.stringify(file)}, String(path).replace(/^file:\\/\\//, "") + "\\n"); };
registerHooks({ load(url, context, next) { note(url); return next(url, context); } });
for (const name of ["readFileSync", "readdirSync", "openSync", "createReadStream", "existsSync"]) { const real = fs[name]; fs[name] = (path, ...rest) => { note(path); return real(path, ...rest); }; }
syncBuiltinESMExports();`)}`];

test("a real place is opened and driven without the suite and its field data; a suite scenario loads them", cores, async t => {
  const directory = mkdtempSync(join(tmpdir(), "junction-reads-")), file = join(directory, "reads");
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const suite = () => readFileSync(file, "utf8").split("\n").filter(path => /ankeng|\/port\/(suite\/(index|template|conversion-probe|scenarios|freeway|long-freeway|v1)|long)\b|-demo\.mjs$|freeway-vd/.test(path));
  await withServer(async server => {
    await server.request(HELLO);
    assert.equal((await server.request({ type: "describe" })).type, "description");
    await begin(server);
    assert.ok(readFileSync(file, "utf8").includes("/port/place.mjs"));
    assert.deepEqual(suite(), []);
    assert.equal((await server.request({ type: "reset", scenario_id: FIRST, seed: 1, options: { backend: "js" } })).type, "observation");
    assert.ok(suite().some(path => path.endsWith("/port/suite/index.mjs")));
  }, process.env, listing(file));
});

test("a reset ends the core process of the drive before it", cores, () => withServer(async server => {
  await server.request(HELLO);
  for (let seed = 1; seed <= 25; seed++) await begin(server, { ...PLACE, seed });
  await until(() => childrenOf(server.child.pid).length <= 1, () => `${childrenOf(server.child.pid).length} core processes after 25 resets`);
  // A reset that is refused before it begins leaves the drive going; one whose place cannot be made ends it.
  assert.equal((await server.request({ type: "reset", place: PLACE, options: 3 })).code, "invalid_request");
  assert.equal((await server.request({ type: "step", tick: 6, action: null })).type, "step_result");
  assert.equal((await server.request({ type: "reset", place: { id: "nowhere" } })).code, "invalid_request");
  await until(() => childrenOf(server.child.pid).length === 0, () => "the core still runs after a reset that failed");
}));

test("a drive after an unfinished one is the drive a new server gives", cores, async () => {
  const whole = async before => withServer(async server => {
    await server.request(HELLO);
    if (before) await begin(server, { ...PLACE, seed: 9 });
    const { episode_id: _, ...first } = await server.request({ type: "reset", place: PLACE });
    const replies = [first];
    while (!replies.at(-1).terminated && !replies.at(-1).truncated) {
      replies.push(await server.request({ type: "step", tick: replies.length, action: { max_speed_mps: 6 } }));
      assert.equal(replies.at(-1).type, "step_result");
    }
    return replies;
  });
  const [fresh, after] = [await whole(false), await whole(true)];
  assert.ok(fresh.length > 100 && fresh.at(-1).episode_hashes.frames_sha256);
  assert.deepEqual(after, fresh);
});

for (const [name, leave] of [
  ["close", server => server.send({ type: "close" })],
  ["the end of the client's requests", server => server.child.stdin.end()],
  ["a client that no longer reads", server => { server.child.stdout.destroy(); server.send({ type: "step", tick: 6, action: null }); }],
  ["a malformed line", server => server.sendRaw("{bad")],
  ["SIGTERM", server => server.child.kill("SIGTERM")],
  ["SIGKILL", server => server.child.kill("SIGKILL")],
]) {
  test(`${name} in the middle of a drive leaves no core process`, cores, () => withServer(async server => {
    await server.request(HELLO);
    await begin(server);
    const [core, ...others] = childrenOf(server.child.pid);
    assert.ok(core && !others.length, "one core process");
    leave(server);
    await server.exited;
    await until(() => !running(core), () => `core process ${core} still runs`);
  }));
}
