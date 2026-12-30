// Left-turn waiting box on a real junction: A05 (public OSM snapshot), junction 31365445. From the repository root:
//   node research/left-wait-a05.mjs OUT [SEED]        then  python3 research/left-wait-measure.py OUT JUNCTION_CORE_CLI
// Set by hand, because the map has neither: the main road's left-turn lanes are left-only, and the plan is through green, then
// left arrow, then the crossing road. Walkers and their lights are left out. Demand is synthetic (Poisson), over the saturation flow.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
const R = process.cwd(), [out, seed = "1"] = process.argv.slice(2);
const { planSiteScenario, createApproximateSiteScenario } = await import(`${R}/research/site-scenario.mjs`);
const { writeCorridorPackage } = await import(`${R}/research/corridor-package.mjs`);
const { selectSite } = await import(`${R}/research/site-selection.mjs`);
const { PLACES } = await import(`${R}/studio/js/places.js`);
const { leftWaitBoxes, LEFT_WAIT_BASIS } = await import(`${R}/research/site-left-wait.mjs`);
const place = PLACES.find(p => p.id === "place-a05"), NODE = 31365445, HZ = 10, SECONDS = 1000;
const plan = planSiteScenario(readFileSync(place.snapshots[0].path), selectSite(`${place.lat},${place.lon}`, place.halfSizeM ?? 150).area,
  { pedestrians: "some", pedestrianRules: ["give_way"], walkSource: place.surroundings && readFileSync(place.surroundings) });
const sc = createApproximateSiteScenario(plan, { seed: Number(seed), durationSeconds: SECONDS });
const map = sc.map, lanes = new Map(map.lanes.map(l => [l.id, l]));
const heading = id => { const c = lanes.get(id).centerline_m, a = c.at(-2), b = c.at(-1); return Math.atan2(b[1] - a[1], b[0] - a[0]); };
const turn = m => { const o = lanes.get(m.outgoing_lane_id).centerline_m, h = Math.atan2(o[1][1] - o[0][1], o[1][0] - o[0][0]) - heading(m.incoming_lane_id);
  return Math.atan2(Math.sin(h), Math.cos(h)); };
const kind = m => turn(m) > 0.7 ? "L" : turn(m) < -0.7 ? "R" : "T";
const own = map.signal_groups.filter(g => g.source_node_id === NODE && !g.crossing_role);
const idsOf = g => new Set(g.movement_ids);
const movementsOf = g => map.movements.filter(m => idsOf(g).has(m.id));
const deg = g => Math.round(heading(movementsOf(g)[0].incoming_lane_id) * 180 / Math.PI);
const main = own.filter(g => Math.abs(Math.sin(deg(g) * Math.PI / 180)) < 0.6), cross = own.filter(g => !main.includes(g));
// a lane with a left turn on the main road is a left-turn lane only
const leftLanes = new Set(main.flatMap(movementsOf).filter(m => kind(m) === "L").map(m => m.incoming_lane_id));
const dropped = new Set(map.movements.filter(m => leftLanes.has(m.incoming_lane_id) && kind(m) !== "L").map(m => m.id));
for (const m of map.movements.filter(x => dropped.has(x.id))) { const l = lanes.get(m.incoming_lane_id);
  l.successors = (l.successors ?? []).filter(id => id !== m.outgoing_lane_id); }
map.movements = map.movements.filter(m => !dropped.has(m.id));
for (const m of map.movements) if (m.conflict_movement_ids) m.conflict_movement_ids = m.conflict_movement_ids.filter(id => !dropped.has(id));
const lefts = main.flatMap(movementsOf).filter(m => kind(m) === "L" && !dropped.has(m.id)).map(m => m.id);
const group = (id, ids, like) => ({ ...like, id, movement_ids: ids, stop_line_ids: map.stop_lines.filter(s => ids.some(m => map.movements.find(x => x.id === m).incoming_lane_id === s.lane_id)).map(s => s.id) });
const through = group("main-through", main.flatMap(movementsOf).map(m => m.id).filter(id => !lefts.includes(id) && !dropped.has(id)), main[0]);
const arrow = group("main-left", lefts, main[0]);
const side = group("cross", cross.flatMap(movementsOf).map(m => m.id), cross[0]);
const others = map.signal_groups.filter(g => !own.includes(g) && !g.crossing_role);
map.signal_groups = [through, arrow, side, ...others];
for (const c of map.crosswalks ?? []) { delete c.signal_group_id; delete c.movement_waits; delete c.conflict_bands;
  c.conflict_movement_ids = (c.conflict_movement_ids ?? []).filter(id => !dropped.has(id)); }
