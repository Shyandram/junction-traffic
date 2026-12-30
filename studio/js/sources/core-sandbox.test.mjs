// v0.6 T4: CoreSandboxSource against a fake fetch (no core needed). The real core path is covered by the browser smoke.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { CoreSandboxSource, declaredSettings, openCoreSandbox } from "./core-sandbox.js";
import { interpolateObservation } from "./common.js";

const SCENE = { type: "scene", protocol_version: 1, manifest: { step_ns: 100000000 },
  map: { topology_version: "connected-3d-v1", lanes: [{ id: "a", centerline_m: [[0, 0, 0], [100, 0, 0]], width_m: 3.5 }] } };
const frameAt = (tick, extra = {}) => ({ type: "frame", done: false, events: [], observation: { tick, time_ns: tick * 1e8, signals: { g: { state: "green" } }, closed_lane_ids: [],
  agents: [{ id: "c1", type: "car", valid: true, position_m: [tick, 0, 0], yaw_rad: 0, length_m: 4.5, width_m: 1.8, velocity_mps: [10, 0, 0], wait_reason: null, ...extra }] } });

// A fake studio server: records every call and answers like the T2 routes.
function fakeServer({ openReply = null, failStep = null, doneAt = Infinity, unmapped = [] } = {}) {
  const calls = [];
  let sessions = 0;
  const ticks = new Map();
  const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const fetchFn = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method, url: String(url), body });
    const path = String(url).replace("/studio-api/core-sandbox", "");
    if (path === "/open") {
      if (openReply) return reply(openReply.status, openReply.body);
      const id = `${(++sessions).toString(16).padStart(16, "0")}`;
      ticks.set(id, 0);
      return reply(200, { id, scene: SCENE, frame: frameAt(0), unmapped });
    }
    const [, id, action] = path.split("/");
    if (method === "DELETE") return reply(200, { id, clean: true });
    if (action === "step") {
      if (failStep) return reply(failStep.status, failStep.body);
      const frames = [];
      for (let i = 0; i < body.ticks; i++) {
        const tick = ticks.get(id) + 1;
        ticks.set(id, tick);
        frames.push({ ...frameAt(tick), done: tick >= doneAt });
        if (tick >= doneAt) break;
      }
      return reply(200, { frames, events: [], done: frames.at(-1)?.done === true });
    }
    return reply(404, { error: "no route", code: "unknown_session" });
  };
  return { fetchFn, calls };
}

const open = (server, settings = { seed: 7 }, options = {}) => openCoreSandbox("junction", settings, { fetchFn: server.fetchFn, ...options });
const steps = server => server.calls.filter(call => call.url.endsWith("/step"));
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

test("v06 CoreSandboxSource ignores optional frame fields it does not know", async () => {
  const server = fakeServer();
  const source = await open(server);
  const odd = { ...frameAt(1, { extra_unknown: { deep: [1, 2] } }), riders: [{ agent_id: "c1", state: "mystery" }], ragdolls: [{ nothing: 1 }], extra_unknown: 5 };
  assert.doesNotThrow(() => source.ingest(odd));
  assert.equal(source.frames.length, 2);
  assert.equal(source.frames[1].observation.agents[0].extra_unknown.deep.length, 2);
});

test("v06 a frame stream without riders or ragdolls plays as before", async () => {
  const server = fakeServer();
  const source = await open(server);
  assert.equal(source.status, "paused");
  assert.equal(source.kind, "sandbox");
  source.play();
  source.advance(0.5); // asks for a batch
  await source.inFlight;
  assert.equal(steps(server)[0].body.ticks, 10, "the batch size is K-03");
  source.advance(0.25);
  const sample = source.sample();
  assert.ok(sample.scene === SCENE && /^sandbox:\d+$/u.test(sample.sceneKey));
  const [agent] = sample.observation.agents;
  assert.ok(agent.position_m[0] > 0 && agent.position_m[0] < 10, "interpolated between core frames");
  assert.equal(agent.speed, 10);
  assert.deepEqual(sample.observation.signals, { g: { state: "green" } });
  assert.ok(source.time <= source.bufferEnd);
});

