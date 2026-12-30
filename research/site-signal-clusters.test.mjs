import assert from "node:assert/strict";
import { excludes } from "./site-priority-controls.mjs";
import { readFileSync } from "node:fs";
import test from "node:test";

import { importSiteOsm } from "./site-osm.mjs";
import { directedSignal } from "./site-signal-clusters.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { PLACES } from "../studio/js/places.js";
import { placeArea } from "./site-selection.mjs";

const ORIGIN = { lat: 25, lon: 121.3, elevation_m: 0 };
const M_LAT = 110770, M_LON = 111320 * Math.cos(25 * Math.PI / 180);
const node = (id, x, y, tags) => ({ type: "node", id, lat: ORIGIN.lat + y / M_LAT, lon: ORIGIN.lon + x / M_LON, ...(tags && { tags }) });
const way = (id, nodes, tags) => ({ type: "way", id, nodes, tags });
const signal = direction => ({ highway: "traffic_signals", "traffic_signals:direction": direction });
// Northbound road at x = 8, southbound at x = -8, a two-way street between and beyond them; stop lines mapped 18 m out.
const divided = (relations = [], extra = []) => ({ version: 0.6, elements: [
  node(1, 8, -120), node(2, 8, -18, signal("forward")), node(3, 8, 0), node(4, 8, 120),
  node(5, -8, 120), node(6, -8, 18, signal("forward")), node(7, -8, 0), node(8, -8, -120),
  node(9, -120, 0), node(10, -26, 0, signal("forward")), node(11, 26, 0, signal("backward")), node(12, 120, 0), ...extra,
  way(100, [1, 2, 3, 4], { highway: "primary", oneway: "yes", lanes: "2" }), way(101, [5, 6, 7, 8], { highway: "primary", oneway: "yes", lanes: "2" }),
  way(102, [9, 10, 7], { highway: "residential", lanes: "2" }), way(103, [7, 3], { highway: "residential", lanes: "2" }),
  way(104, [3, 11, 12], { highway: "residential", lanes: "2" }), ...relations] });
const load = (source, options) => importSiteOsm(source, { origin: ORIGIN, half_size_m: 110 }, options);
const lineCentre = line => [(line[0][0] + line[1][0]) / 2, (line[0][1] + line[1][1]) / 2];
const distinct = values => [...new Set(values)];

test("the signal nodes and carriageway crossings of a divided road become one junction with one stop line per approach", () => {
  const { map, diagnostics } = load(divided());
  assert.equal(diagnostics.filter(row => row.code === "traffic_signals_without_timing").length, 1);
  assert.deepEqual(distinct(map.signal_groups.map(group => group.source_node_id)), [3]);
  assert.equal(map.signal_groups.length, 4);
  // Two lanes on each one-way road, one on each side of the street: every one stops 0.5 m before the mapped node.
  const centres = map.stop_lines.map(stop => lineCentre(stop.line_m));
  assert.equal(centres.length, 6);
  for (const [x, y] of centres) assert.ok(Math.abs(Math.abs(y) - 18.5) < 0.05 && Math.abs(x) < 14 || Math.abs(Math.abs(x) - 26.5) < 0.05 && Math.abs(y) < 4, `${x},${y}`);
  assert.ok(!map.lanes.some(lane => lane.centerline_m.every(([x, y]) => Math.abs(x) < 25 && Math.abs(y) < 17.5)), "no lane inside the junction");
});

test("each approach reaches its legal exits in one path, and those that can meet exclude each other", () => {
  const { map } = load(divided()), lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const exits = way => distinct(map.movements.filter(move => lanes.get(move.incoming_lane_id).source_way_id === way).map(move => { const lane = lanes.get(move.outgoing_lane_id); return `${lane.source_way_id}${lane.source_direction[0]}`; })).sort();
  // The other carriageway is the U-turn over the link 103.
  assert.deepEqual(exits(100), ["100f", "101f", "102b", "104f"]);
  assert.deepEqual(exits(101), ["100f", "101f", "102b", "104f"]);
  assert.deepEqual(exits(102), ["100f", "101f", "104f"]);
  assert.deepEqual(exits(104), ["100f", "101f", "102b"]);
  for (const move of map.movements) assert.deepEqual(move.conflict_movement_ids,
    map.movements.filter(other => other !== move && excludes(move, other)).map(other => other.id));
});

