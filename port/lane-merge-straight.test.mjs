// Which of two lanes of one approach has the way where they meet: the one that goes straight on (道路交通安全規則 art. 98 para.
// 1 item 4; a lane changed into, item 6), read from the map. It goes straight on over the other when the sideways shift from its
// line to the exit lane's start is smaller and it turns no more into it. Else the position rule: the outer gives way.
import assert from "node:assert/strict";
import test from "node:test";
import { selectSite } from "../research/site-selection.mjs";
import { planSiteScenario } from "../research/site-scenario.mjs";

const LAT = 25, LON = 121, M = 111_195; // Taiwan: driving on the right, lane 0 on the left
function merge(before, after, drivingSide = "right") {
  const elements = [-90, 0, 90].map((y, i) => ({ type: "node", id: i + 1, lat: LAT + y / M, lon: LON }));
  [before, after].forEach((tags, i) => elements.push({ type: "way", id: 10 + i, nodes: [i + 1, i + 2],
    tags: { highway: "primary", name: "made road", oneway: "yes", ...tags } }));
  const bytes = new TextEncoder().encode(JSON.stringify({ version: 0.6, elements }));
  const { map, diagnostics } = planSiteScenario(bytes, selectSite(`${LAT},${LON}`, 120).area, { trafficProfile: "mixed", demand: "quiet", drivingSide });
  const moves = new Map(map.movements.map(move => [move.id, move]));
  const lane = id => moves.get(id).incoming_lane_id.split(":").at(-1);
  return { gives: (map.yield_rules ?? []).map(rule => `${lane(rule.movement_id)}>${rule.priority_movement_ids.map(lane).join("+")}`),
    unclear: diagnostics.filter(row => row.code === "lane_merge_straight_on_unclear") };
}

test("the exit on the outside lane's line: the inside lane gives way", () => {
  // two lanes into the one of two beyond that takes cars, the right one
  const { gives, unclear } = merge({ lanes: "2" }, { lanes: "2", "bus:lanes": "designated|yes", "vehicle:lanes": "no|yes" });
  assert.deepEqual(gives, ["0>1"]);
  assert.deepEqual(unclear, []);
});

test("the exit on the inside lane's line: the outside lane gives way, as before", () => {
  const { gives, unclear } = merge({ lanes: "2" }, { lanes: "2", "bus:lanes": "yes|designated", "vehicle:lanes": "yes|no" });
  assert.deepEqual(gives, ["1>0"]);
  assert.deepEqual(unclear, []);
});

test("two lanes closing in evenly: neither goes straight on, the outer gives way, and it is said", () => {
  const { gives, unclear } = merge({ lanes: "2" }, { lanes: "1" });
  assert.deepEqual(gives, ["1>0"]);
  assert.equal(unclear.length, 1);
});

test("where a bus lane ends, the car moving into it gives way to the bus going straight on", () => {
  // driving on the left, three lanes with a bus lane at the kerb, then three for all: the middle lane's cars spread into the left one
  const { gives } = merge({ lanes: "3", "bus:lanes": "designated|yes|yes", "vehicle:lanes": "no|yes|yes" }, { lanes: "3" }, "left");
  assert.ok(gives.includes("1>0"), gives.join(" "));
  assert.ok(!gives.includes("0>1"), gives.join(" "));
});

// Two lanes of one approach, both allowed into a side road on the right: the inside one crosses the outside one on the way, and it is
// the turner who gives way (道路交通安全規則 art. 102: 轉彎車應讓直行車), not whoever is further out (Hsinchu, node 1953248334).
function fork(angle) {
  const at = (id, x, y) => ({ type: "node", id, lat: LAT + y / M, lon: LON + x / M / Math.cos(LAT * Math.PI / 180) });
  const road = (id, nodes, tags) => ({ type: "way", id, nodes, tags: { oneway: "yes", ...tags } });
  const main = { highway: "tertiary", name: "made road", lanes: "2" };
  const elements = [at(1, 0, -90), at(2, 0, 0), at(3, 0, 90), at(4, 90 * Math.sin(angle), 90 * Math.cos(angle)),
    road(10, [1, 2], main), road(11, [2, 3], main), road(12, [2, 4], { highway: "service", name: "made lane" })];
  const bytes = new TextEncoder().encode(JSON.stringify({ version: 0.6, elements }));
  const { map } = planSiteScenario(bytes, selectSite(`${LAT},${LON}`, 120).area, { trafficProfile: "mixed", demand: "quiet", drivingSide: "right" });
  const moves = new Map(map.movements.map(move => [move.id, move]));
  const on = id => moves.get(id).outgoing_lane_id.startsWith("osm:11:") ? "on" : "off";
  const name = id => `${moves.get(id).incoming_lane_id.split(":").at(-1)}${on(id)}`;
  return (map.yield_rules ?? []).flatMap(rule => rule.priority_movement_ids.map(other => `${name(rule.movement_id)} gives way to ${name(other)}`));
}

test("nobody going straight on gives way to one turning off from the lane inside him", () => {
  const rules = fork(27 * Math.PI / 180); // the turn at Hsinchu, under every turning threshold of the importer
  assert.deepEqual(rules.filter(row => /on gives way to .off/.test(row)), [], rules.join("; "));
  assert.ok(rules.includes("0off gives way to 1on"), rules.join("; "));
});