test("a core frame's closed lanes reach the sampled observation (flow-8: the stream now carries the list once)", async () => {
  const source = await open(fakeServer());
  for (const tick of [1, 2]) source.ingest({ ...frameAt(tick), observation: { ...frameAt(tick).observation, closed_lane_ids: ["a"] } });
  source.simTime = 0.15; // between the two frames
  assert.deepEqual(source.sample().observation.closed_lane_ids, ["a"]);
});

test("the guardrail replay interpolates shared edges and snaps to a new connection after removal", () => {
  const station = (x, y) => [[x, y + 1, 0], [x, y - 1, 0]];
  const observation = (tick, displacement, connected = true) => ({
    tick,
    time_ns: tick * 1e8,
    agents: [],
    physics_objects: [
      { id: "left", position_m: [0, 0, 0], guardrail_profile: {
        joined: [false, connected], stations_m: [station(0, 0), station(1, displacement)],
      } },
      ...(connected ? [{ id: "right", position_m: [2, 0, 0], guardrail_profile: {
        joined: [true, false], stations_m: [station(1, displacement), station(2, 0)],
      } }] : []),
    ],
  });
  const old = observation(1, 0), moved = observation(2, 2), cut = observation(3, 0, false);
  const [left, right] = interpolateObservation(old, moved, 0.25).objects;
  assert.deepEqual(left.guardrail_profile.stations_m[1], station(1, 0.5));
  assert.deepEqual(left.guardrail_profile.stations_m[1], right.guardrail_profile.stations_m[0]);
  const [after] = interpolateObservation(moved, cut, 0.75).objects;
  assert.deepEqual(after.guardrail_profile, cut.physics_objects[0].guardrail_profile);
});

test("released guardrail replay rotates the saved profile with its rigid span or isolated section", () => {
  const localStation = (x, y) => [[x, y + 0.12, 0], [x, y - 0.12, 0]];
  const seam = localStation(1, 0.3);
  const first = [localStation(-1, 0), seam];
  const second = [seam, localStation(3, 0.15)];
  const loose = [localStation(-1, 0.3), localStation(1, 0)];
  const atPose = (point, origin, yaw) => {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    return [origin[0] + c * point[0] - s * point[1], origin[1] + s * point[0] + c * point[1], point[2]];
  };
  const observation = (tick, origin, yaw) => {
    const rail = (id, anchor, stations, joined, group) => ({
      id, position_m: atPose(anchor, origin, yaw),
      yaw_rad: yaw, guardrail_released: true, ...(group && { guardrail_span_id: group }),
      guardrail_profile: { joined, stations_m: stations.map(station => station.map(point => atPose(point, origin, yaw))) },
    });
    return { tick, time_ns: tick * 1e8, agents: [], physics_objects: [
      rail("root", [0, 0, 0], first, [false, true], "root"),
      rail("member", [2, 0, 0], second, [true, false], "root"),
      rail("isolated", [0, 0, 0], loose, [false, false]),
    ] };
  };
  const from = observation(1, [2, 3], Math.PI - 0.4);
  const to = observation(2, [6, 5], -Math.PI + 0.4);
  const midpoint = interpolateObservation(from, to, 0.5).objects;
  const expected = observation(2, [4, 4], Math.PI).physics_objects;
  const closePoint = (actual, wanted) => actual.forEach((value, axis) => {
    assert.ok(Math.abs(value - wanted[axis]) < 1e-12, `axis ${axis}: got ${value}, expected ${wanted[axis]}`);
  });
  midpoint.forEach((row, index) => {
    closePoint(row.position_m, expected[index].position_m);
    row.guardrail_profile.stations_m.forEach((station, i) => station.forEach((point, j) =>
      closePoint(point, expected[index].guardrail_profile.stations_m[i][j])));
  });
  assert.deepEqual(midpoint[0].guardrail_profile.stations_m[1], midpoint[1].guardrail_profile.stations_m[0]);
});