test("node turn bans inside the junction still hold", () => {
  const ban = { type: "relation", id: 900, tags: { type: "restriction", restriction: "no_left_turn" }, members: [
    { type: "way", ref: 100, role: "from" }, { type: "node", ref: 3, role: "via" }, { type: "way", ref: 103, role: "to" }] };
  const { map } = load(divided([ban])), lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const out = map.movements.filter(move => lanes.get(move.incoming_lane_id).source_way_id === 100).map(move => lanes.get(move.outgoing_lane_id).source_way_id);
  assert.deepEqual(distinct(out).sort(), [100, 104]);
});

test("a rule over a road piece inside the junction keeps the nodes apart and says so", () => {
  const via = { type: "relation", id: 901, tags: { type: "restriction", restriction: "no_u_turn" }, members: [
    { type: "way", ref: 100, role: "from" }, { type: "way", ref: 103, role: "via" }, { type: "way", ref: 101, role: "to" }] };
  const { map, diagnostics } = load(divided([via]));
  assert.ok(diagnostics.some(row => row.code === "signal_cluster_not_merged"));
  assert.ok(map.lanes.some(lane => lane.source_way_id === 103));
});

test("a road split into two ways at its stop line merges the same way", () => {
  const source = divided();
  source.elements.find(row => row.id === 100).nodes = [1, 2];
  source.elements.push(way(105, [2, 3, 4], { highway: "primary", oneway: "yes", lanes: "2" }));
  const { map } = load(source);
  assert.deepEqual(distinct(map.signal_groups.map(group => group.source_node_id)), [3]);
  assert.equal(map.stop_lines.length, 6);
  assert.ok(map.stop_lines.some(stop => Math.abs(lineCentre(stop.line_m)[1] + 18.5) < 0.05));
});

test("a road that changes way again between its stop line and the crossing merges too", () => {
  const source = divided([], [node(13, 8, -8)]);
  source.elements.find(row => row.id === 100).nodes = [1, 2, 13];
  source.elements.push(way(105, [13, 3, 4], { highway: "primary", oneway: "yes", lanes: "2" }));
  const { map, diagnostics } = load(source);
  assert.deepEqual(diagnostics.find(row => row.merged_node_ids)?.merged_node_ids, [2, 3, 6, 7, 10, 11, 13]);
  assert.equal(map.stop_lines.length, 6);
});

test("a signal mapped for one direction on an open road stops only that direction", () => {
  const source = { version: 0.6, elements: [node(1, -100, 0), node(2, 0, 0, signal("forward")), node(3, 100, 0), way(10, [1, 2, 3], { highway: "residential", lanes: "2" })] };
  const { map } = load(source);
  assert.equal(map.stop_lines.length, 1);
  assert.ok(map.stop_lines[0].lane_id.includes(":forward:"));
  const controlled = new Set(map.signal_groups.flatMap(group => group.movement_ids));
  assert.equal(map.movements.length, 2);
  assert.deepEqual(map.movements.map(move => [move.incoming_lane_id.includes("forward"), controlled.has(move.id)]).sort(), [[false, false], [true, true]]);
  assert.equal(directedSignal(2, [{ road: 1 }], new Map()), null);
});

test("place A05: the mapped junction has four signalled approaches and nothing stops between its carriageways", () => {
  const source = JSON.parse(readFileSync(new URL("fixtures/place-a05/osm.json", import.meta.url)));
  const { map, diagnostics } = importSiteOsm(source, { origin: { lat: 25.006206, lon: 121.312167, elevation_m: 0 }, half_size_m: 150 });
  assert.deepEqual(diagnostics.find(row => row.merged_node_ids)?.merged_node_ids, [31365445, 31367120, 13084074737, 13084074738, 13084074739, 13084074740]);
  const groups = map.signal_groups.filter(group => group.source_node_id === 31365445);
  assert.equal(groups.length, 4);
  assert.equal(groups.flatMap(group => group.stop_line_ids).length, 11);
  for (const stop of map.stop_lines) assert.ok(Math.hypot(...lineCentre(stop.line_m)) > 15);
});

