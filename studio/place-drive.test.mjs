import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { laneChoices } from "./js/drive-info.js";
import { LIMITS, MAX_DRIVES, actionOf, createPlaceDrive, placeSpec } from "./place-drive.mjs";
import { ReplaySource } from "./js/sources/replay.js";
import { needsPlaces } from "../research/private-places.mjs";
import { PLACES } from "./js/places.js";

const cli = process.env.JUNCTION_CORE_CLI;
const skip = cli ? false : "JUNCTION_CORE_CLI is not set";

const pilsen = PLACES.find(place => place.id === "place-chicago-pilsen");
const record = (place, extra = {}) => ({ input: { parsed: { origin: { lat: place.lat, lon: place.lon } } },
  snapshot: { path: "studio/runs/osm/job-x/osm.json", original_path: place.snapshots[0].path },
  settings: { half_size_m: place.halfSizeM, seed: 42, demand: { level: "normal" }, pedestrians: "none", ...extra } });

async function runsWith(document) {
  const runs = await mkdtemp(join(tmpdir(), "drive-runs-"));
  await mkdir(join(runs, "a-package"));
  await writeFile(join(runs, "a-package", "studio-run.json"), JSON.stringify({ ...document, outputs: [{ path: "studio/runs/a.jsonl" }] }));
  return runs;
}

test("a known place's package is driven as that place; another one by its area; some not at all", () => {
  assert.deepEqual(placeSpec(record(pilsen)).spec, { id: pilsen.id, seed: 42, traffic: "normal", pedestrians: "none" });
  const own = { ...record(pilsen), snapshot: { path: "studio/runs/osm/job-x/osm.json" } };
  const { spec } = placeSpec(own, () => false);
  assert.equal(spec.area.snapshot, "studio/runs/osm/job-x/osm.json");
  assert.equal(spec.area.half_size_m, pilsen.halfSizeM);
  assert.match(placeSpec(record(pilsen, { bounds: {} })).reason, /框選/);
  assert.ok(placeSpec(null).reason);
});

test("a listed place that is a stated rectangle (Hsinchu) is imported by its bounds, and driven as that place",
  { skip: needsPlaces("place-hsinchu-station") }, () => {
  const hsinchu = PLACES.find(place => place.id === "place-hsinchu-station");
  const boxed = bounds => ({ ...record(hsinchu), settings: { bounds, seed: 42, pedestrians: "none" } });
  assert.deepEqual(placeSpec(boxed({ ...hsinchu.bounds })).spec, { id: hsinchu.id, seed: 42, traffic: "trips", pedestrians: "none" });
  assert.match(placeSpec(boxed({ ...hsinchu.bounds, maxlat: hsinchu.bounds.maxlat + 0.001 })).reason, /框選/);
});

test("controls become port actions, and anything out of range is refused", () => {
  assert.equal(actionOf({ mode: "auto" }), null);
  assert.deepEqual(actionOf({ mode: "target", speed_mps: 8 }), { target_speed_mps: 8 });
  assert.deepEqual(actionOf({ mode: "pedal", accel_mps2: -4 }), { acceleration_mps2: -4 });
  assert.deepEqual(actionOf({ mode: "auto", offset_m: -0.5, lane_change: "z1" }), { lateral_target_m: -0.5, lane_change_zone_id: "z1" });
  assert.deepEqual(actionOf({ mode: "target", speed_mps: 8, offset_m: 0.5 }), { target_speed_mps: 8, lateral_target_m: 0.5 });
  for (const bad of [null, {}, { mode: "fly" }, { mode: "target", speed_mps: -1 }, { mode: "target", speed_mps: LIMITS.speed_mps + 1 },
    { mode: "target", speed_mps: "8" },
    { mode: "auto", offset_m: 9 }, { mode: "auto", offset_m: "1" }, { mode: "auto", lane_change: 3 }, { mode: "auto", lane_change: "" }, { mode: "target", speed_mps: NaN }, { mode: "pedal", accel_mps2: -20 }, { mode: "pedal", accel_mps2: 9 }]) {
    assert.throws(() => actionOf(bad), { status: 400 }, JSON.stringify(bad));
  }
});