test("released flexible guardrail sections interpolate their own bend and retain a common seam", () => {
  const edge = (x, y) => [[x, y + 0.12, 0], [x, y - 0.12, 0]];
  const state = (tick, y, memberYaw) => {
    const rail = (id, position_m, yaw_rad, joined, stations_m) => ({
      id, position_m, yaw_rad, guardrail_released: true, guardrail_span_id: "root",
      guardrail_profile: { joined, stations_m, flexible_span: true, ...(joined[1] && { next_joint: {
        rotation_rad: memberYaw, permanent_rotation_rad: memberYaw / 2, elastic_moment_nm: memberYaw * 2_000,
        plastic_work_j: memberYaw * 100,
      } }) },
    });
    return { tick, time_ns: tick * 1e8, agents: [], physics_objects: [
      rail("root", [0, 0, 0], 0, [false, true], [edge(-1, 0), edge(1, 0)]),
      rail("member", [2, y / 2, 0], memberYaw, [true, false], [edge(1, 0), edge(3, y)]),
    ] };
  };
  const [root, member] = interpolateObservation(state(1, 0, 0), state(2, 1, 0.5), 0.5).objects;
  assert.deepEqual(member.position_m, [2, 0.25, 0]);
  assert.ok(Math.abs(member.yaw_rad - 0.25) < 1e-12);
  assert.equal(member.guardrail_profile.flexible_span, true);
  assert.deepEqual(root.guardrail_profile.next_joint, {
    rotation_rad: 0.25, permanent_rotation_rad: 0.125, elastic_moment_nm: 500, plastic_work_j: 25,
  });
  assert.equal(member.guardrail_profile.next_joint, undefined);
  assert.deepEqual(member.guardrail_profile.stations_m[0], root.guardrail_profile.stations_m[1]);
  assert.deepEqual(member.guardrail_profile.stations_m[1], edge(3, 0.5));
});

test("articulated replay interpolates trailer roll and wheel loads without altering the tractor", () => {
  const body = { position_m: [0, 0, 0], yaw_rad: 0 };
  const sample = (tick, roll, loads) => ({
    tick, time_ns: tick * 1e8,
    agents: [{
      id: "truck", type: "articulated_vehicle", position_m: [0, 0, 0], yaw_rad: 0,
      articulation: { tractor: body, hitch: { tractor_point_m: [1, roll, 1.5], trailer_point_m: [1, roll, 1.5 + roll],
        tractor_velocity_mps: [2, roll, 0], trailer_velocity_mps: [2, roll, roll] },
        trailer: { ...body, roll_rad: roll, roll_rate_rad_s: roll, axle_wheel_loads_n: loads,
        roll_phase: tick === 1 ? "suspension" : "rocking", roll_axis_offset_m: [-roll, roll],
        axle_roll_rad: roll / 2, axle_roll_offset_m: [-roll / 4, roll / 2] } },
    }],
  });
  const from = sample(1, 0, [40_000, 40_000]), to = sample(2, 0.4, [0, 80_000]);
  const [{ articulation }] = interpolateObservation(from, to, 0.5).agents;
  assert.equal(articulation.tractor.roll_rad, undefined);
  assert.ok(Math.abs(articulation.trailer.roll_rad - 0.2) < 1e-12);
  assert.equal(articulation.trailer.roll_rate_rad_s, 0.2);
  assert.deepEqual(articulation.trailer.axle_wheel_loads_n, [20_000, 60_000]);
  assert.deepEqual(articulation.trailer.roll_axis_offset_m, [-0.2, 0.2]);
  assert.deepEqual(articulation.trailer.axle_roll_offset_m, [-0.05, 0.1]);
  assert.ok(Math.abs(articulation.trailer.axle_roll_rad - 0.1) < 1e-12);
  assert.deepEqual(articulation.hitch.tractor_point_m, [1, 0.2, 1.5]);
  assert.ok(Math.abs(articulation.hitch.trailer_point_m[2] - 1.7) < 1e-12);
  assert.deepEqual(articulation.hitch.trailer_velocity_mps, [2, 0.2, 0.2]);
  assert.equal(interpolateObservation(from, to, 0.25).agents[0].articulation.trailer.roll_phase, "suspension");
});