const rel = (id, restriction, from, via, to, key = "restriction", role = typeof via === "number" ? "node" : "way") => ({ type: "relation", id,
  tags: { type: "restriction", [key]: restriction }, members: [{ type: "way", ref: from, role: "from" },
    { type: role, ref: role === "node" ? via : via.way, role: "via" }, { type: "way", ref: to, role: "to" }] });
const at = (source, id) => source.elements.find(row => row.id === id);
// Exits of each approach by way and travel direction, e.g. exits(map)["100f"] = ["101f", "102b"].
const exits = map => {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane])), name = id => `${lanes.get(id).source_way_id}${lanes.get(id).source_direction[0]}`;
  const out = {};
  for (const move of map.movements) (out[name(move.incoming_lane_id)] ??= new Set()).add(name(move.outgoing_lane_id));
  return Object.fromEntries(Object.entries(out).map(([key, value]) => [key, [...value].sort()]));
};
const junctions = map => distinct(map.signal_groups.map(group => group.source_node_id)).sort((a, b) => a - b);
const merged = ({ diagnostics }) => diagnostics.flatMap(row => row.merged_node_ids ?? []);
const turned = (map, lane) => map.movements.filter(move => move.incoming_lane_id === lane.id).map(move => map.lanes.find(row => row.id === move.outgoing_lane_id));
// The same streets mirrored east-west: northbound at x = -8, for left-hand traffic.
const mirrored = source => ({ ...source, elements: source.elements.map(row => row.type === "node" ? { ...row, lon: 2 * ORIGIN.lon - row.lon } : row) });

test("an only_ rule at a centre node into a piece inside the junction leaves the movements beyond it, whatever the node ids", () => {
  const source = divided([rel(900, "only_left_turn", 100, 3, 103)]);
  const ids = id => id === 7 ? 1 : id + 100;
  const relabelled = { ...source, elements: source.elements.map(row => row.type === "node" ? { ...row, id: ids(row.id) }
    : row.type === "way" ? { ...row, nodes: row.nodes.map(ids) }
    : { ...row, members: row.members.map(member => member.type === "node" ? { ...member, ref: ids(member.ref) } : member) }) };
  for (const variant of [source, relabelled]) assert.deepEqual(exits(load(variant).map)["100f"], ["101f", "102b"]);
});

test("a rule from a way onto itself holds inside a merged junction", () => {
  assert.deepEqual(exits(load(divided([rel(900, "only_right_turn", 101, 7, 102)])).map)["101f"], ["102b"]);
  for (const rule of ["no_straight_on", "no_u_turn"]) {
    assert.deepEqual(exits(load(divided([rel(900, rule, 101, 7, 101)])).map)["101f"], ["100f", "102b", "104f"]);
  }
});

// Three lanes meet the junction and can only leave it by a two-lane street 70° to the left (mirrored: right).
const bend = () => ({ version: 0.6, elements: [node(1, 0, -100), node(2, 0, -18, signal("forward")), node(3, 0, 0, { highway: "traffic_signals" }),
  node(4, -94, 34), node(5, 100, 0), way(100, [1, 2, 3], { highway: "primary", oneway: "yes", lanes: "3" }),
  way(101, [3, 4], { highway: "primary", oneway: "yes", lanes: "2" }), way(102, [5, 3], { highway: "residential", oneway: "yes" })] });

test("with a single exit the lanes of a merged junction continue lane by lane, whatever the angle", () => {
  const pairs = map => map.movements.filter(move => move.incoming_lane_id.includes(":100:"))
    .map(move => `${move.incoming_lane_id.at(-1)}${move.outgoing_lane_id.at(-1)}`).sort();
  assert.deepEqual(pairs(load(bend()).map), ["00", "11", "21"]);
  assert.deepEqual(pairs(load(mirrored(bend()), { drivingSide: "left" }).map), ["00", "10", "21"]);
  // Left-hand traffic turning left, to the kerb side: the kerbside lane stays the kerbside lane.
  assert.deepEqual(pairs(load(bend(), { drivingSide: "left" }).map), ["00", "11", "21"]);
  const marked = bend();
  at(marked, 100).tags["turn:lanes"] = "through|through|through";
  assert.deepEqual(pairs(load(marked).map), ["00", "11", "21"]);
});

