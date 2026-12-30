import assert from "node:assert/strict";
import test from "node:test";

import { junctionCard, junctionOfAgent, junctionTitle, laneName, placeJunctions, signalPlan, timingBasis } from "./place-junctions.js";

const lane = (id, segment, points, name) => ({ id, source_segment_id: segment, source_direction: "forward", centerline_m: points, ...(name && { source_name: name }) });
const move = (from, to, node) => ({ id: `${from}>${to}`, incoming_lane_id: from, outgoing_lane_id: to, source_node_id: node,
  path_m: [[0, 0, 0], [1, 1, 0]] });
// A crossroad at (0,0) with four arms, a stop line per approach; the west road is split once upstream (a node that is no junction).
function crossroad({ signals = true } = {}) {
  const lanes = [
    lane("n-in", "n", [[0, 60, 0], [0, 8, 0]], "北路"), lane("n-out", "n", [[2, 8, 0], [2, 60, 0]]),
    lane("s-in", "s", [[0, -60, 0], [0, -8, 0]]), lane("s-out", "s", [[2, -8, 0], [2, -60, 0]]),
    lane("e-in", "e", [[60, 0, 0], [8, 0, 0]]), lane("e-out", "e", [[8, 2, 0], [60, 2, 0]]),
    lane("w-in", "w", [[-60, 0, 0], [-8, 0, 0]]), lane("w-out", "w", [[-8, -2, 0], [-60, -2, 0]]),
    lane("w-far", "w0", [[-120, 0, 0], [-60, 0, 0]]),
  ];
  const movements = [move("n-in", "s-out", 1), move("s-in", "n-out", 1), move("e-in", "w-out", 1), move("w-in", "e-out", 1),
    move("w-far", "w-in", 2)];
  const stop_lines = ["n", "s", "e", "w"].map(id => ({ id: `stop-${id}`, lane_id: `${id}-in`, line_m: [[-1, 0, 0], [1, 0, 0]] }));
  const signal_groups = signals ? ["n", "s", "e", "w"].map(id => ({ id: `g-${id}`, source_node_id: 1,
    movement_ids: movements.filter(row => row.incoming_lane_id === `${id}-in`).map(row => row.id), stop_line_ids: [`stop-${id}`] })) : [];
  return { lanes, movements, stop_lines, signal_groups,
    ...(!signals && { stop_controls: [{ movement_id: "e-in>w-out" }], yield_rules: [{ movement_id: "w-in>e-out" }] }) };
}

const cycles = { format: "red-green-cycle-v2", groups: ["n", "s", "e", "w"].map((id, i) => ({ signal_group_id: `g-${id}`, cycle_ticks: 900,
  green_from_tick: i < 2 ? 0 : 450, green_until_tick: i < 2 ? 400 : 850, yellow_ticks: 30, source: "synthetic-sequential-phase-v1" })) };

test("place junctions: one junction with four named approaches; a way split is no junction", () => {
  const junctions = placeJunctions(crossroad());
  assert.equal(junctions.length, 1);
  const [junction] = junctions;
  assert.equal(junction.id, "J1");
  assert.equal(junction.signalized, true);
  assert.deepEqual(junction.approaches.map(row => row.side).sort(), ["北", "南", "東", "西"].sort());
  assert.equal(junction.approaches.find(row => row.side === "北").name, "北路");
  assert.deepEqual(junction.approaches.find(row => row.side === "北").groupIds, ["g-n"]);
  assert.ok(Math.hypot(...junction.center.slice(0, 2)) < 6, `centre ${junction.center}`);
});

test("place junctions: without signals the approach says what the package gives it", () => {
  const [junction] = placeJunctions(crossroad({ signals: false }));
  assert.equal(junction.signalized, false);
  const control = side => junction.approaches.find(row => row.side === side).control;
  assert.equal(control("東"), "停車再開");
  assert.equal(control("西"), "讓路");
  assert.equal(control("北"), "無標誌");
});

test("signal plan: cyclic plan and interval rows give seconds per state", () => {
  const plan = signalPlan(cycles, 0.1);
  assert.deepEqual(plan["g-n"], { cycle_s: 90, green_s: 40, yellow_s: 3, red_s: 47, source: "synthetic-sequential-phase-v1" });
  const rows = [];
  for (let start = 0; start < 1800; start += 600) rows.push({ signal_group_id: "a", tick: start, until_tick: start + 200, state: "green", source: "x" },
    { signal_group_id: "a", tick: start + 200, until_tick: start + 600, state: "red", source: "x" });
  assert.deepEqual(signalPlan(rows, 0.1).a, { cycle_s: 60, green_s: 20, yellow_s: 0, red_s: 40, source: "x" });
  assert.deepEqual(signalPlan(rows.slice(0, 2), 0.1), {}, "one period is not enough to know a cycle");
});

