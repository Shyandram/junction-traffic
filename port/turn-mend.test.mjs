// The setting mendShortTurns (off unless asked for): a turn off a last piece too short for the car's turning circle starts its curve on
// the piece before, so that the car ends inside the lane it joins. Stop line, sign, give-way, ids and the vehicles that arrive stay.
import assert from "node:assert/strict";
import test from "node:test";
import { selectSite } from "../research/site-selection.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "../research/site-scenario.mjs";
import { pathsMeet, standsOn } from "../research/site-priority-controls.mjs";
import { CAR_TURN_M } from "../research/site-junction-paths.mjs";
import { riderEdges } from "../research/site-stop-clearance.mjs";

const LAT = 25, LON = 121, M = 111_195;
const at = (id, x, y, tags) => ({ type: "node", id, lat: LAT + y / M, lon: LON + x / M / Math.cos(LAT * Math.PI / 180), ...(tags && { tags }) });
const way = (id, nodes, tags) => ({ type: "way", id, nodes, tags });
// A main road northwards of four lanes and a one-way side road with a stop sign a few metres short of it, turning with the main road's
// near side: from the east where one drives on the right, from the west where on the left. `both` lets it also go straight across.
function build(side, { sign = 10.5, both = false, ...settings } = {}) {
  const from = side === "right" ? 1 : -1;
  const main = { highway: "primary", name: "made road", oneway: "yes", lanes: "4" };
  const elements = [at(1, 0, -120), at(2, 0, 0), at(3, 0, 120), at(4, from * 120, -8), at(5, from * sign, -sign / 15, { highway: "stop", direction: "forward" }),
    way(10, [1, 2], main), way(11, [2, 3], main), way(12, [4, 5, 2], { highway: "residential", name: "made street", oneway: "yes" })];
  if (both) elements.push(at(6, -from * 120, 0), way(13, [2, 6], { highway: "residential", name: "made street", oneway: "yes" }));
  else elements.push({ type: "relation", id: 20, tags: { type: "restriction", restriction: side === "right" ? "only_right_turn" : "only_left_turn" },
    members: [{ type: "way", ref: 12, role: "from" }, { type: "node", ref: 2, role: "via" }, { type: "way", ref: 11, role: "to" }] });
  const bytes = new TextEncoder().encode(JSON.stringify({ version: 0.6, elements }));
  return createApproximateSiteScenario(planSiteScenario(bytes, selectSite(`${LAT},${LON}`, 150).area,
    { trafficProfile: "mixed", demand: "quiet", drivingSide: side, ...settings }), { seed: 1, durationSeconds: 60 });
}
const tools = scenario => {
  const lanes = new Map(scenario.map.lanes.map(lane => [lane.id, lane]));
  const turn = scenario.map.movements.find(move => lanes.get(move.incoming_lane_id).source_way_id === 12 &&
    lanes.get(move.outgoing_lane_id).source_way_id === 11);
  return { lanes, turn };
};
// how far the path goes beyond the joined lane's line, away from the side it comes from
function beyond({ lanes, turn }, side) {
  const [p, q] = lanes.get(turn.outgoing_lane_id).centerline_m, h = Math.atan2(q[1] - p[1], q[0] - p[0]), away = side === "right" ? 1 : -1;
  return Math.max(...turn.path_m.map(([x, y]) => away * (-(x - p[0]) * Math.sin(h) + (y - p[1]) * Math.cos(h))));
}
// the least radius of the line through the bent piece, the short lane and the turn: heading change over length, between chord middles
function tightest(line) {
  let least = Infinity;
  for (let i = 2; i < line.length; i++) {
    const [a, b, c] = [line[i - 2], line[i - 1], line[i]];
    const u = [b[0] - a[0], b[1] - a[1]], v = [c[0] - b[0], c[1] - b[1]];
    const bend = Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]));
    if (bend > 1e-6) least = Math.min(least, (Math.hypot(...u) + Math.hypot(...v)) / 2 / bend);
  }
  return least;
}