test("no lane ending at a merged junction of a Studio place is left without a successor", () => {
  let checked = 0;
  for (const place of PLACES) for (const snapshot of place.snapshots) {
    const source = JSON.parse(readFileSync(new URL(`../${snapshot.path}`, import.meta.url)));
    const { map, diagnostics } = importSiteOsm(source, placeArea({ ...place, halfSizeM: place.halfSizeM ?? 150 }),
      { drivingSide: place.drivingSide });
    const roots = new Set(diagnostics.filter(row => row.merged_node_ids).map(row => row.node_id));
    const into = map.lanes.filter(lane => roots.has(lane.source_end_node));
    checked += into.length;
    assert.deepEqual(into.filter(lane => !lane.successors.length).map(lane => lane.id), [], `${place.id} ${snapshot.label}`);
  }
  assert.ok(checked > 20, `${checked}`);
});

// A signalled zebra across a side street that runs from node 20 into a centre node of the junction.
function zebra(centre, sx, controllers) {
  const sy = -40, x = centre === 3 ? 8 : -8, cx = x * 0.75 + sx * 0.25, cy = sy * 0.25, length = Math.hypot(sx - x, sy);
  const nx = -sy / length * 6, ny = (sx - x) / length * 6;
  const source = divided([], [node(20, sx, sy), node(21, cx, cy, { highway: "crossing", crossing: "traffic_signals", "crossing:markings": "zebra" }),
    node(22, cx + nx, cy + ny), node(23, cx - nx, cy - ny), node(24, cx + 2 * nx, cy + 2 * ny), node(25, cx - 2 * nx, cy - 2 * ny),
    way(110, [20, 21, centre], { highway: "residential", lanes: "2" }), way(500, [22, 21, 23], { highway: "footway", footway: "crossing" }),
    way(501, [22, 24], { highway: "footway" }), way(502, [23, 25], { highway: "footway" })]);
  return load(source, { walkSignals: new Map([[500, controllers]]) });
}

test("any node of a merged junction is accepted as the controller of a walk signal", () => {
  for (const [centre, sx, controllers] of [[3, 80, 3], [7, -80, 7], [7, -80, 2], [7, -80, [6, 7]]]) {
    const { map } = zebra(centre, sx, controllers);
    assert.equal(map.signal_groups.find(group => group.crossing_role === "pedestrian").source_node_id, 3);
    assert.equal(map.crosswalks[0].source_signal_controller_node_id, 3);
  }
});

test("a conditional rule at a node inside a junction holds from the lane in to the lane out of the merged junction", () => {
  // The northbound carriageway 100 may not turn west at node 3 between 07:00 and 09:00, into the link 103 inside the junction.
  const source = divided([rel(903, "no_left_turn @ (07:00-09:00)", 100, 3, 103, "restriction:conditional")]);
  const { map, diagnostics } = load(source);
  assert.equal(diagnostics.filter(row => row.code === "signal_cluster_not_merged").length, 0);
  assert.deepEqual(diagnostics.filter(row => row.level === "blocking"), []);
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  assert.equal(map.lanes.filter(lane => lane.source_way_id === 103).length, 0); // no lane ends, and no car stops, inside
  const [rule, ...others] = map.route_restrictions;
  assert.equal(others.length, 0);
  const ways = group => distinct(group.map(id => lanes.get(id).source_way_id)).sort();
  assert.deepEqual(ways(rule.lane_groups[0]), [100]);
  assert.deepEqual(ways(rule.lane_groups[1]), [101, 102]); // westbound, and back south: both were reached over the link
  // The movements are there for the hours the rule does not hold.
  for (const from of rule.lane_groups[0]) assert.ok(map.movements.some(move => move.incoming_lane_id === from));
});