test("steering wheel and pedals are chosen at the start, and a drive takes only its own kind of control", async () => {
  assert.deepEqual(actionOf({ mode: "pedals", steer_rad: -0.2, throttle: 0.5, brake: 0 }), { steer_rad: -0.2, throttle: 0.5, brake: 0 });
  for (const bad of [{ mode: "pedals" }, { mode: "pedals", steer_rad: 0, throttle: 2, brake: 0 }, { mode: "pedals", steer_rad: "1", throttle: 0, brake: 0 },
    { mode: "pedals", steer_rad: 9, throttle: 0, brake: 0 }, { mode: "pedals", steer_rad: 0, throttle: 0, brake: 0, lane_change: "z" }]) {
    assert.throws(() => actionOf(bad), { status: 400 }, JSON.stringify(bad));
  }
  const runs = await runsWith(record(pilsen));
  const hosts = fakeHosts();
  const drives = createPlaceDrive({ runs, coreCli: () => "/core", spawn: hosts.spawn });
  try {
    await assert.rejects(drives.start({ run: "a.jsonl", level: "fly" }), { status: 400 });
    const wheel = await opened(drives, { run: "a.jsonl", level: "pedals" });
    assert.equal(wheel.level, "pedals");
    assert.equal(hosts.made.at(-1).asked[0].level, "pedals");
    await assert.rejects(drives.step(wheel.id, { control: { mode: "auto" } }), { status: 400 });
    await drives.step(wheel.id, { control: { mode: "pedals", steer_rad: 0, throttle: 0, brake: 0 } });
    const route = await opened(drives, { run: "a.jsonl" });
    assert.equal(route.level, "route");
    await assert.rejects(drives.step(route.id, { control: { mode: "pedals", steer_rad: 0, throttle: 0, brake: 0 } }), { status: 400 });
  } finally {
    await drives.closeAll();
  }
});

test("the real core: a drive with steering wheel and pedals leaves the road, and says so", { skip, timeout: 600_000 }, async () => {
  const runs = await runsWith(record(pilsen));
  const drives = createPlaceDrive({ runs, coreCli: () => cli });
  try {
    const open = await opened(drives, { run: "a.jsonl", traffic: "none", level: "pedals" });
    let last;
    for (let i = 0; i < 80 && !last?.end; i++) {
      last = await drives.step(open.id, { control: { mode: "pedals", steer_rad: i < 30 ? 0 : 0.3, throttle: i < 30 ? 0.4 : 0.1, brake: 0 } });
    }
    assert.ok(last.obs.ego.off_road.distance_m > 0, JSON.stringify(last.obs.ego.off_road));
    assert.ok(last.obs.ego.steer_rad > 0.1);
    assert.ok(Array.isArray(last.violations));
  } finally {
    await drives.closeAll();
    await rm(runs, { recursive: true, force: true });
  }
});

// A host that answers at once, or only when told to.
function fakeHosts() {
  const made = [];
  const spawn = () => {
    let done;
    const host = { closed: false, asked: [], hold: null, exited: new Promise(resolve => { done = resolve; }),
      ask(type, body) {
        this.asked.push({ type, ...body });
        if (this.hold && type === "step") return this.hold;
        return Promise.resolve(type === "start" ? { scene: {}, frame: {}, obs: {} } : { frame: {}, obs: {}, end: null });
      },
      close() { this.closed = true; done(); return this.exited; },
      die() { this.closed = true; done(); } };
    made.push(host);
    return host;
  };
  return { made, spawn };
}

test("one drive per page, a limit on all of them, one step at a time, idle and dead ones let go", async () => {
  const runs = await runsWith(record(pilsen));
  const hosts = fakeHosts();
  const drives = createPlaceDrive({ runs, coreCli: () => "/core", spawn: hosts.spawn });
  try {
    const first = (await drives.start({ run: "a.jsonl" })).jobId;
    const second = (await drives.start({ run: "a.jsonl", replaces: first })).jobId;
    assert.equal(hosts.made[0].closed, true, "the page's earlier drive is closed");
    assert.equal(drives.job(second).status, "done");
    let release;
    hosts.made[1].hold = new Promise(resolve => { release = resolve; });
    const step = drives.step(second, { control: { mode: "auto" } });
    await assert.rejects(drives.step(second, { control: { mode: "auto" } }), { status: 409 });
    release({ frame: {}, obs: {}, end: null });
    await step;
    await assert.rejects(drives.step("nope", { control: { mode: "auto" } }), { status: 404 });
    await assert.rejects(drives.start({ run: "a.jsonl", traffic: "rush" }), { status: 400 });
    await assert.rejects(drives.start({ run: "../a.jsonl" }), { status: 400 });
    for (let i = 1; i < MAX_DRIVES; i++) await drives.start({ run: "a.jsonl" });
    await assert.rejects(drives.start({ run: "a.jsonl" }), { status: 429 });
    hosts.made[1].die();
    await new Promise(resolve => setImmediate(resolve));
    await assert.doesNotReject(drives.start({ run: "a.jsonl" }), "a host that died frees its place");
  } finally {
    await drives.closeAll();
    await rm(runs, { recursive: true, force: true });
  }
  assert.ok(hosts.made.every(host => host.closed));
});