for (const side of ["right", "left"]) {
  test(`driving on the ${side}: off, the turn swings past the lane it joins; asked for, it ends in it and nothing else moves`, () => {
    const off = build(side), on = build(side, { mendShortTurns: true });
    const before = tools(off), after = tools(on), width = before.lanes.get(before.turn.outgoing_lane_id).width_m;
    assert.ok(beyond(before, side) > width / 2, `the made case swings: ${beyond(before, side)}`);
    assert.ok(beyond(after, side) < 0.05, `past the line ${beyond(after, side)}`);
    // one curve from the piece before the short lane to the exit, never tighter than the car turns
    const bent = after.turn.incoming_lane_id;
    const into = on.map.movements.filter(move => move.outgoing_lane_id === bent);
    const line = [...into[0].path_m, ...after.lanes.get(bent).centerline_m.slice(1), ...after.turn.path_m.slice(1)];
    assert.ok(tightest(line) > CAR_TURN_M * 0.98, `radius ${tightest(line)}`);
    // the same stop lines, ids, vehicles, scenario and controls
    assert.deepEqual(on.map.stop_lines, off.map.stop_lines);
    assert.deepEqual(on.arrivals, off.arrivals);
    assert.deepEqual(on.manifest, off.manifest);
    assert.deepEqual(on.map.yield_rules, off.map.yield_rules);
    assert.deepEqual(on.map.movements.map(move => move.id), off.map.movements.map(move => move.id));
    const changed = on.map.lanes.filter((lane, i) => JSON.stringify(lane) !== JSON.stringify(off.map.lanes[i])).map(lane => lane.id);
    assert.deepEqual(changed, [bent]);
    // a car held at the end of the bent piece, its front there, stands on nobody's way through
    const piece = after.lanes.get(bent).centerline_m, [p, q] = piece.slice(-2), d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const u = [(q[0] - p[0]) / d, (q[1] - p[1]) / d];
    // its centre is half a car back along the line it came by
    let back = 4.63 / 2, line2 = [...into[0].path_m, ...piece.slice(1)], i = line2.length - 1, centre;
    for (; i > 0; i--) {
      const step = Math.hypot(line2[i][0] - line2[i - 1][0], line2[i][1] - line2[i - 1][1]);
      if (step >= back) break;
      back -= step;
    }
    const [a, b] = [line2[i - 1], line2[i]], step = Math.hypot(b[0] - a[0], b[1] - a[1]);
    centre = [b[0] + (a[0] - b[0]) * back / step, b[1] + (a[1] - b[1]) * back / step, 0, (b[0] - a[0]) / step, (b[1] - a[1]) / step];
    const crossed = on.map.movements.filter(move => move.source_node_id === after.turn.source_node_id && move.incoming_lane_id !== bent &&
      standsOn(centre, move.path_m)).map(move => move.id);
    assert.deepEqual(crossed, [], `stands on ${crossed} (heading ${u})`);
    // nor in the way of a rider at the edge of another approach: 0.15 m, the core's room beside a body, else he stops for the car
    // that waits for him
    const edges = riderEdges(on.map.lanes), corners = (x, y, ux, uy, l, w) => [[1, 1], [1, -1], [-1, -1], [-1, 1]]
      .map(([i, j]) => [x + i * ux * l / 2 - j * uy * w / 2, y + i * uy * l / 2 + j * ux * w / 2]);
    const sides = box => box.flatMap((a, i) => Array.from({ length: 40 }, (_, k) => a.map((v, n) => v + (box[(i + 1) % 4][n] - v) * k / 40)));
    const car = sides(corners(centre[0], centre[1], centre[3], centre[4], 4.63, 1.78));
    let nearest = Infinity;
    for (const move of on.map.movements) {
      const edge = edges.get(move.incoming_lane_id);
      if (move.source_node_id !== after.turn.source_node_id || move.incoming_lane_id === bent || !edge) continue;
      const path = move.path_m;
      for (let n = 1; n < path.length; n++) {
        const dx = path[n][0] - path[n - 1][0], dy = path[n][1] - path[n - 1][1], long = Math.hypot(dx, dy);
        for (let t = 0; t < long; t += 0.1) {
          const rider = sides(corners(path[n - 1][0] + dx * t / long + dy / long * edge, path[n - 1][1] + dy * t / long - dx / long * edge,
            dx / long, dy / long, 1.8, 0.7));
          for (const p of rider) for (const q of car) nearest = Math.min(nearest, Math.hypot(p[0] - q[0], p[1] - q[1]));
        }
      }
    }
    if (side === "right") assert.ok(nearest < Infinity, "an approach with a rider at its edge");
    assert.ok(nearest >= 0.15, `the rider passes at ${nearest}`);
    // the lane beside the joined one is no longer crossed
    const moves = scenario => new Map(scenario.map.movements.map(move => [move.id, move]));
    const meets = scenario => scenario.map.movements.filter(move => move.id !== tools(scenario).turn.id &&
      pathsMeet(moves(scenario).get(tools(scenario).turn.id), move)).length;
    assert.ok(meets(on) < meets(off), `${meets(off)} -> ${meets(on)}`);
  });
}

test("a short piece that also goes straight across is left as it is", () => {
  const off = build("right", { both: true }), on = build("right", { both: true, mendShortTurns: true });
  assert.deepEqual(on.map, off.map);
});