test("the importer keeps the hours of a timed turn ban as mapped, whatever the clock says", () => {
  const source = divided([rel(903, "no_left_turn @ (07:00-09:00)", 100, 3, 103, "restriction:conditional")]);
  const [none, inside, outside] = [undefined, "08", "11"].map(hour => load(source, hour && { clock: { start_time: `2026-06-10T${hour}:00:00+08:00`, time_zone: "Asia/Taipei" } }));
  assert.deepEqual(inside, outside);
  assert.deepEqual(inside, none);
  assert.ok(inside.map.route_restrictions[0].calendar.length && !inside.diagnostics.some(row => row.code.startsWith("conditional_access")));
});

test("no trip is planned through a turn that is banned while it runs", () => {
  // Demand at level normal starts at 11:00: the first ban holds then, the second is over.
  const turns = hours => {
    const source = divided([rel(903, `no_left_turn @ (${hours})`, 100, 3, 103, "restriction:conditional")]);
    const plan = planSiteScenario(Buffer.from(JSON.stringify(source)), { origin: ORIGIN, half_size_m: 110 }, { demand: "normal", trafficProfile: "mixed" });
    const { map, arrivals } = createApproximateSiteScenario(plan, { seed: 1 });
    const [before, after] = load(source).map.route_restrictions[0].lane_groups.map(group => new Set(group));
    assert.ok(map.route_restrictions === undefined || map.route_restrictions.length <= 1);
    return arrivals.filter(row => row.route_lane_ids.some((id, i) => before.has(id) && after.has(row.route_lane_ids[i + 1]))).length;
  };
  assert.equal(turns("05:00-24:00"), 0);
  assert.ok(turns("07:00-09:00") > 0, "the turn is taken when the ban does not hold");
});

test("a bus lane beside a carriageway, with no signal node of its own, is in a signal group where a conditional rule is mapped", () => {
  // As 松江路公車專用道: the way ends at the junction's centre node, beside the carriageway that has the signal.
  const source = divided([rel(903, "no_left_turn @ (07:00-09:00)", 100, 3, 103, "restriction:conditional")],
    [node(30, 4, -120), way(105, [30, 3], { highway: "service", oneway: "yes", lanes: "1", access: "no", bus: "yes" })]);
  const { map } = load(source);
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const grouped = new Set(map.signal_groups.flatMap(group => group.movement_ids));
  const bus = map.movements.filter(move => lanes.get(move.incoming_lane_id).source_way_id === 105);
  assert.ok(bus.length > 0, "the bus lane leads into the junction");
  assert.deepEqual(bus.filter(move => !grouped.has(move.id)).map(move => move.id), []);
});

test("a conditional rule via any node of a junction is compiled on the merged junction; a via-way rule still keeps it apart", () => {
  // The rules name no road piece of the junction: way 101 ends at node 7 and goes on as way 106.
  const extra = [node(20, -80, -40), node(21, -60, -80), node(22, -60, -105),
    way(110, [20, 7], { highway: "residential", lanes: "2" }), way(106, [7, 8], { highway: "primary", oneway: "yes", lanes: "2" })];
  const split = source => { at(source, 101).nodes = [5, 6, 7]; return source; };
  const atNode = split(divided([rel(901, "no_left_turn @ (07:00-09:00)", 110, 7, 106, "restriction:conditional")], extra));
  // A via-way rule whose joint is a junction node, over roads that are not pieces of the junction.
  const viaWay = split(divided([rel(902, "no_right_turn", 112, { way: 110 }, 106)], [...extra, way(112, [21, 20], { highway: "residential", lanes: "2" })]));
  for (const [source, apart] of [[atNode, false], [viaWay, true]]) {
    const { map, diagnostics } = load(source);
    assert.equal(diagnostics.some(row => row.code === "signal_cluster_not_merged"), apart);
    assert.deepEqual(diagnostics.filter(row => row.level === "blocking"), []);
    assert.equal(map.route_restrictions.length, 1);
  }
});