test("single-vehicle replay interpolates heave independently of the axle reference", () => {
  const sample = (tick, displacement, rate) => ({ tick, time_ns: tick * 1e8, agents: [{
    id: "pickup", type: "car", position_m: [tick, 0, 0.1], yaw_rad: 0,
    suspension_heave_m: displacement, suspension_heave_rate_mps: rate,
  }] });
  const [{ position_m, suspension_heave_m, suspension_heave_rate_mps }] =
    interpolateObservation(sample(1, 0, -1), sample(2, -0.1, 0), 0.5).agents;
  assert.deepEqual(position_m, [1.5, 0, 0.1]);
  assert.equal(suspension_heave_m, -0.05);
  assert.equal(suspension_heave_rate_mps, -0.5);
});

test("articulated replay interpolates fifth-wheel force and tractor suspension motion", () => {
  const body = { position_m: [0, 0, 0], yaw_rad: 0 };
  const sample = (tick, value) => ({ tick, time_ns: tick * 1e8,
    agents: [{ id: "truck", type: "articulated_vehicle", ...body,
      articulation: { tractor: { ...body, suspension_heave_m: value / 10, suspension_heave_rate_mps: value / 5,
        pitch_rad: -value / 20, pitch_rate_rad_s: -value / 10 }, trailer: { ...body, road_bank_rad: value / 10,
          pitch_rad: value / 5, pitch_rate_rad_s: value / 4, pitch_pivot_m: [-3.5, value / 4, value / 8] },
        road_plane: { origin_m: [value, 0, value / 10], gradient_xy: [value / 10, 0], ...(value && { model: "lane_profile" }) },
        hitch: { vertical_force_n: value * 10000, tractor_point_m: [0, 0, value], trailer_point_m: [0, 0, value],
          tractor_velocity_mps: [0, 0, value], trailer_velocity_mps: [0, 0, value] } },
    }],
  });
  const [{ articulation }] = interpolateObservation(sample(1, 0), sample(2, 1), 0.5).agents;
  assert.equal(articulation.tractor.suspension_heave_m, 0.05);
  assert.equal(articulation.tractor.suspension_heave_rate_mps, 0.1);
  assert.equal(articulation.tractor.pitch_rad, -0.025);
  assert.equal(articulation.tractor.pitch_rate_rad_s, -0.05);
  assert.equal(articulation.hitch.vertical_force_n, 5000);
  assert.equal(articulation.trailer.suspension_heave_m, undefined);
  assert.equal(articulation.trailer.road_bank_rad, 0.05);
  assert.equal(articulation.trailer.pitch_rad, 0.1);
  assert.equal(articulation.trailer.pitch_rate_rad_s, 0.125);
  assert.deepEqual(articulation.trailer.pitch_pivot_m, [-3.5, 0.125, 0.0625]);
  assert.deepEqual(articulation.road_plane, { origin_m: [1, 0, 0.1], gradient_xy: [0.1, 0], model: "lane_profile" });
  const earlier = interpolateObservation(sample(1, 0), sample(2, 1), 0.25).agents[0].articulation;
  assert.deepEqual(earlier.road_plane, { origin_m: [0, 0, 0], gradient_xy: [0, 0] });
});