test("timing basis: only a published source is not an assumption", () => {
  assert.equal(timingBasis(["published-taipei-SN5JX10-plan-9"]).assumed, false);
  assert.match(timingBasis(["published-tokyo-222-splits"]).note, /黃燈與全紅秒數是推定的/);
  assert.doesNotMatch(timingBasis(["published-taipei-SN5JX10-plan-9"]).note, /推定/);
  assert.equal(timingBasis(["synthetic-sequential-phase-v1"]).assumed, true);
  assert.equal(timingBasis(["webster-stages-v1"]).assumed, true);
  assert.equal(timingBasis(["published-x+synthetic-sequential-phase-v1"]).assumed, true);
  assert.equal(timingBasis(["something-new"]).assumed, true);
});

test("junction card: state and timing per approach, assumptions said, unknown timing said", () => {
  const [junction] = placeJunctions(crossroad());
  const states = { "g-n": { state: "green" }, "g-s": { state: "green" }, "g-e": { state: "red" }, "g-w": { state: "red" } };
  const card = junctionCard(junction, { plan: signalPlan(cycles, 0.1), signals: states, focus: "g-e" });
  const row = prefix => card.rows.find(([name]) => name.startsWith(prefix));
  assert.equal(row("控制")[1], "號誌・週期 90 秒（推定）");
  assert.equal(row("北側進口")[0], "北側進口 北路");
  assert.equal(row("北側進口")[1], "綠燈・綠 40／黃 3／紅 47 秒");
  assert.match(row("▶ 東側進口")[1], /^紅燈/u);
  assert.match(card.notes.join(""), /推定/u);
  assert.doesNotMatch(card.notes.join(""), /行人號誌/u);
  const heads = blocks => [{ kind: "pedestrian", derived: { blocks, beside: [] } }];
  assert.match(junctionCard(junction, { signals: states, heads: heads(["g-n"]) }).notes.join(""), /行人號誌只供顯示，燈色由車輛號誌推定/u);
  assert.doesNotMatch(junctionCard(junction, { signals: states, heads: heads(["elsewhere"]) }).notes.join(""), /行人號誌/u);
  const bare = junctionCard(junction, { plan: null, signals: states });
  assert.equal(bare.rows[0][1], "號誌・時制未提供");
  assert.equal(bare.rows.find(([name]) => name.startsWith("北側進口"))[1], "綠燈");
  const unsignalled = junctionCard(placeJunctions(crossroad({ signals: false }))[0], { plan: {}, signals: {} });
  assert.equal(unsignalled.rows.find(([name]) => name.startsWith("東側進口"))[1], "停車再開（圖資推定）");
});

test("place junctions: the right of way the importer assumed for an unsigned junction is said per approach", () => {
  const map = crossroad({ signals: false });
  delete map.stop_controls;
  delete map.yield_rules;
  map.unsignalized_junctions = [{ rule: "tw_article_102", approaches: [{ lane_ids: ["n-in"], road_rank: 4 }, { lane_ids: ["s-in"], road_rank: 4 },
    { lane_ids: ["e-in"], road_rank: 1 }, { lane_ids: ["w-in"], road_rank: 1 }] }];
  const [junction] = placeJunctions(map);
  const control = side => junction.approaches.find(row => row.side === side).control;
  assert.deepEqual(["北", "南", "東", "西"].map(control), ["幹道優先", "幹道優先", "支道讓幹道", "支道讓幹道"]);
  assert.equal(junctionCard(junction).rows[0][1], "依道路等級讓行");
  for (const row of map.unsignalized_junctions[0].approaches) row.road_rank = 2;
  assert.equal(placeJunctions(map)[0].approaches[0].control, "同級道路依路權規則");
});

test("junction title: the names of the crossing roads; J-number only where no road is named", () => {
  const map = crossroad();
  const named = (id, name) => { map.lanes.find(row => row.id === id).source_name = name; };
  assert.equal(junctionTitle(placeJunctions(map)[0]), "北路口");
  named("n-in", "春日路"); named("s-in", "春日路"); named("e-in", "民光東路"); named("w-in", "民光東路");
  assert.equal(junctionTitle(placeJunctions(map)[0]), "民光東路／春日路口", "in the card's order: east first");
  named("n-in", "Cowley Road"); named("s-in", "Cowley Road");
  assert.equal(junctionTitle(placeJunctions(map)[0]), "民光東路／Cowley Road 路口");
  for (const lane of map.lanes) delete lane.source_name;
  assert.equal(junctionTitle(placeJunctions(map)[0]), "路口 J1");
});

test("junction card: two approaches from one side are told apart by name, else by the direction to 45 degrees", () => {
  const map = crossroad({ signals: false });
  map.lanes.push(lane("ne-in", "ne", [[40, 60, 0], [6, 8, 0]]), lane("ne-out", "ne", [[8, 8, 0], [42, 60, 0]]));
  map.movements.push(move("ne-in", "s-out", 1));
  for (const row of map.lanes) delete row.source_name;
  const labels = junctionCard(placeJunctions(map)[0]).rows.slice(1).map(([name]) => name);
  assert.equal(new Set(labels).size, labels.length, labels.join());
  assert.ok(labels.includes("北側進口") && labels.includes("東北側進口"), labels.join());
});