test("a crossing with its own walking phase on a road piece keeps the nodes apart", () => {
  const source = divided([], [node(21, 17, 0, { highway: "crossing", crossing: "traffic_signals", "crossing:markings": "zebra" }),
    node(22, 17, 7), node(23, 17, -7), node(24, 17, 14), node(25, 17, -14), way(500, [22, 21, 23], { highway: "footway", footway: "crossing" }),
    way(501, [22, 24], { highway: "footway" }), way(502, [23, 25], { highway: "footway" })]);
  at(source, 104).nodes = [3, 21, 11, 12];
  const { diagnostics } = load(source, { walkSignals: new Map([[500, 11]]) });
  assert.ok(diagnostics.some(row => row.code === "signal_cluster_not_merged"));
});

test("a U-turn through a merged junction runs from the median lane to the median lane", () => {
  for (const [source, side, median] of [[divided(), "right", 0], [mirrored(divided()), "left", 1]]) {
    const { map } = load(source, { drivingSide: side });
    for (const [from, to] of [[100, 101], [101, 100]]) {
      const lanes = map.lanes.filter(lane => lane.source_way_id === from && lane.successors.length);
      const uturns = lanes.flatMap(lane => turned(map, lane).filter(exit => exit.source_way_id === to)
        .map(exit => [lane.source_lane_index, exit.source_lane_index]));
      assert.deepEqual(uturns, [[median, median]], `${side} ${from}`);
    }
    const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
    const uturn = map.movements.find(move => lanes.get(move.incoming_lane_id).source_way_id === 100 && lanes.get(move.outgoing_lane_id).source_way_id === 101);
    // Close to a half circle over the 16 m between the carriageways, not a hairpin.
    assert.ok(uturn.path_m.length > 2 && uturn.curve_min_radius_m > 4, `${uturn.curve_min_radius_m}`);
  }
});

test("no U-turn that is banned, turns away from the median, or needs a turn over 2.5 rad on the way", () => {
  assert.deepEqual(exits(load(divided([rel(900, "no_left_turn", 103, 7, 101)])).map)["100f"], ["100f", "102b", "104f"]);
  // Right-hand traffic on the mirrored streets: the other carriageway is on the right.
  assert.ok(!exits(load(mirrored(divided())).map)["100f"].includes("101f"));
  const skew = divided();
  Object.assign(at(skew, 7), node(7, -8, -24));
  Object.assign(at(skew, 6), node(6, -8, 14, signal("forward")));
  const { map } = load(skew);
  assert.deepEqual(merged(load(skew)).includes(7), true);
  assert.ok(!exits(map)["100f"].includes("101f"));
});

test("turn:lanes hold at a merged junction, and the median lane may U-turn only where it may turn that way", () => {
  // Way 100 ends at the junction, as turn:lanes is read from a way that ends there.
  const source = divided([], [way(105, [3, 4], { highway: "primary", oneway: "yes", lanes: "2" })]);
  at(source, 100).nodes = [1, 2, 3];
  at(source, 100).tags["turn:lanes"] = "left;through|right";
  const lane = (map, index) => map.lanes.find(row => row.source_way_id === 100 && row.source_lane_index === index && row.successors.length);
  const ways = (map, index) => distinct(turned(map, lane(map, index)).map(row => row.source_way_id)).sort();
  const { map } = load(source);
  assert.deepEqual([ways(map, 0), ways(map, 1)], [[101, 102, 105], [104]]);
  at(source, 100).tags["turn:lanes"] = "through|right";
  assert.deepEqual(ways(load(source).map, 0), [105]);
  // The other carriageway ends at the other centre node: its arrows are read too.
  const other = divided([], [way(106, [7, 8], { highway: "primary", oneway: "yes", lanes: "2" })]);
  at(other, 101).nodes = [5, 6, 7];
  at(other, 101).tags["turn:lanes"] = "left;through|right";
  const south = index => distinct(turned(load(other).map, load(other).map.lanes.find(row => row.source_way_id === 101 &&
    row.source_lane_index === index && row.successors.length)).map(row => row.source_way_id)).sort();
  assert.deepEqual([south(0), south(1)], [[100, 104, 106], [102]]);
});