const cycle = 100 * HZ;
const window = (g, from, to) => ({ signal_group_id: g.id, cycle_ticks: cycle, green_from_tick: from * HZ, green_until_tick: to * HZ, yellow_ticks: 3 * HZ, source: "hand-through-then-left-v1" });
sc.signalCycles = { format: "red-green-cycle-v2", groups: [window(through, 0, 35), window(arrow, 40, 52), window(side, 57, 95),
  ...others.map(g => ({ ...window(g, 0, 99), yellow_ticks: 0 }))] };
const { expandSignalCycles } = await import(`${R}/research/signal-timeline.mjs`);
sc.signalIntervals = expandSignalCycles(sc.signalCycles, SECONDS * HZ);
// demand: per approach and hour, left turners beyond what one arrow serves, through traffic below what one green serves
const before = id => map.lanes.filter(l => l.successors?.includes(id) || map.movements.some(m => m.outgoing_lane_id === id && m.incoming_lane_id === l.id));
const lengthOf = id => lanes.get(id).centerline_m.slice(1).reduce((n, p, i) => n + Math.hypot(p[0] - lanes.get(id).centerline_m[i][0], p[1] - lanes.get(id).centerline_m[i][1]), 0);
const upstream = id => { let at = id, run = lengthOf(id); const seen = new Set(); while (run < 60) { const p = before(at)[0]; if (!p || seen.has(p.id)) break; seen.add(at); at = p.id; run += lengthOf(at); } return at; };
const downstream = id => { let at = id; const seen = new Set(); for (;;) { const next = lanes.get(at).successors?.[0] ?? map.movements.find(m => m.incoming_lane_id === at)?.outgoing_lane_id; if (!next || seen.has(next)) return at; seen.add(at); at = next; } };
let state = Number(seed) * 2654435761 >>> 0;
const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
const template = sc.arrivals[0], arrivals = [], served = { left: [], through: [] };
const demand = (movement, perHour, what) => {
  const start = upstream(movement.incoming_lane_id), end = movement.outgoing_lane_id;
  for (let t = 0; ;) {
    t += -Math.log(1 - random()) * 3600 / perHour * HZ;
    if (t >= SECONDS * HZ) return;
    arrivals.push({ id: `a${arrivals.length}`, tick: Math.max(1, Math.round(t)), type: "car", start_lane_id: start, end_lane_id: end, desired_mps: template.desired_mps });
  }
};
for (const id of lefts) demand(map.movements.find(m => m.id === id), 300, "left");
for (const g of main) { const t = movementsOf(g).filter(m => kind(m) === "T" && !dropped.has(m.id)); for (const m of t) demand(m, 600 / t.length, "through"); }
for (const g of cross) { const t = movementsOf(g).filter(m => kind(m) === "T"); for (const m of t) demand(m, 250 / t.length, "cross"); }
arrivals.sort((a, b) => a.tick - b.tick);
sc.arrivals = arrivals;
delete sc.pedestrians;
const closed = sc.manifest.closed_loop;
for (const key of Object.keys(closed)) if (!["model", "demand", "signals", "behaviour", "crash_physics"].includes(key)) delete closed[key];
delete closed.behaviour; delete closed.crash_physics;
const boxes = leftWaitBoxes(map, [{ cycle, phases: [through, arrow, side].map((g, i) => ({ group: g, start: [0, 400, 570][i], end: [350, 520, 950][i] })) }]);
closed.behaviour = { left_wait: { model: "tw-box-v1", basis: LEFT_WAIT_BASIS, boxes } };
await writeCorridorPackage(sc, resolve(out));
const info = { boxes, lefts, throughs: through.movement_ids, cross: side.movement_ids, dropped: [...dropped], arrivals: arrivals.length,
  out: Object.fromEntries(map.movements.map(m => [m.id, m.outgoing_lane_id])), paths: Object.fromEntries(boxes.map(b => [b.movement_id, map.movements.find(m => m.id === b.movement_id).path_m])) };
writeFileSync(resolve(out, "case.json"), JSON.stringify(info));
console.log("boxes", JSON.stringify(boxes), "lefts", lefts.length, "dropped", dropped.size, "arrivals", arrivals.length, "groups", own.map(deg).join(","));