test("an idle drive is closed", async () => {
  const runs = await runsWith(record(pilsen));
  const hosts = fakeHosts();
  const drives = createPlaceDrive({ runs, coreCli: () => "/core", spawn: hosts.spawn, idleMs: 20 });
  await drives.start({ run: "a.jsonl" });
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(hosts.made[0].closed, true);
  await rm(runs, { recursive: true, force: true });
});

// The core belongs to the host's process group, so this finds a core left behind.
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function gone(pid) {
  for (let i = 0; i < 100 && alive(pid); i++) await new Promise(resolve => setTimeout(resolve, 100));
  return !alive(pid);
}
async function opened(drives, body) {
  const { jobId } = await drives.start(body);
  for (;;) {
    const job = drives.job(jobId);
    if (job.status === "done") return job.opened;
    assert.equal(job.status, "running", job.error);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

for (const id of ["place-chicago-pilsen", "place-london-bloomsbury"]) {
  test(`the real core: drive at ${id}, take over, save, and load the replay`, { skip, timeout: 600_000 }, async t => {
    const place = PLACES.find(row => row.id === id);
    const runs = await runsWith(record(place));
    const drives = createPlaceDrive({ runs, coreCli: () => cli });
    try {
      let at = performance.now();
      const listed = await drives.ends({ run: "a.jsonl" });
      t.diagnostic(`ends ${((performance.now() - at) / 1000).toFixed(1)} s: ${listed.entries.length} entries, ${listed.exits.length} exits`);
      assert.ok(listed.entries.length && listed.exits.length);
      assert.ok(listed.reach[listed.entry].includes(listed.exit));
      t.diagnostic(listed.entries.concat(listed.exits).map(row => row.label).join("；"));
      assert.ok(listed.entries.some(row => !row.label.startsWith("無名道路")), "road names from the snapshot");
      at = performance.now();
      const open = await opened(drives, { run: "a.jsonl", entry: listed.entry, exit: listed.exit });
      t.diagnostic(`open ${((performance.now() - at) / 1000).toFixed(1)} s`);
      assert.equal(open.scene.type, "scene");
      assert.equal(open.frame.type, "frame");
      assert.equal(open.obs.ego.id, "ego");
      let result;
      at = performance.now();
      for (let i = 0; i < 50; i++) result = await drives.step(open.id, { control: { mode: "auto" } });
      t.diagnostic(`50 steps of 0.1 s in ${((performance.now() - at) / 1000).toFixed(2)} s`);
      assert.equal(result.frame.observation.tick, open.frame.observation.tick + 50);
      // The panel gets only what a driver could know (port's default): one light, nothing of what others mean to do.
      assert.ok(Object.keys(result.obs.signals).length <= 1);
      assert.ok(result.obs.objects.every(row => row.wait_reason === undefined && row.movement_id === undefined));
      assert.ok(Object.keys(result.frame.observation.signals).length >= Object.keys(result.obs.signals).length, "the picture keeps every light");
      // Taking over: the target is followed, lights and signs or not.
      const speeds = [], seen = [];
      for (let i = 0; i < 200 && !result.end; i++) {
        result = await drives.step(open.id, { control: { mode: "target", speed_mps: 6 } });
        if (!result.obs?.ego || !result.obs.route) break; // out at the exit
        speeds.push(result.obs.ego.speed_mps);
        seen.push([result.obs.route.signal?.state, result.obs.route.stop_line?.distance_m, result.obs.ego.speed_mps]);
      }
      t.diagnostic(`held 6 m/s: ${Math.min(...speeds.slice(40)).toFixed(2)} to ${Math.max(...speeds.slice(40)).toFixed(2)}, end ${result.end?.reason}`);
      t.diagnostic(`at the line under a red: ${seen.filter(([state, d]) => state === "red" && d === 0).length} ticks`);
      if (!result.end) {
        for (let i = 0; i < 40 && !result.end; i++) result = await drives.step(open.id, { control: { mode: "pedal", accel_mps2: -4 } });
        assert.ok(result.end || result.obs.ego.speed_mps < 0.1, "the brake stops the car");
      }
      const saved = await drives.save(open.id);
      // Held to the end: nothing stops the car for the person, and the drive ends by itself and can still be saved.
      const second = await opened(drives, { run: "a.jsonl", replaces: open.id, traffic: "none" });
      let last = null;
      for (let i = 0; i < 3000 && !last?.end; i++) last = await drives.step(second.id, { control: { mode: "target", speed_mps: 10 } });
      t.diagnostic(`held 10 m/s with no other traffic: ${last.end?.reason}`);
      assert.equal(last.end?.reason, "goal_reached");
      assert.ok((await drives.save(second.id)).name);
      const text = await readFile(join(runs, saved.name), "utf8");
      const replay = new ReplaySource();
      for (const line of text.split("\n")) replay.ingest(line);
      assert.ok(replay.frames.length > 50);
      assert.equal(JSON.parse(await readFile(join(runs, saved.name.replace(/\.jsonl$/u, ".run.json")), "utf8")).driven_by_hand, true);
    } finally {
      await drives.closeAll();
      await rm(runs, { recursive: true, force: true });
    }
  });
}

// A place imported at the demonstration level is planned without lane inference; with traffic its lanes are numbered anew. What
// is offered has to be what the chosen traffic builds, or the start fails with "no route".
test("the real core: the ways offered are those of the chosen traffic", { skip: skip || needsPlaces("place-oak-park"), timeout: 600_000 }, async () => {
  const oak = PLACES.find(row => row.id === "place-oak-park");
  const runs = await runsWith({ ...record(oak), settings: { half_size_m: oak.halfSizeM, seed: 42, pedestrians: "none" } });
  const drives = createPlaceDrive({ runs, coreCli: () => cli });
  try {
    const found = await drives.ends({ run: "a.jsonl", traffic: "quiet" });
    const open = await opened(drives, { run: "a.jsonl", traffic: "quiet", entry: found.entry, exit: found.exit });
    assert.ok(open.id);
    await assert.rejects(drives.ends({ run: "a.jsonl", traffic: "rush" }), { status: 400 });
  } finally {
    await drives.closeAll();
    await rm(runs, { recursive: true, force: true });
  }
});

test("the real core: a mounted radar hands out measurements, and driving on in peak traffic ends in contact", { skip, timeout: 600_000 }, async t => {
  let contact = null;
  for (const id of ["place-chicago-pilsen", "place-london-bloomsbury"]) {
    const runs = await runsWith(record(PLACES.find(row => row.id === id)));
    const drives = createPlaceDrive({ runs, coreCli: () => cli });
    try {
      const open = await opened(drives, { run: "a.jsonl", traffic: "peak", radar: true });
      assert.ok(Array.isArray(open.obs.range_measurements), "the radar is mounted");
      let last = null, echoes = 0;
      for (let i = 0; i < 3000 && !last?.end; i++) {
        last = await drives.step(open.id, { control: { mode: "target", speed_mps: i % 600 < 300 ? 20 : 3 } });
        echoes += last.obs?.range_measurements?.flatMap(row => row.detections ?? []).length ?? 0;
      }
      t.diagnostic(`${id}: ${echoes} radar echoes, end ${last.end?.reason}`);
      assert.ok(echoes > 0);
      if (last.end?.reason !== "ego_collision") continue;
      contact = id;
      const saved = await drives.save(open.id);
      const replay = new ReplaySource();
      for (const line of (await readFile(join(runs, saved.name), "utf8")).split("\n")) replay.ingest(line);
      assert.ok(replay.frames.length > 1);
    } finally {
      await drives.closeAll();
      await rm(runs, { recursive: true, force: true });
    }
  }
  t.diagnostic(contact ? `contact at ${contact}` : "no contact in these tries");
});

test("closing leaves no core behind: after the start, during the warm-up, and when the drive is replaced", { skip, timeout: 600_000 }, async () => {
  const runs = await runsWith(record(pilsen));
  const hosts = [], cores = [];
  const { startHost } = await import("./place-drive.mjs");
  const drives = createPlaceDrive({ runs, coreCli: () => cli, spawn: data => { const host = startHost(data); hosts.push(host); return host; } });
  try {
    const open = await opened(drives, { run: "a.jsonl" });
    cores.push(open.pid);
    assert.ok(alive(open.pid));
    drives.close(open.id);
    assert.ok(await gone(open.pid), "core of a closed drive");
    assert.ok(await gone(hosts[0].pid), "its host");
    const { jobId } = await drives.start({ run: "a.jsonl" });
    await new Promise(resolve => setTimeout(resolve, 1500));
    drives.close(jobId);
    await hosts[1].exited;
    assert.ok(await gone(hosts[1].pid));
    if (existsSync("/proc")) {
      const { execFileSync } = await import("node:child_process");
      const left = () => { try { return execFileSync("pgrep", ["-g", String(hosts[1].pid)]).toString().trim(); } catch { return ""; } };
      for (let i = 0; i < 50 && left(); i++) await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(left(), "", "nothing left of the group of a drive closed while warming up");
    }
  } finally {
    await drives.closeAll();
    await rm(runs, { recursive: true, force: true });
  }
});

// Hsinchu is where the driven car can change lane and still reach its exit (at place-a05 no exit is reachable from both lanes of any
// zone). It is not one of the listed places, so it is driven as an area of its snapshot; the ways in and out were computed once.
const HSINCHU = { input: { parsed: { origin: { lat: 24.801577, lon: 120.9716085 } } }, snapshot: { path: "studio/fixtures/hsinchu-station-800x600.json" },
  settings: { half_size_m: 200, seed: 3, demand: { level: "quiet" }, pedestrians: "none" } };
const HSINCHU_EXIT = "osm:323956953:5:0:backward:0";
const HSINCHU_ENTRIES = ["osm:1183327240:2:0:backward:0", "osm:1183327241:3:0:backward:0", "osm:1183327244:0:0:forward:0", "osm:1183327244:1:0:backward:0"];

test("the real core: the driven car changes lane at Hsinchu under a person's speed, and a stale zone ends nothing", { skip, timeout: 900_000 }, async t => {
  const runs = await runsWith(HSINCHU);
  const drives = createPlaceDrive({ runs, coreCli: () => cli });
  try {
    let done = null;
    const tried = [];
    for (const entry of HSINCHU_ENTRIES) {
      if (done) break;
      const open = await opened(drives, { run: "a.jsonl", entry, exit: HSINCHU_EXIT }).catch(error => { tried.push(error.message); return null; });
      if (!open) continue;
      let started = null;
      const stale = await drives.step(open.id, { control: { mode: "auto", lane_change: "no-such-zone" } });
      assert.equal(stale.end, null, "a zone that is gone does not end the drive");
      assert.equal(stale.applied.lane_change_request.reason, "unavailable_zone");
      let obs = stale.obs;
      for (let i = 0; i < 900 && !done; i++) {
        const choice = laneChoices(obs), side = choice.left.zone ? choice.left : choice.right;
        const reply = await drives.step(open.id, { control: { mode: "target", speed_mps: 7, ...(side.zone && !started && { lane_change: side.zone }) } });
        if (reply.end || !reply.obs) break;
        const asked = reply.applied?.lane_change_request;
        if (asked) tried.push(`${asked.status} ${asked.reason ?? ""}`);
        if (asked?.status === "started") started ??= side;
        obs = reply.obs;
        if (started && obs.ego.lane_id === started.lane) done = { entry, ...started };
      }
      drives.close(open.id);
    }
    assert.ok(done, `no lane change was completed: ${[...new Set(tried)].join("; ")}`);
    t.diagnostic(`from ${done.entry} changed to ${done.lane}; answers: ${[...new Set(tried)].join("; ")}`);
  } finally {
    await drives.closeAll();
    await rm(runs, { recursive: true, force: true });
  }
});

test("while a drive is being made ready, its job says which step is running and how many there are", async () => {
  const runs = await runsWith(record(pilsen));
  let report, finish;
  const spawn = () => ({ exited: new Promise(() => {}), close: async () => {},
    ask: (type, body, onProgress) => new Promise(resolve => { report = onProgress; finish = resolve; }) });
  const drives = createPlaceDrive({ runs, coreCli: () => "/core", spawn });
  try {
    const { jobId } = await drives.start({ run: "a.jsonl" });
    report([1, 2, "建立道路和車流"]);
    assert.deepEqual(drives.job(jobId).step, { n: 1, of: 2, text: "建立道路和車流" });
    report([2, 2, "讓其他車流跑到穩定"]);
    assert.equal(drives.job(jobId).step.n, 2);
    finish({});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(drives.job(jobId).status, "done");
  } finally {
    await rm(runs, { recursive: true, force: true });
  }
});