test("one-way carriageways are one road only by name, ref or, unnamed, class", () => {
  const variant = (a, b) => { const source = divided(); Object.assign(at(source, 100).tags, a); Object.assign(at(source, 101).tags, b); return junctions(load(source).map); };
  assert.deepEqual(variant({ name: "A" }, { name: "A" }), [3]);
  assert.deepEqual(variant({ name: "A", ref: "1" }, { name: "B", ref: "1" }), [3]);
  assert.deepEqual(variant({ name: "A" }, { name: "B" }), [3, 7]);
  assert.deepEqual(variant({ name: "A" }, {}), [3, 7]);
  assert.deepEqual(variant({}, { highway: "residential" }), [3, 7]);
});

test("carriageways too far apart, or running the same way, stay apart", () => {
  const wide = divided();
  for (const [id, x, y] of [[1, 20, -120], [2, 20, -18], [3, 20, 0], [4, 20, 120], [5, -20, 120], [6, -20, 18], [7, -20, 0], [8, -20, -120], [10, -38, 0], [11, 38, 0]]) {
    const { lat, lon } = node(id, x, y);
    Object.assign(at(wide, id), { lat, lon });
  }
  assert.deepEqual(junctions(load(wide).map), [3, 7]);
  const same = divided([], [node(14, -8, -18, signal("forward"))]);
  at(same, 101).nodes = [8, 14, 7, 5];
  assert.deepEqual(junctions(load(same).map), [3, 7]);
});

test("a signal node is not part of the junction when its road to the crossing is long, raised, signalled again or one-way against it", () => {
  const far = divided();
  Object.assign(at(far, 2), node(2, 8, -50, signal("forward")));
  assert.ok(!merged(load(far)).includes(2));
  const split = (first, second, extra = []) => {
    const source = divided([], extra);
    at(source, 100).nodes = first[0];
    Object.assign(at(source, 100).tags, first[1]);
    source.elements.push(way(105, second[0], { highway: "primary", oneway: "yes", lanes: "2", ...second[1] }));
    return source;
  };
  const bridge = split([[1, 2], {}], [[2, 3, 4], { bridge: "yes", layer: "1" }]);
  assert.ok(!merged(load(bridge)).includes(2));
  const against = split([[1, 2, 13], {}], [[4, 3, 13], {}], [node(13, 8, -8)]);
  assert.ok(!merged(load(against)).includes(2));
  const again = divided([], [node(13, 8, -8, signal("forward"))]);
  at(again, 100).nodes = [1, 2, 13, 3, 4];
  assert.ok(merged(load(again)).includes(13) && !merged(load(again)).includes(2));
});

test("an untagged direction counts on a one-way road only, and only where both ways at the node agree", () => {
  const untagged = divided();
  Object.assign(at(untagged, 2), node(2, 8, -18, { highway: "traffic_signals" }));
  assert.ok(merged(load(untagged)).includes(2));
  at(untagged, 100).nodes = [1, 2];
  untagged.elements.push(way(105, [2, 3, 4], { highway: "primary", lanes: "2" }));
  assert.ok(!merged(load(untagged)).includes(2));
});

test("one signal mapped for one direction before an untagged crossing is not a junction of its own nodes", () => {
  const source = { version: 0.6, elements: [node(1, 0, -100), node(2, 0, -30, signal("forward")), node(3, 0, 0), node(4, 0, 100), node(5, -100, 0), node(6, 100, 0),
    way(1, [1, 2, 3, 4], { highway: "primary", oneway: "yes", lanes: "2" }), way(2, [5, 3, 6], { highway: "residential", lanes: "2" })] };
  const result = load(source);
  assert.deepEqual(merged(result), []);
  assert.ok(junctions(result.map).includes(2));
});

test("a signal mapped for one direction on an open road stops 0.5 m before its node", () => {
  const source = { version: 0.6, elements: [node(1, -100, 0), node(2, 0, 0, signal("forward")), node(3, 100, 0), way(10, [1, 2, 3], { highway: "residential", lanes: "2" })] };
  assert.ok(Math.abs(lineCentre(load(source).map.stop_lines[0].line_m)[0] + 0.5) < 0.01);
});