test("junction card: an approach says how many of its lanes are closed", () => {
  const card = junctionCard(placeJunctions(crossroad())[0], { closed: ["n-in"] });
  assert.ok(card.rows.some(([name]) => name.includes("北側進口") && name.includes("封閉 1 道")), card.rows.map(row => row[0]).join());
});

// Two carriageways: the east and west halves of one crossing are separate OSM nodes, 30 m apart, joined by short link lanes.
function divided({ diagnostic = true } = {}) {
  const lanes = [
    lane("e-in", "e", [[60, 0, 0], [20, 0, 0]], "民生路"), lane("link", "k", [[10, 0, 0], [-10, 0, 0]], "民生路"),
    lane("w-out", "w2", [[-20, 0, 0], [-60, 0, 0]], "民生路"),
    lane("n-in", "n", [[15, 60, 0], [15, 8, 0]], "松江路"), lane("s-out", "s", [[15, -8, 0], [15, -60, 0]], "松江路"),
    lane("s-in", "s2", [[-15, -60, 0], [-15, -8, 0]], "松江路"), lane("n-out", "n2", [[-15, 8, 0], [-15, 60, 0]], "松江路"),
  ];
  const movements = [move("e-in", "link", 1), move("n-in", "s-out", 1), move("e-in", "s-out", 1),
    move("link", "w-out", 2), move("s-in", "n-out", 2), move("s-in", "w-out", 2)];
  return { lanes, movements, stop_lines: [], signal_groups: [], import_metadata: { driving_side: "right",
    diagnostics: diagnostic ? [{ code: "signal_cluster_not_merged", node_ids: [1, 2, 99] }] : [] } };
}

test("place junctions: the nodes the importer found to be one crossing are one card; without that they stay apart", () => {
  assert.equal(placeJunctions(divided({ diagnostic: false })).length, 2);
  const junctions = placeJunctions(divided());
  assert.equal(junctions.length, 1);
  assert.deepEqual(junctions[0].approaches.map(row => `${row.side}${row.name}`).sort(), ["北松江路", "南松江路", "東民生路"].sort());
  assert.deepEqual(junctions[0].links, ["link"]);
});

test("place junctions: a vehicle inside is on a link lane or on one of the junction's paths", () => {
  const junctions = placeJunctions(divided());
  assert.equal(junctionOfAgent(junctions, { lane_id: "link", position_m: [0, 0, 0] })?.id, "J1");
  assert.equal(junctionOfAgent(junctions, { lane_id: null, position_m: [0.5, 0.5, 0] })?.id, "J1");
  assert.equal(junctionOfAgent(junctions, { lane_id: "n-in", position_m: [15, 40, 0] }), null);
});

test("lane names: road, direction of travel and the number from the kerb, by driving side", () => {
  const road = (id, y, side) => ({ id, source_segment_id: "r", source_direction: "forward", source_name: "松江路",
    centerline_m: side === "north" ? [[y, 0, 0], [y, 50, 0]] : [[0, y, 0], [50, y, 0]] });
  const map = driving => ({ lanes: [road("osm:1:0", 0, "north"), road("osm:1:1", 3, "north"), road("osm:1:2", 6, "north")],
    import_metadata: { driving_side: driving } });
  // heading north, x grows to the right of travel
  assert.equal(laneName(map("right"), "osm:1:2"), "松江路 北向 第 1 車道");
  assert.equal(laneName(map("right"), "osm:1:0"), "松江路 北向 第 3 車道");
  assert.equal(laneName(map("left"), "osm:1:0"), "松江路 北向 第 1 車道");
  const unnamed = map("right"); delete unnamed.lanes[0].source_name;
  assert.equal(laneName(unnamed, "osm:1:0"), null);
});

test("place junctions: pieces of one road from one side are one approach", () => {
  const map = divided();
  map.lanes.push(lane("s-pocket", "p", [[18, -20, 0], [18, -8, 0]], "松江路"), lane("n-in2", "p2", [[18, 60, 0], [18, 8, 0]]));
  map.lanes.push(lane("s-in2", "s3", [[-18, -60, 0], [-18, -8, 0]], "松江路"));
  map.movements.push(move("s-pocket", "s-out", 1), move("s-in2", "n-out", 2));
  const [junction] = placeJunctions(map);
  const south = junction.approaches.filter(row => row.side === "南" && row.name === "松江路");
  assert.equal(south.length, 1);
  assert.deepEqual([...south[0].laneIds].sort(), ["s-in", "s-in2", "s-pocket"]);
});

test("junction title: a bus lane named after its road adds no second name", () => {
  const approaches = ["民生路", "松江路", "松江路公車專用道"].map(name => ({ name }));
  assert.equal(junctionTitle({ id: "J1", approaches }), "民生路／松江路口");
});