test("articulated replay keeps the hitch angle continuous across wrapped headings", () => {
  const part = yaw_rad => ({ position_m: [0, 0, 0], yaw_rad });
  const sample = (tick, tractor, trailer, angle, engaged) => ({
    tick, time_ns: tick * 1e8,
    agents: [{
      id: "truck", type: "articulated_vehicle", position_m: [0, 0, 0], yaw_rad: tractor,
      articulation: { tractor: part(tractor), trailer: part(trailer),
        hitch_stop: { angle_rad: angle, limit_rad: 0.3, angular_impulse_nms: engaged ? 1200 : 0, engaged } },
    }],
  });
  const from = sample(1, 3.1, 3.4 - 2 * Math.PI, 0.3, true);
  const to = sample(2, -3.1, -2.9, 0.2, false);
  const [{ articulation }] = interpolateObservation(from, to, 0.5).agents;
  assert.ok(Math.abs(articulation.hitch_stop.angle_rad - 0.25) < 1e-12);
  assert.equal(articulation.hitch_stop.engaged, false);
  assert.equal(articulation.hitch_stop.angular_impulse_nms, 0);
});

test("a hitch yaw cushion follows the interpolated approach to its engagement angle", () => {
  const sample = (tick, angle, moment) => ({ tick, time_ns: tick * 1e8, agents: [{
    id: "truck", type: "articulated_vehicle", position_m: [0, 0, 0], yaw_rad: 0,
    articulation: { tractor: { position_m: [0, 0, 0], yaw_rad: 0 }, trailer: { position_m: [0, 0, 0], yaw_rad: angle },
      hitch_stop: { angle_rad: angle, limit_rad: 0.5, angular_impulse_nms: 0, engaged: false,
        cushion: { engagement_angle_rad: 0.2, compression_rad: Math.max(0, angle - 0.2), resisting_moment_nm: moment } } },
  }] });
  const from = sample(1, 0.1, 0), to = sample(2, 0.3, 500);
  const read = fraction => interpolateObservation(from, to, fraction).agents[0].articulation.hitch_stop.cushion;
  assert.equal(read(0.25).compression_rad, 0);
  assert.equal(read(0.25).resisting_moment_nm, 0);
  assert.ok(Math.abs(read(0.75).compression_rad - 0.05) < 1e-12);
  assert.ok(Math.abs(read(0.75).resisting_moment_nm - 250) < 1e-10);
});

test("v06 a closed session sets status error with the server message and stops requesting", async () => {
  const server = fakeServer({ failStep: { status: 410, body: { error: "工作階段已結束。", code: "session_closed" } } });
  const source = await open(server);
  source.play();
  source.advance(0.1);
  await source.inFlight;
  assert.equal(source.status, "error");
  assert.equal(source.error.code, "session_closed");
  assert.match(source.message, /工作階段已結束/u);
  const before = steps(server).length;
  source.advance(0.1);
  source.advance(0.1);
  await settle();
  assert.equal(steps(server).length, before, "no further requests after the error");
  assert.equal(source.sample(), null);
  assert.equal(source.status, "error");
});

test("v06 applying settings opens a new session with the same seed and does not mutate the running one", async () => {
  const server = fakeServer();
  const source = await open(server, { seed: 11, weather: "clear" });
  const first = source.sessionId;
  await source.reset({ seed: undefined, weather: "rain" });
  const opens = server.calls.filter(call => call.url.endsWith("/open"));
  assert.equal(opens.length, 2);
  assert.equal(opens[1].body.settings.seed, 11, "the seed is carried over");
  assert.equal(opens[1].body.settings.weather, "rain");
  assert.notEqual(source.sessionId, first);
  const kinds = server.calls.map(call => `${call.method} ${call.url.replace("/studio-api/core-sandbox", "")}`);
  assert.ok(kinds.indexOf("POST /open") < kinds.lastIndexOf("POST /open") && kinds.includes(`DELETE /${first}`), "the old session is closed, not edited");
  assert.ok(kinds.every(line => !line.startsWith("PATCH") && !line.startsWith("PUT")), "no settings are sent to a running session");
  assert.equal(source.capabilities.settings, "restart");
  assert.equal(source.settings.weather, "rain");
});

