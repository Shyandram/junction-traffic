import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { CorridorWorld } from "./corridor-world.mjs";

function lane(id, from, to, successors = []) {
  return { id, centerline_m: [from, to], successors, allowed_types: ["car", "motorcycle"] };
}

function scenario() {
  return {
    manifest: {
      schema_version: "0.1", scenario_id: "parking-test", site_id: "test",
      coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 650,
      closed_loop: { model: "lane-following-v1" },
    },
    map: {
      topology_version: "connected-3d-v1",
      lanes: [
        lane("in", [0, 0, 0], [30, 0, 0]),
        lane("out", [30, 4, 0], [45, 4, 0], ["street"]),
        lane("street", [45, 4, 0], [120, 4, 0]),
      ],
      movements: [], stop_lines: [], signal_groups: [],
    },
    arrivals: ["a", "b"].map(id => ({
      id, type: "car", tick: 1, start_lane_id: "in", end_lane_id: "in", desired_mps: 6,
      parking: { facility_id: "lot", dwell_ticks: 20, release_tick: 200, exit_end_lane_id: "street" },
    })),
    parking: {
      facilities: [{ id: "lot", entry_lane_id: "in", exit_lane_id: "out", capacity: 1,
        entry_gates: 1, entry_service_ticks: 15, exit_gates: 1, exit_service_ticks: 10 }],
      initial_parked: [{ id: "initial", type: "car", facility_id: "lot", release_tick: 90,
        exit_end_lane_id: "street", desired_mps: 6 }],
    },
    closures: [{ lane_id: "out", tick: 0, until_tick: 180 }],
  };
}

test("preserves ids and capacity while a parking gate and the receiving road form separate queues", () => {
  const world = new CorridorWorld();
  const initial = world.reset(scenario());
  assert.equal(initial.parking.lot.parked, 1);
  const events = [];
  let requested = 1;
  let completed = 0;
  let waitedForStall = false;
  let result;
  do {
    result = world.step();
    events.push(...result.events);
    for (const event of result.events) {
      if (event.type === "arrival_requested") requested++;
      if (event.type === "despawn") completed++;
    }
    const { parking: { lot }, agents, pending } = result.observation;
    assert.equal(lot.capacity, lot.free_spaces + lot.entering + lot.parked);
    assert.equal(requested, completed + agents.length + pending.car + pending.motorcycle +
      lot.entering + lot.parked + lot.exiting);
    if (result.observation.tick === 140) assert.equal(lot.exit_waiting_for_road, 1);
    waitedForStall ||= agents.some(agent => agent.wait_reason === "parking_full");
  } while (!result.done);
  assert(waitedForStall);
  const select = (id, type) => events.find(event => event.agent_id === id && event.type === type);
  assert.equal(select("initial", "parking_exit_start").tick, 90);
  assert.equal(select("initial", "parking_exit").tick, 180);
  assert(select("a", "parking_entry_start").tick < 180, "exit processing releases a stall before road admission");
  assert.equal(select("a", "parking_parked").tick - select("a", "parking_entry_start").tick, 15);
  assert(select("a", "parking_exit_start").tick >= 200);
  assert(!select("b", "parking_entry_start") || select("b", "parking_entry_start").tick >= select("a", "parking_exit_start").tick);
  assert.deepEqual(events.filter(event => event.type === "spawn").map(event => event.agent_id), ["a", "b"]);
  assert.deepEqual(events.filter(event => event.type === "parking_exit").map(event => event.agent_id), ["initial", "a", "b"]);
  assert.equal(completed, 3);
});

test("rejects duplicate initial IDs, excess inventory and missing parking intent", () => {
  const world = new CorridorWorld();
  const a = scenario();
  a.parking.initial_parked[0].id = "a";
  assert.throws(() => world.reset(a), /Duplicate.*a/);
  const b = scenario();
  b.parking.initial_parked.push({ ...b.parking.initial_parked[0], id: "initial-2" });
  assert.throws(() => world.reset(b), /Parking capacity.*lot/);
  const c = scenario();
  delete c.arrivals[0].parking;
  assert.throws(() => world.reset(c), /Parking entrance.*in/);
});

test("rejects a terminal parking queue that cannot clear its protected connector", () => {
  const fixture = scenario();
  fixture.map.lanes[0] = lane("in", [26, 0, 0], [30, 0, 0]);
  fixture.map.lanes.push(lane("public", [0, 0, 0], [20, 0, 0], ["in"]));
  fixture.map.movements.push({ id: "enter-lot", incoming_lane_id: "public", outgoing_lane_id: "in",
    path_m: [[20, 0, 0], [26, 0, 0]] });
  fixture.map.signal_groups.push({ id: "entry-signal", stop_line_ids: ["public-stop"], movement_ids: ["enter-lot"] });
  fixture.map.stop_lines.push({ id: "public-stop", lane_id: "public", line_m: [[20, -1, 0], [20, 1, 0]] });
  for (const arrival of fixture.arrivals) arrival.start_lane_id = "public";
  assert.throws(() => new CorridorWorld().reset(fixture), /Parking receiving space.*a/);
});

