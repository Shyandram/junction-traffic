import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { createWorkZoneMarkingScenario } from "./corridor-work-zone-demo.mjs";
import { createCrosswalkWeatherScenario } from "./corridor-weather-experiment.mjs";
import { createShoulderReentryScenario } from "./corridor-shoulder-reentry.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { createExplorationTrial, HybridCorridorWorld } from "./exploration-corridor.mjs";
import { expandSignalDeltas } from "./signal-delta-frames.mjs";
import { frameMessage, initialFrame } from "./world-stream.mjs";

async function setup(t, settings = { capacity: 2, seed: 42 }) {
  const { createSimulationServer } = await import("./simulation-server.mjs").catch(error => {
    if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
    assert.fail("The shared simulation service is not implemented");
  });
  for (let attempt = 1; attempt <= 5; attempt++) {
    const server = createSimulationServer(settings);
    const close = () => {
      server.close();
      server.closeAllConnections();
    };
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${server.address().port}`;
    const state = async () => (await fetch(base + "/api/state")).json();
    try {
      const { session_id } = await state();
      t.after(close);
      const command = (body, headers = {}) => fetch(base + "/api/command", {
        method: "POST", headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ session_id, ...body }),
      });
      return { base, state, command };
    } catch (error) {
      close();
      // The OS can allocate a port on Fetch's restricted-port list.
      if (error.cause?.message !== "bad port" || attempt === 5) throw error;
    }
  }
}

function launchCli(t, args) {
  const server = spawn(process.execPath, ["research/simulation-server.mjs", "--port", "0", ...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => { if (server.exitCode === null) server.kill(); });
  const ready = new Promise((resolve, reject) => {
    let output = "";
    let errors = "";
    server.stderr.setEncoding("utf8").on("data", chunk => { errors += chunk; });
    server.stdout.setEncoding("utf8").on("data", chunk => {
      output += chunk;
      const match = output.match(/Junction running at (http:\/\/127\.0\.0\.1:\d+)\//);
      if (match) resolve(match[1]);
    });
    server.once("error", reject);
    server.once("close", code => reject(new Error(`Simulation server exited ${code}: ${errors}`)));
  });
  return { server, ready };
}

async function startCli(t, ...args) {
  for (let attempt = 1; attempt <= 5; attempt++) {
    const { server, ready } = launchCli(t, args);
    const base = await ready;
    try {
      const response = await fetch(base + "/api/state");
      await response.text();
      return base;
    } catch (error) {
      // The OS may choose an ephemeral port on Fetch's restricted-port list.
      if (error.cause?.message !== "bad port" || attempt === 5) throw error;
      const closed = once(server, "close");
      server.kill();
      await closed;
    }
  }
}

test("CLI startup retries when Fetch rejects the assigned ephemeral port", async t => {
  const originalFetch = globalThis.fetch;
  let attempts = 0;
  t.mock.method(globalThis, "fetch", async (...args) => {
    if (++attempts === 1) throw new TypeError("fetch failed", { cause: new Error("bad port") });
    return originalFetch(...args);
  });
  const base = await startCli(t);
  assert(attempts >= 2, "startup must probe the first address and retry after the rejected port");
  const response = await fetch(base + "/api/state");
  assert.equal(response.status, 200);
  await response.text();
});

test("browser and CLI see identical state for the same capacity, seed and tick", async t => {
  const { base, state, command } = await setup(t);
  const initial = await (await fetch(base + "/api/session")).json();
  assert.equal(initial.scene.protocol_version, 1);
  assert.equal(initial.state.frame.observation.tick, 0);
  for (let revision = 0; revision < 12; revision++) {
    const response = await command({ action: "step", revision });
    assert.equal(response.status, 200);
    await response.text();
  }
  const snapshot = await state();
  assert.equal(snapshot.frame.observation.time_ns, 1_200_000_000);
  const cli = spawnSync(process.execPath, ["research/capacity-cli.mjs", "--stream", "2", "--seed", "42"], {
    encoding: "utf8", maxBuffer: 32_000_000,
  });
  assert.equal(cli.status, 0, cli.stderr);
  // The CLI stream carries protocol-1 signals_delta frames and the server full signals; compare after expanding the deltas.
  const records = expandSignalDeltas(cli.stdout.split("\n").filter(Boolean).map(line => JSON.parse(line)));
  assert.deepEqual(initial.scene, records[0]);
  assert.deepEqual(snapshot.frame, records[13]);
});

test("simultaneous controllers cannot step the same revision twice", async t => {
  const { state, command } = await setup(t);
  const responses = await Promise.all([command({ action: "step", revision: 0 }), command({ action: "step", revision: 0 })]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  await Promise.all(responses.map(response => response.text()));
  const snapshot = await state();
  assert.equal(snapshot.frame.observation.tick, 1);
  assert.equal(snapshot.revision, 1);
  assert.deepEqual(await state(), snapshot);
});

test("a bulk crash step publishes all 240 participant poses and contacts in one revision", async t => {
  const lanes = Array.from({ length: 12 }, (_, index) => ({
    id: `road-${index}`, centerline_m: [[0, index * 4, 0], [300, index * 4, 0]], width_m: 3.5,
    successors: [], allowed_types: ["car"],
  }));
  const scenario = {
    manifest: { schema_version: "0.1", scenario_id: "bulk-crash", site_id: "test", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 22, closed_loop: { model: "lane-following-v1", external_flow: true, boundary_exchange: "synchronous-v1" } },
    map: { topology_version: "connected-3d-v1", lanes, movements: [], stop_lines: [], signal_groups: [] },
    arrivals: [],
  };
  const { state, command } = await setup(t, { scenario });
  for (let index = 0; index < 20; index++) {
    const arrivals = lanes.map(({ id }) => ({
      id: `${id}-vehicle-${index.toString().padStart(2, "0")}`, type: "car", start_lane_id: id, end_lane_id: id,
      desired_mps: 1, entry_front_s_m: 180 - index * 8, entry_speed_mps: 0,
    }));
    const response = await command({ action: "step", revision: index, target_tick: index + 1, arrivals });
    assert.equal(response.status, 200);
    await response.text();
  }
  const previous = await state();
  const { agents } = previous.frame.observation;
  assert.equal(agents.length, 240);
  const moving = agents.map(({ id, position_m, yaw_rad }) => ({
    agent_id: id, position_m, yaw_rad, pitch_rad: 0, roll_rad: 0, velocity_mps: [0, 0, 0],
    damage: { disabled: true, severity: "severe", max_delta_v_mps: 8.4, crush_m: { front: 0.38, rear: 0.19, left: 0, right: 0 } },
  }));
  const contacts = [];
  for (const lane of lanes) {
    const row = agents.filter(actor => actor.lane_id === lane.id);
    for (let index = 0; index < row.length; index += 2) {
      contacts.push({ agent_ids: [row[index].id, row[index + 1].id], position_m: row[index].position_m,
        contact_time_ns: 2_050_000_000, kind: "rear_end", relative_speed_mps: 12.4,
        normal_xy: [1, 0], normal_impulse_ns: 10230, dissipated_energy_j: 36000 });
    }
  }
  const bulk = { action: "step", revision: 20, target_tick: 21, physics: { moving, contacts, contact_time_basis: "target-step" } };
  assert(Buffer.byteLength(JSON.stringify(bulk)) > 64 * 1024);
  const response = await command(bulk);
  assert.equal(response.status, 200, await response.text());
  const next = await state();
  assert.equal(next.revision, 21);
  assert(next.frame.observation.agents.every(agent => agent.physics_state === "moving"));
  assert.equal(next.frame.events.filter(event => event.type === "contact").length, 120);

  const tooLarge = await command({ action: "step", revision: 21, target_tick: 22, physics: { payload: "a".repeat(256 * 1024) } });
  assert.equal(tooLarge.status, 413);
  await tooLarge.text();
  const tooLargeOrdinary = await command({ action: "step", revision: 21, target_tick: 22,
    arrivals: [{ id: "a".repeat(64 * 1024) }] });
  assert.equal(tooLargeOrdinary.status, 413);
  await tooLargeOrdinary.text();
  assert.deepEqual(await state(), next);
});

test("a synchronous corridor accepts boundary commands once and replays the same frames offline", async t => {
  const corridor = {
    manifest: { schema_version: "0.1", scenario_id: "synchronized", site_id: "test", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 3, closed_loop: { model: "lane-following-v1", external_flow: true, boundary_exchange: "synchronous-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [
      { id: "road", centerline_m: [[0, 0, 0], [10, 0, 0]], successors: [], allowed_types: ["car"] },
      { id: "side", centerline_m: [[0, 4, 0], [10, 4, 0]], successors: [], allowed_types: ["car"] },
    ], movements: [], stop_lines: [], signal_groups: [] },
    arrivals: [],
  };
  const { state, command } = await setup(t, { scenario: corridor });
  const initial = await state();
  assert.equal(initial.settings.boundary_exchange, "synchronous-v1");
  for (const [body, status] of [[{ action: "play", revision: 0 }, 409],
    [{ action: "step", revision: 0 }, 400], [{ action: "step", revision: 0, target_tick: 2 }, 400],
    [{ action: "step", revision: 0, target_tick: 1,
      receiving_groups: [{ id: "external-lane", agent_ids: ["unknown"], slots: 1 }] }, 400],
    [{ action: "step", revision: 0, target_tick: 1, arrivals: [{ id: "unsupported" }] }, 400]]) {
    const rejected = await command(body);
    assert.equal(rejected.status, status);
    await rejected.text();
    assert.deepEqual(await state(), initial);
  }
  const log = [
    { target_tick: 1, receiving_slots: 0, arrivals: [{ id: "external-car", type: "car", start_lane_id: "road", end_lane_id: "road",
      entry_front_s_m: 10, desired_mps: 8 }, { id: "disabled-car", type: "car", start_lane_id: "side", end_lane_id: "side",
      entry_front_s_m: 5, desired_mps: 8 }] }, { target_tick: 2,
    receiving_groups: [{ id: "external-lane", agent_ids: ["external-car"], slots: 1 }],
    speed_caps: [{ agent_id: "external-car", max_speed_mps: 0 }],
    lane_change_requests: [{ agent_id: "external-car", zone_id: "unmapped" }], physics: {
      disabled: [{ agent_id: "disabled-car", position_m: [3, 4, 0], yaw_rad: 0 }],
    } }, { target_tick: 3, physics: { cleared: ["disabled-car"] } },
  ];
  const frames = [initial.frame];
  for (const [revision, inputs] of log.entries()) {
    const response = await command({ ...inputs, action: "step", revision });
    assert.equal(response.status, 200);
    const { frame } = await response.json();
    frames.push(frame);
    const retry = await command({ ...inputs, action: "step", revision });
    assert.equal(retry.status, 409);
    assert.deepEqual((await retry.json()).state.frame, frame);
  }
  assert.equal(frames[2].boundary.exited[0].id, "external-car");
  assert.equal(frames[2].boundary.exited[0].s_m, 10);
  assert.equal(frames[2].applied_actions["external-car"].requested_speed_cap_mps, 0);
  assert.deepEqual(frames[2].applied_actions["external-car"].lane_change_request,
    { zone_id: "unmapped", status: "deferred", reason: "unavailable_zone" });
  assert(frames[2].observation.agents[0].damage.disabled);
  assert.equal(frames[3].boundary.removed[0].id, "disabled-car");

  const directory = await mkdtemp(join(process.cwd(), ".junction-boundary-test-"));
  const pkg = join(directory, "scene");
  const trace = join(directory, "actions.jsonl");
  t.after(async () => {
    for (const name of await readdir(pkg)) await unlink(join(pkg, name));
    await unlink(trace);
    await rmdir(pkg);
    await rmdir(directory);
  });
  const manifest = await writeCorridorPackage(corridor, pkg);
  await writeFile(trace, log.map(row => JSON.stringify(row)).join("\n"), "utf8");
  const offline = spawnSync(process.execPath, ["research/corridor-cli.mjs", manifest, "--actions", trace], { encoding: "utf8" });
  assert.equal(offline.status, 0, offline.stderr);
  assert.deepEqual(offline.stdout.trim().split("\n").slice(1).map(line => JSON.parse(line)), frames);
});

test("the HTTP synchronous boundary delivers mobility failures and repairs to the same corridor core", async t => {
  const { scenario, actions } = createShoulderReentryScenario("repaired-open");
  const { command } = await setup(t, { scenario });
  const direct = new CorridorWorld();
  direct.reset(scenario);
  for (const [revision, action] of actions.slice(0, 180).entries()) {
    const response = await command({ action: "step", revision, ...action });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.deepEqual(body.frame, frameMessage(direct.step(action)));
    if (action.target_tick === 180) assert(body.frame.events.some(row => row.type === "vehicle_reentry"));
  }
});

test("rejects invalid and cross-origin actions and resets without leaking the old scenario", async t => {
  const { base, state, command } = await setup(t);
  const before = await state();
  assert.match(before.session_id, /^[0-9a-f-]{36}$/);
  for (const [body, headers, status] of [
    [{ action: "reset", revision: 0, capacity: 3, seed: 0 }, {}, 400],
    [{ action: "step", revision: 0 }, { Origin: "http://unrelated.example" }, 403],
    [{ action: "step", revision: 0, unexpected: true }, {}, 400],
    [{ action: "step", revision: 0, extend_chunks: 1 }, {}, 400],
    [{ action: "step", revision: 0 }, { "Content-Type": "text/plain" }, 415],
    [{ action: "step", revision: 0, session_id: "retired-session" }, {}, 409],
  ]) {
    const response = await command(body, headers);
    assert.equal(response.status, status);
    await response.text();
  }
  const oversize = await command({ action: "step", revision: 0, payload: "x".repeat(5000) });
  assert.equal(oversize.status, 413);
  await oversize.text();
  assert.deepEqual(await state(), before);
  const reset = await command({ action: "reset", revision: 0, capacity: 1, seed: 9 });
  assert.equal(reset.status, 200);
  const after = await reset.json();
  assert.equal(after.generation, before.generation + 1);
  assert.equal(after.session_id, before.session_id);
  assert.equal(after.frame.observation.tick, 0);
  const reconnected = await (await fetch(base + "/api/session")).json();
  assert.deepEqual(reconnected.scene.manifest.closed_loop, { experiment: "hook-box-capacity", capacity: 1, seed: 9 });
  assert.equal(reconnected.state.revision, 1);
});

test("automatic playback advances on the server and pausing stops the shared clock", async t => {
  const { base, state, command } = await setup(t);
  const start = await command({ action: "play", revision: 0 });
  assert.equal((await start.json()).status, "running");
  let advancing;
  for (let attempt = 0; attempt < 80; attempt++) {
    advancing = await state();
    if (advancing.frame.observation.tick > 5) break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert(advancing.frame.observation.tick > 5);
  assert.equal(advancing.revision, 1);
  const paused = await command({ action: "pause", revision: 1 });
  const snapshot = await paused.json();
  assert.equal(snapshot.status, "paused");
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.deepEqual(await state(), snapshot);
  const history = await fetch(base + "/api/events?since=0");
  assert.equal(history.status, 200);
  const batch = await history.json();
  const first = await command({ action: "reset", revision: 2, capacity: 2, seed: 42 });
  assert.equal(first.status, 200);
  await first.text();
  const manualEvents = [];
  for (let tick = 0; tick < snapshot.frame.observation.tick; tick++) {
    const result = await command({ action: "step", revision: 3 + tick });
    assert.equal(result.status, 200);
    manualEvents.push(...(await result.json()).frame.events);
  }
  assert(manualEvents.some(event => event.tick < snapshot.frame.observation.tick));
  assert.equal(batch.last_tick, snapshot.frame.observation.tick);
  assert.deepEqual(batch.events, manualEvents);
});

test("event polls fill missed work-zone frames, preserve order and report bounded retention", async t => {
  const scenario = createWorkZoneMarkingScenario("mid-transfer");
  const { base, state, command } = await setup(t, { scenario });
  const { session_id, generation } = await state();
  const poll = async since => {
    const response = await fetch(`${base}/api/events?since=${since}&session_id=${session_id}&generation=${generation}`);
    assert.equal(response.status, 200);
    return response.json();
  };
  const events = [];
  for (let revision = 0; revision < scenario.manifest.duration_ticks; revision++) {
    const step = await command({ action: "step", revision });
    assert.equal(step.status, 200);
    events.push(...(await step.json()).frame.events);
    if (revision === 75) {
      const batch = await poll(0);
      assert.deepEqual(batch, { session_id, generation, oldest_since: 0, last_tick: 76, truncated: false, events });
      assert(batch.events.some(event => event.type === "lane_change_restriction_activated" && event.tick === 60));
    }
  }
  const snapshot = await state();
  assert.equal(snapshot.status, "completed");
  assert.deepEqual(snapshot.frame.events, []);
  const batch = await poll(68);
  assert.deepEqual(batch, {
    session_id, generation, oldest_since: 68, last_tick: 580, truncated: false,
    events: events.filter(event => event.tick > 68),
  });
  assert(batch.events.some(event => event.type === "lane_change_end" && event.tick === 75));
  assert(batch.events.some(event => event.type === "lane_change_blocked" && event.tick === 320));
  assert(batch.events.some(event => event.type === "lane_change_restriction_released" && event.tick === 500));
  assert.deepEqual(await poll(0), { ...batch, truncated: true });
  assert.deepEqual(await poll(batch.last_tick), { ...batch, events: [] });
  assert.deepEqual(await state(), snapshot);
});

test("old event cursors conflict after reset even when their tick exists again", async t => {
  const { base, state, command } = await setup(t);
  const { session_id } = await state();
  for (let revision = 0; revision < 5; revision++) {
    const step = await command({ action: "step", revision });
    assert.equal(step.status, 200);
    const result = await step.json();
    if (revision === 4) assert(result.frame.events.length > 0);
  }
  const reset = await command({ action: "reset", revision: 5, capacity: 2, seed: 42 });
  assert.equal(reset.status, 200);
  await reset.text();
  const read = query => fetch(base + "/api/events" + query);
  const current = await state();
  for (const [query, status] of [
    ["", 400], ["?since=", 400], ["?since=-1", 400], ["?since=1.5", 400], ["?since=9007199254740992", 400],
    ["?since=0&generation=NaN", 400], ["?since=1", 409], ["?since=0&session_id=retired", 409],
    [`?since=0&session_id=${session_id}&generation=0`, 409],
  ]) {
    const response = await read(query);
    assert.equal(response.status, status, query);
    const payload = await response.json();
    if (status === 409) assert.deepEqual(payload.state, current);
  }
  const batch = await read(`?since=0&session_id=${session_id}&generation=1`);
  assert.equal(batch.status, 200);
  assert.deepEqual(await batch.json(), { session_id, generation: 1, oldest_since: 0, last_tick: 0, truncated: false, events: [] });
});

test("a corridor manifest shares its exact CLI frames and supports a settings-free reset", async t => {
  const directory = await mkdtemp(join(process.cwd(), ".junction-server-test-"));
  const pkg = join(directory, "scene");
  t.after(async () => {
    for (const file of await readdir(pkg)) await unlink(join(pkg, file));
    await rmdir(pkg);
    await rmdir(directory);
  });
  const corridor = createCrosswalkWeatherScenario({ fog: true });
  corridor.weather.ambient = [
    { tick: 0, until_tick: 3, condition: "clear", time_of_day_h: 17.5 },
    { tick: 3, until_tick: 2401, condition: "fog", visibility_m: 12, grip_scale: 0.72 },
  ];
  const manifest = await writeCorridorPackage(corridor, pkg);
  const base = await startCli(t, "--manifest", manifest);
  const first = await (await fetch(base + "/api/session")).json();
  assert.deepEqual(first.state.settings, { mode: "corridor" });
  assert.deepEqual(first.scene.map.signal_groups.map(group => group.id), ["town", "walk"]);
  assert.equal(first.state.frame.observation.weather.volumes[0].id, "ground-fog");
  assert.equal(first.state.frame.observation.weather.ambient.condition, "clear");
  assert.equal(first.state.frame.observation.range_measurements.length, 2);
  const session_id = first.state.session_id;
  const command = body => fetch(base + "/api/command", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session_id, ...body }),
  });
  for (let revision = 0; revision < 5; revision++) {
    const response = await command({ action: "step", revision });
    assert.equal(response.status, 200);
    await response.text();
  }
  const snapshot = await (await fetch(base + "/api/state")).json();
  assert.equal(snapshot.frame.observation.weather.ambient.visibility_m, 12);
  const cli = spawnSync(process.execPath, ["research/corridor-cli.mjs", manifest], { encoding: "utf8", maxBuffer: 32_000_000 });
  assert.equal(cli.status, 0, cli.stderr);
  // The CLI stream carries protocol-1 signals_delta frames and the server full signals; compare after expanding the deltas.
  const records = expandSignalDeltas(cli.stdout.split("\n").filter(Boolean).map(line => JSON.parse(line)));
  assert.deepEqual(first.scene, records[0]);
  assert.deepEqual(snapshot.frame, records[6]);
  const invalid = await command({ action: "reset", revision: 5, manifest: "another.json" });
  assert.equal(invalid.status, 400);
  await invalid.text();
  const wrongMode = await command({ action: "reset", revision: 5, capacity: 2, seed: 42 });
  assert.equal(wrongMode.status, 400);
  await wrongMode.text();
  const reset = await command({ action: "reset", revision: 5 });
  assert.equal(reset.status, 200);
  assert.deepEqual(await reset.json(), { ...first.state, revision: 6, generation: 1 });
});

test("the local session and the headless exploration core apply the same window action", async t => {
  const trial = createExplorationTrial({ mergeIndex: 0 });
  const { base, state, command } = await setup(t, { exploration: trial });
  const first = await (await fetch(base + "/api/session")).json();
  assert.deepEqual(first.state.settings, { mode: "exploration", window_min: -4, window_max: 1 });
  assert.deepEqual(first.scene.map, trial.map);
  assert.equal(first.scene.map.merge_zones[0].target_lane_id, trial.merge.target_lane_id);
  const rejected = await command({ action: "step", revision: 0, window_index: -5 });
  assert.equal(rejected.status, 400);
  await rejected.text();
  assert.deepEqual(await state(), first.state);
  const world = new HybridCorridorWorld();
  world.reset(trial);
  const shift = await command({ action: "step", revision: 0, window_index: -1 });
  assert.equal(shift.status, 200);
  assert.deepEqual((await shift.json()).frame, frameMessage(world.step({ window_index: -1 })));
  const secondClient = await (await fetch(base + "/api/session")).json();
  assert.deepEqual(secondClient.scene, first.scene);
  assert.deepEqual(secondClient.state.frame.observation.exploration.window_indexes, [-1, 0, 1, 2]);
  const reset = await command({ action: "reset", revision: 1 });
  assert.equal(reset.status, 200);
  assert.deepEqual(await reset.json(), { ...first.state, revision: 2, generation: 1 });
});

test("appending exploration chunks publishes the latest geometry to every client until reset", async t => {
  const trial = createExplorationTrial({ allowExtension: true });
  const { base, state, command } = await setup(t, { exploration: trial });
  const session = async () => (await fetch(base + "/api/session")).json();
  const first = await session();
  assert.equal(first.scene.manifest.generation.indexes.at(-1), 5);
  assert.equal(first.state.settings.window_max, 1);
  assert.equal(first.state.scene_revision, 0);
  assert.equal(first.state.settings.extend_available, true);

  const append = await command({ action: "step", revision: 0, extend_chunks: 2 });
  assert.equal(append.status, 200, await append.clone().text());
  const appended = await append.json();
  assert.equal(appended.generation, first.state.generation);
  assert.equal(appended.revision, 1);
  assert.equal(appended.scene_revision, 1);
  assert.equal(appended.frame.observation.tick, 1);
  assert.equal(appended.frame.observation.scene_revision, 1);
  assert.equal(appended.frame.scene_update, undefined);
  assert.equal(appended.settings.window_max, 3);
  assert.deepEqual(await state(), appended);

  const secondClient = await session();
  assert.deepEqual(secondClient.state, appended);
  assert.equal(secondClient.scene.scene_revision, 1);
  assert.deepEqual(secondClient.scene.manifest.generation.indexes.slice(-3), [5, 6, 7]);
  assert(secondClient.scene.map.lanes.length > first.scene.map.lanes.length);
  assert(first.scene.map.lanes.every(lane => secondClient.scene.map.lanes.some(updated => updated.id === lane.id)));

  const shift = await command({ action: "step", revision: 1, window_index: 3 });
  assert.equal(shift.status, 200);
  assert.equal((await shift.json()).scene_revision, 1);
  const reset = await command({ action: "reset", revision: 2 });
  assert.equal(reset.status, 200);
  await reset.text();
  assert.deepEqual(await session(), { scene: first.scene, state: { ...first.state, revision: 3, generation: 1 } });
});

test("rejecting an out-of-range exploration append leaves the scene and controls unchanged", async t => {
  const trial = createExplorationTrial({ from: 999_990, allowExtension: true });
  const { base, command } = await setup(t, { exploration: trial });
  const session = async () => (await fetch(base + "/api/session")).json();
  const before = await session();
  assert.equal(before.state.settings.extend_available, false);
  const rejected = await command({ action: "step", revision: 0, extend_chunks: 1 });
  assert.equal(rejected.status, 400);
  await rejected.text();
  assert.deepEqual(await session(), before);
});

test("selecting a checkpoint excludes the other server scenario sources", async () => {
  const { createSimulationServer } = await import("./simulation-server.mjs");
  assert.throws(() => createSimulationServer({ checkpoint: {}, scenario: {} }), /choose one/i);
  assert.throws(() => createSimulationServer({ checkpoint: {}, exploration: {} }), /choose one/i);
  for (const flags of [["--manifest", "unused.json"], ["--exploration"], ["--merge", "0"]]) {
    const result = spawnSync(process.execPath, ["research/simulation-server.mjs", "--resume", "unused.json", ...flags], {
      encoding: "utf8", timeout: 5000,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--resume.*--manifest.*--exploration.*--merge/);
  }
});

test("a resumed session steps and resets from its saved exploration branch", async t => {
  const trial = createExplorationTrial({ extensions: [{ tick: 60, chunks: 3 }] });
  const world = new HybridCorridorWorld();
  world.reset(trial);
  const grown = world.step({ extend_chunks: 2 });
  let saved = world.step({ window_index: 3 });
  while (saved.observation.tick < 60) saved = world.step();
  const checkpoint = world.checkpoint();
  const { base, command } = await setup(t, { checkpoint });
  checkpoint.version = 0;
  const session = async () => (await fetch(base + "/api/session")).json();
  const first = await session();
  assert.deepEqual(first.scene, grown.scene_update);
  assert.deepEqual(first.state.frame, initialFrame(saved.observation));
  assert.deepEqual(first.state.settings, { mode: "exploration", window_min: -4, window_max: 3, extend_available: true });
  assert.equal(first.state.scene_revision, 1);
  assert.equal(first.state.status, "paused");
  const history = async since => {
    const response = await fetch(`${base}/api/events?since=${since}`);
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.deepEqual(await history(0), { session_id: first.state.session_id, generation: 0,
    oldest_since: 60, last_tick: 60, truncated: true, events: [] });

  const step = await command({ action: "step", revision: 0, window_index: 1 });
  assert.equal(step.status, 200);
  const next = world.step({ window_index: 1 });
  assert.deepEqual((await step.json()).frame, frameMessage(next));
  assert.deepEqual((await session()).scene, next.scene_update);
  assert.deepEqual((await history(60)).events, next.events);

  const extend = await command({ action: "step", revision: 1, extend_chunks: 1 });
  assert.equal(extend.status, 200);
  assert.deepEqual((await extend.json()).frame, frameMessage(world.step({ extend_chunks: 1 })));

  const reset = await command({ action: "reset", revision: 2 });
  assert.equal(reset.status, 200);
  await reset.text();
  assert.deepEqual(await session(), { scene: first.scene, state: { ...first.state, revision: 3, generation: 1 } });
  assert.deepEqual(await history(60), { session_id: first.state.session_id, generation: 1,
    oldest_since: 60, last_tick: 60, truncated: false, events: [] });

  const play = await command({ action: "play", revision: 3 });
  assert.equal(play.status, 200);
  assert.equal((await play.json()).status, "running");
  await new Promise(resolve => setTimeout(resolve, first.scene.manifest.step_ns / 1e6 * 2));
  const pause = await command({ action: "pause", revision: 4 });
  assert.equal(pause.status, 200);
  const paused = await pause.json();
  assert.equal(paused.scene_revision, 2);
  assert(paused.frame.observation.tick > saved.observation.tick);
});

test("the CLI resumes a completed checkpoint from a UTF-8 JSON file with a BOM", async t => {
  const world = new HybridCorridorWorld();
  world.reset(createExplorationTrial());
  let terminal;
  do terminal = world.step(); while (!terminal.done);
  const checkpoint = world.checkpoint();
  const directory = await mkdtemp(join(process.cwd(), ".junction-server-test-"));
  const path = join(directory, "saved.json");
  t.after(async () => {
    await unlink(path);
    await rmdir(directory);
  });
  await writeFile(path, "\uFEFF" + JSON.stringify(checkpoint), "utf8");

  const base = await startCli(t, "--resume", path);
  const { state } = await (await fetch(base + "/api/session")).json();
  assert.equal(state.status, "completed");
  assert.deepEqual(state.frame, { ...initialFrame(terminal.observation), done: true, end_reason: terminal.end_reason });
  const command = action => fetch(base + "/api/command", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session_id: state.session_id, action, revision: 0 }),
  });
  const play = await command("play");
  assert.equal(play.status, 409);
  await play.text();
  const reset = await command("reset");
  assert.equal(reset.status, 200);
  assert.deepEqual(await reset.json(), { ...state, revision: 1, generation: 1 });
});
