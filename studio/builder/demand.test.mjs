import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createLaneNetwork } from "../../research/road-map.mjs";
import { arrivalTimes, generateArrivals, hash32, stream } from "./demand.mjs";
import { buildNetwork } from "./network.mjs";
import { validateScenario } from "./scenario.mjs";

function setup(change) {
  const raw = JSON.parse(readFileSync(new URL("./fixtures/crossing.scenario.json", import.meta.url), "utf8"));
  change?.(raw);
  const checked = validateScenario(raw);
  assert.ok(checked.ok, JSON.stringify(checked.issues));
  const network = buildNetwork(checked.scenario);
  const map = { topology_version: "connected-3d-v1", lanes: network.lanes, movements: network.movements, stop_lines: [], signal_groups: [] };
  const lanes = createLaneNetwork(map);
  return { scenario: checked.scenario, network, route: (a, b, type) => lanes.findRoute(a, b, type) };
}
const sha = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

test("same seed gives identical arrivals, a different seed does not", () => {
  const first = setup(s => { s.demand.arrival = "poisson"; });
  const a = generateArrivals({ ...first, durationTicks: 3600 });
  const b = generateArrivals({ ...setup(s => { s.demand.arrival = "poisson"; }), durationTicks: 3600 });
  assert.equal(sha(a.arrivals), sha(b.arrivals));
  assert.ok(a.arrivals.length > 20);
  const other = generateArrivals({ ...setup(s => { s.demand.arrival = "poisson"; s.demand.seed = 8; }), durationTicks: 3600 });
  assert.notEqual(sha(a.arrivals), sha(other.arrivals));
});

test("editing one entry leaves the other entry's arrivals unchanged", () => {
  const base = generateArrivals({ ...setup(s => { s.demand.arrival = "poisson"; }), durationTicks: 3600 }).arrivals.filter(r => r.id.startsWith("from-s"));
  const edited = generateArrivals({ ...setup(s => { s.demand.arrival = "poisson"; s.demand.entries[0].vehicles_per_hour = 900; }), durationTicks: 3600 }).arrivals.filter(r => r.id.startsWith("from-s"));
  assert.equal(sha(base), sha(edited));
});

test("fixed spacing: flow equals the setting (hand-computed 360 veh/h for 120 s = 12 vehicles, 10 s apart)", () => {
  const { arrivals } = generateArrivals({ ...setup(), durationTicks: 1200 });
  const west = arrivals.filter(r => r.id.startsWith("from-w"));
  assert.equal(west.length, 11, "arrivals at 10, 20, ... 110 s; the one at 120 s is outside the run");
  assert.deepEqual(west.slice(0, 3).map(r => r.tick), [100, 200, 300]);
  const south = arrivals.filter(r => r.id.startsWith("from-s"));
  assert.equal(south.length, 7, "240 veh/h = one per 15 s, at 15 ... 105 s");
});

test("poisson mean flow is within statistical tolerance of the setting (fixed seed, long run)", () => {
  const entry = { vehicles_per_hour: 600 };
  const times = arrivalTimes(entry, { arrival: "poisson", min_headway_s: 2 }, 36000, stream(hash32("7:long")));
  // 10 h at 600 veh/h expects 6000; the count has standard deviation about 0.5 * sqrt(6000) for a shifted exponential, so +-3 % is far outside noise
  assert.ok(Math.abs(times.length - 6000) / 6000 < 0.03, `got ${times.length}`);
  assert.ok(times.every((t, i) => i === 0 || t - times[i - 1] >= 2 - 1e-9), "minimum headway respected");
  assert.ok(times.every(t => t > 0 && t < 36000));
});

test("time profile scales the rate, and zero stops arrivals", () => {
  const entry = { vehicles_per_hour: 360, profile: [{ from_s: 0, until_s: 50, factor: 0 }, { from_s: 50, until_s: 100, factor: 2 }] };
  const times = arrivalTimes(entry, { arrival: "fixed", min_headway_s: 2 }, 150, stream(1));
  assert.ok(times.every(t => t >= 50), "nothing during the zero-factor segment");
  assert.equal(times.filter(t => t < 100).length, 9, "5 s spacing from 55 s: 55 ... 95");
  // the gap is drawn from the rate at the previous arrival, so 95 s -> 100 s (factor 2) then 10 s gaps: 100, 110, 120, 130, 140
  assert.equal(times.filter(t => t >= 100).length, 5);
});

test("vehicle mix and destinations are respected and every route is real", () => {
  const { arrivals } = generateArrivals({ ...setup(s => { s.demand.entries[1].vehicles_per_hour = 1200; s.demand.entries[1].destinations = { n: 3, e: 1 }; s.demand.arrival = "poisson"; }), durationTicks: 36000 });
  const south = arrivals.filter(r => r.id.startsWith("from-s"));
  const share = key => south.filter(r => key(r)).length / south.length;
  assert.ok(Math.abs(share(r => r.type === "motorcycle") - 0.2) < 0.04);
  assert.ok(Math.abs(share(r => r.end_lane_id.startsWith("rn:")) - 0.75) < 0.04);
  assert.ok(Math.abs(share(r => r.end_lane_id.startsWith("re:")) - 0.25) < 0.04);
  assert.ok(south.every(r => r.route_lane_ids[0] === r.start_lane_id && r.route_lane_ids.at(-1) === r.end_lane_id && r.start_lane_id.startsWith("rs:b")));
});

test("an unreachable destination is reported, not silently dropped", () => {
  const result = generateArrivals({ ...setup(s => { s.roads[3].lanes = { forward: 0, backward: 1 }; s.demand.entries[1].destinations = { w: 1 }; }), durationTicks: 1200 });
  assert.equal(result.arrivals.filter(r => r.id.startsWith("from-s")).length, 0);
  assert.ok(result.issues.some(row => row.code === "entry_unreachable"));
});