test("two independently managed sites release into the same public lane without losing trips", () => {
  const fixture = scenario();
  fixture.arrivals = [];
  fixture.map.lanes.push(
    lane("in-two", [0, 8, 0], [30, 8, 0]),
    lane("out-two", [30, 8, 0], [45, 4, 0], ["street"]),
  );
  fixture.parking.facilities.push({ ...fixture.parking.facilities[0], id: "lot-two",
    entry_lane_id: "in-two", exit_lane_id: "out-two" });
  fixture.parking.initial_parked.push({ ...fixture.parking.initial_parked[0], id: "initial-two", facility_id: "lot-two" });
  const world = new CorridorWorld();
  world.reset(fixture);
  const events = [];
  let result;
  do {
    result = world.step();
    events.push(...result.events);
    const street = result.observation.agents.filter(agent => agent.lane_id === "street");
    if (street.length === 2) assert(Math.abs(street[0].s_m - street[1].s_m) >= 4.5 - 1e-8);
  } while (!result.done);
  assert.deepEqual(events.filter(event => event.type === "parking_exit").map(event => [event.facility_id, event.tick]),
    [["lot-two", 100], ["lot", 180]]);
  assert.equal(events.filter(event => event.type === "despawn").length, 2);
});

test("loads parking from a scene package and renders inventory from shared JSONL", async t => {
  const fixture = scenario();
  fixture.manifest.map = "map.json";
  fixture.manifest.duration_ticks = 200;
  fixture.manifest.closed_loop.demand = "arrivals.json";
  fixture.manifest.closed_loop.parking = "parking.json";
  const directory = await mkdtemp(join(tmpdir(), "junction-parking-"));
  const files = {
    "manifest.json": fixture.manifest, "map.json": fixture.map,
    "arrivals.json": fixture.arrivals, "parking.json": fixture.parking,
  };
  t.after(async () => {
    for (const name of Object.keys(files)) await unlink(join(directory, name));
    await rmdir(directory);
  });
  for (const [name, value] of Object.entries(files)) {
    await writeFile(join(directory, name), JSON.stringify(value));
  }
  const output = spawnSync(process.execPath, ["research/corridor-cli.mjs", join(directory, "manifest.json")], {
    encoding: "utf8",
  });
  assert.equal(output.status, 0, output.stderr);
  const [header] = output.stdout.split("\n");
  assert.equal(JSON.parse(header).parking_facilities[0].id, "lot");
  const viewer = spawnSync(process.execPath, ["research/view-replay.mjs", "--tick", "0"], {
    encoding: "utf8", input: output.stdout,
  });
  assert.equal(viewer.status, 0, viewer.stderr);
  assert.match(viewer.stdout, /Parking lot: 0 free, 1 parked/);
});

// G27 1b Task 5 (D58, Ruling 1b-W). `peak_public_queue` counts approach cars at rest with the wait "queue". Under leader-braking-v1 the two-gate queue
// (advanced every 6 s) creeps continuously instead of stopping and going: it grows to 50 cars on the approach lane and no approach car is below 0.5 m/s at
// any sampled tick, so the count is 0 for two and three gates (diag K; pre-g27: 9 for two gates). The "(g27-1b)" twin keeps the assertion (two gates
// above three) on `peak_waiting_inbound`, the inbound approach cars slower than 2 m/s, at rest or creeping; peak_public_queue is unchanged. The original
// is pinned to pre-g27 through the test-only switch in the CLI's environment ("off" is the unset switch).
function parkingSurge(flag, queueMetric) {
  const env = { ...process.env };
  if (flag === "pre-g27") env.JUNCTION_BEHAVIOUR_LEGACY = flag; else delete env.JUNCTION_BEHAVIOUR_LEGACY;
  const run = () => spawnSync(process.execPath, ["research/corridor-cli.mjs", "--compare-parking"], { encoding: "utf8", env });
  const output = run();
  assert.equal(output.status, 0, output.stderr);
  const report = JSON.parse(output.stdout);
  assert.equal(report.venue_arrivals, 150);
  const [two, three] = report.runs;
  assert.equal(two.entry_gates, 2);
  assert.equal(three.entry_gates, 3);
  assert(two[queueMetric] > three[queueMetric]);
  assert(two.peak_parked > 100);
  assert(two.last_departure_s > report.release_s);
  for (const result of report.runs) {
    assert.equal(result.parked, 150);
    assert.equal(result.departed, 150);
    assert.equal(result.completed, result.requested);
    assert.equal(result.unfinished, 0);
    assert(result.last_public_merge_s > result.last_departure_s);
    assert(Number.isFinite(result.background_travel_p95_s));
  }
  const repeated = run();
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.deepEqual(JSON.parse(repeated.stdout), report);
}
test("the parking-surge comparison repeats mixed road demand and measures the gate bottleneck", () => parkingSurge("pre-g27", "peak_public_queue"));
test("the parking-surge comparison repeats mixed road demand and measures the gate bottleneck (g27-1b)", () => parkingSurge("off", "peak_waiting_inbound"));