test("v06 unmapped rows from the open reply are exposed with level and reason", async () => {
  const rows = [{ key: "reaction", value: 0.9, level: "ignored", reason: "核心沒有反應時間設定" },
    { key: "trafficControl", value: "flagger", level: "blocked", reason: "延後" }];
  const source = await open(fakeServer({ unmapped: rows }));
  assert.deepEqual(source.unmapped, rows);
  assert.ok(source.unmapped.every(row => row.level && row.reason));
});

test("v06 an unavailable core shows an error state and never falls back to the JS engine", async () => {
  for (const [status, code] of [[501, "not_available"], [503, "core_unavailable"]]) {
    const server = fakeServer({ openReply: { status, body: { error: "x", code } } });
    const source = await open(server);
    assert.equal(source.status, "error");
    assert.equal(source.error.code, code);
    assert.ok(source.message.length > 10);
    assert.equal(source.sample(), null);
    source.play();
    assert.equal(source.status, "error");
    assert.ok(server.calls.every(call => call.url.startsWith("/studio-api/core-sandbox")), "only the core is asked");
  }
});

test("v06 a network failure and a timeout are error states with their own code", async () => {
  const down = await openCoreSandbox("junction", {}, { fetchFn: async () => { throw new TypeError("fetch failed"); } });
  assert.equal(down.status, "error");
  assert.equal(down.error.code, "network");
  const silent = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
  const slow = await openCoreSandbox("junction", {}, { fetchFn: silent, timeoutMs: 20 });
  assert.equal(slow.status, "error");
  assert.equal(slow.error.code, "timeout");
});

test("v06 only the keys the exporter declares are sent", async () => {
  const sent = declaredSettings("junction", { seed: 3, weather: "fog", windFrom: 1.2, "../x": 1, packageDir: "/tmp/x", fidelity: undefined, rules: { lanes: { a: { speed_mps: 5 } } } });
  assert.deepEqual(Object.keys(sent).sort(), ["rules", "seed", "weather"]);
  assert.deepEqual(declaredSettings("junction", { rules: {} }), {});
  const server = fakeServer();
  await open(server, { seed: 3, windFrom: 2 });
  assert.deepEqual(server.calls[0].body, { scenarioId: "junction", settings: { seed: 3 }, durationS: 3600 });
});

test("v06 step moves one tick forward, never back, and the end of the session ends playback", async () => {
  const server = fakeServer({ doneAt: 3 });
  const source = await open(server);
  await source.step(1);
  assert.ok(Math.abs(source.time - 0.1) < 1e-9);
  await source.step(-1);
  assert.ok(Math.abs(source.time - 0.1) < 1e-9, "no backwards step");
  await source.step(1);
  await source.step(1);
  assert.equal(source.status, "done");
  assert.equal(source.done, true);
});

test("v06 core-sandbox.js and its adapter import nothing from the JS engine and start no worker", () => {
  for (const file of ["core-sandbox.js", "core-frame-adapter.js"]) {
    const text = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    const imports = text.split("\n").filter(line => /^\s*import\b/u.test(line) || /\bimport\(/u.test(line));
    assert.ok(imports.length > 0);
    for (const line of imports) assert.ok(!/engine\.js|sandbox-worker|\.\/sandbox\.js/u.test(line), line);
    assert.ok(!/new Worker/u.test(text), `${file} starts no worker`);
  }
});

test("v06 dispose closes the session on the server", async () => {
  const server = fakeServer();
  const source = await open(server);
  const id = source.sessionId;
  source.dispose();
  await settle();
  assert.ok(server.calls.some(call => call.method === "DELETE" && call.url.endsWith(`/${id}`)));
  assert.ok(source instanceof CoreSandboxSource);
});