test("an exit of a centre node keeps clear of the roads at that node, not of the whole junction", () => {
  const source = divided();
  at(source, 101).tags.lanes = "6";
  // Way 100 beyond node 3 clears only the two-lane street there, not the six lanes at node 7.
  const north = load(source).map.lanes.find(lane => lane.source_way_id === 100 && lane.centerline_m[0][1] > 0);
  // 5 m, and no more than a few beyond it for the turn onto it (site-stop-clearance.mjs): not the 11 m of the six lanes.
  assert.ok(north.centerline_m[0][1] > 4.95 && north.centerline_m[0][1] < 8, `${north.centerline_m[0][1]}`);
});

test("a carriageway mapped with oneway=-1 merges like one drawn in its direction of travel", () => {
  const source = divided();
  at(source, 101).nodes = [8, 7, 6, 5];
  at(source, 101).tags.oneway = "-1";
  Object.assign(at(source, 6), node(6, -8, 18, signal("backward")));
  const { map } = load(source);
  assert.deepEqual(junctions(map), [3]);
  assert.equal(map.stop_lines.length, 6);
  assert.deepEqual(exits(map)["101b"], exits(load(divided()).map)["101f"].map(name => name === "101f" ? "101b" : name));
});

test("left-hand traffic on a divided road has the mirrored exits", () => {
  assert.deepEqual(exits(load(mirrored(divided()), { drivingSide: "left" }).map), exits(load(divided()).map));
});

// Two junctions 15 m apart with the signal on each node: one junction, nothing stops between them.
const tagged = (more = []) => ({ version: 0.6, elements: [
  node(1, 0, -120), node(2, 0, 0, { highway: "traffic_signals" }), node(3, 0, 15, { highway: "traffic_signals" }), node(4, 0, 120),
  node(5, -120, 0), node(6, 120, 15), ...more, way(100, [1, 2, 3, 4], { highway: "primary", lanes: "2" }),
  way(101, [5, 2], { highway: "residential" }), way(102, [3, 6], { highway: "residential" })] });

test("signals tagged on two crossing nodes a short piece apart are one junction", () => {
  const { map } = load(tagged());
  assert.deepEqual(distinct(map.signal_groups.map(group => group.source_node_id)), [2]);
  assert.equal(map.stop_lines.length, 4);
  assert.ok(!map.lanes.some(lane => lane.centerline_m.every(([x, y]) => Math.abs(x) < 6 && y > -4 && y < 19)), "no lane inside");
});

test("further apart than a link, they stay two junctions", () => {
  const source = tagged();
  Object.assign(source.elements[2], node(3, 0, 45, { highway: "traffic_signals" }));
  Object.assign(source.elements[5], node(6, 120, 45));
  assert.equal(distinct(load(source).map.signal_groups.map(group => group.source_node_id)).length, 2);
});

test("a junction with no room for a car before a signalised neighbour's crossing is part of it", () => {
  const source = tagged([node(13, 0, 9, { highway: "crossing" })]);
  delete source.elements[2].tags;
  source.elements.find(row => row.id === 100).nodes = [1, 2, 13, 3, 4];
  const { map } = load(source);
  assert.deepEqual(distinct(map.signal_groups.map(group => group.source_node_id)), [2]);
  assert.ok(!map.lanes.some(lane => lane.centerline_m.every(([x, y]) => Math.abs(x) < 6 && y > -4 && y < 19)), "no lane inside");
});

test("a signal tag on the road just before a tagged junction is that approach's stop line", () => {
  const source = tagged([node(14, 0, -14, { highway: "traffic_signals" })]);
  source.elements.find(row => row.id === 100).nodes = [1, 14, 2, 3, 4];
  const { map } = load(source);
  const groups = distinct(map.signal_groups.map(group => group.source_node_id));
  assert.equal(groups.length, 1, `one junction, not ${groups}`);
  assert.ok(!map.lanes.some(lane => lane.source_start_node === 14 && lane.source_end_node === 2), "the approach stops at the tag");
});
