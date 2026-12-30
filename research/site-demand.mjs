// Demand of an imported place (setting demand: quiet|normal|peak): vehicles arrive at every road that enters the area, at random
// (Poisson; ASSUMED, no upstream signal is modelled), at the rate of a published count where the road has one and of its highway
// class where it does not, and leave by an exit drawn with the exits' own volumes (and the counted turn shares). No fitting.
import { CLASS_DAILY, COUNTS, DEMAND_LEVELS, SOURCES } from "./site-demand-data.mjs";
import { createWgs84EnuProjector } from "./geo-enu.mjs";
import { siteExtent } from "./site-geometry.mjs";
import { compileRoutes } from "./route-geometry.mjs";
import { createLaneNetwork } from "./road-map.mjs";
import { busArrivals, replacedByBuses, turnClass } from "./site-buses.mjs";
import { countryForPoint } from "../studio/js/country-coarse.js";
import { FREEWAY_HIGHWAYS } from "./site-osm.mjs";

export { DEMAND_LEVELS };
export const DEMAND_WARMUP_S = 180; // ASSUMED: enough to cross an imported area and one or two signal cycles before the replay opens
export const DEMAND_DURATION_S = 600; // shown after the warm-up when the run names no duration
const ENTRY_SATURATION_VPH = 1800; // ASSUMED saturation flow of one lane; above it the queue waits outside and the run says so
const CARRIAGEWAY_M = 50;
const BOUNDARY_M = 10; // a lane end this close to the edge of the area is a road leaving it; other dead ends are not entries
const LINK_FACTOR = 0.25; // ASSUMED: a slip road carries a quarter of its road's class volume
const COMPASS = { E: 0, N: 90, W: 180, S: 270 };

/** The speed a driver of a route wants (13.89 m/s caps an ordinary road; a motorway or trunk route takes the posted limit). */
export function routeDesiredMps(path) {
  // 13.89 m/s (50 km/h) caps an ordinary route. A route on a motorway or trunk instead desires the highest posted limit on
  // its path, and the per-lane speed_limit_mps (site-osm.mjs: 高速公路及快速公路交通管制規則第5條第1項 sign, else
  // 道路交通安全規則第93條第1項第1款) caps each lane locally (v0.4 T8: the cap made every freeway vehicle drive at 50 km/h).
  return path.some(lane => FREEWAY_HIGHWAYS.has(lane.source_highway))
    ? Math.max(...path.map(lane => lane.speed_limit_mps))
    : Math.min(13.89, ...path.map(lane => lane.source_speed_mps ?? 11.11));
}

const turnBetween = (from, to) => ((to - from + 540) % 360) - 180; // degrees, left positive
const headingOf = ([ax, ay], [bx, by]) => (Math.atan2(by - ay, bx - ax) * 180 / Math.PI + 360) % 360;

export function roadNames(tags = {}) {
  const names = [...(tags.ref?.split(";") ?? []), tags.name].filter(Boolean);
  // "North Oak Park Avenue" and the count's "Oak Park Ave"; 民生東路二段 and 民生東路.
  return new Set(names.map(name => name.trim().toLowerCase().replace(/^(north|south|east|west|n|s|e|w)\s+(?=\S+\s)/, "")
    .replace(/\bavenue\b|\bav\b/, "ave").replace(/\bstreet\b/, "st").replace(/\bboulevard\b/, "blvd").replace(/\broad\b/, "rd")
    .replace(/[一二三四五六七八九]段$/, "")));
}

function segmentDistance([x, y], [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay, length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length)) : 0;
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

/** The count of this road in this direction of travel nearest to `point`, or null. A count may say it is of the road in the tunnel
 *  (`tunnel` true) or of the road over it (false): then only of that. */
export function matchCount(counts, names, point, heading, project, hour, tunnel = false) {
  let best = null;
  for (const count of counts) {
    if (count.tunnel !== undefined && count.tunnel !== tunnel) continue;
    if (!count.names.some(name => [...roadNames({ name })].some(key => names.has(key)))) continue;
    const off = count.dir === null ? 0 : Math.abs(turnBetween(heading, COMPASS[count.dir]));
    if (off > 75) continue;
    const path = count.path.map(([lon, lat]) => project({ lon, lat }));
    const distance = path.length === 1 ? Math.hypot(point[0] - path[0][0], point[1] - path[0][1]) :
      Math.min(...path.slice(1).map((end, index) => segmentDistance(point, path[index], end)));
    // A count stands for the road for 800 m around a counting point, 200 m beside a counted section.
    if (distance > (path.length === 1 ? 800 : 200)) continue;
    // A road counted in several hours is taken at the run's hour where one of them is it, else in the first one listed.
    const score = distance + off + (count.hour !== undefined && count.hour !== hour ? 1e-6 : 0);
    if (!best || score < best.score) best = { count, score };
  }
  return best?.count ?? null;
}

/** Vehicles an hour of one road group in one direction: its count, else its class. */
export function roadVolume({ highway, names, oneway, paired, lanes, point, heading, tunnel }, level, country, project, counts = COUNTS, atHour) {
  const bothWays = !oneway || paired; // a total of this road covers both directions of travel
  const { share } = DEMAND_LEVELS[level];
  const count = matchCount(counts, names, point, heading, project, atHour ?? DEMAND_LEVELS[level].hour, tunnel);
  if (count) {
    // A run at the hour a count was taken takes the counted vehicles as they are (countedHour).
    const vph = count.hourly !== undefined ? (count.hour === atHour && atHour !== undefined ? count.hourly : count.hourly * share / DEMAND_LEVELS.peak.share) :
      count.daily * share / (count.dir === null && bothWays ? 2 : 1); // a two-way total is split in half: ASSUMED
    const { large = 0, small = 0, motorcycle } = count.types ?? {};
    return { vph, basis: "count", source: count.source, count: count.id, ...(count.turns && { turns: count.turns }),
      ...(count.hourly !== undefined && { count_hour: count.hour }),
      ...(motorcycle !== undefined && { motorcycle_percent: 100 * motorcycle / (large + small + motorcycle) }) };
  }
  const table = CLASS_DAILY[country] ?? CLASS_DAILY.other;
  const base = highway?.replace(/_link$/, "");
  const daily = (table.volumes[base] ?? table.volumes.residential) * (base === highway ? 1 : LINK_FACTOR);
  // Lanes of this direction against those usual for the class (two on the big roads, else one), within 0.75-1.5: ASSUMED.
  const usual = ["motorway", "trunk", "primary"].includes(base) ? 2 : 1;
  const factor = Math.max(0.75, Math.min(1.5, lanes / usual));
  return { vph: daily * share * factor / (bothWays ? 2 : 1), basis: "class", source: table.source };
}

// mulberry32 over an FNV-1a hash: every road has its own stream, so that a change at one road leaves the others' arrivals alone.
function stream(text) {
  let state = 2166136261;
  for (const char of text) state = Math.imul(state ^ char.codePointAt(0), 16777619) >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(state ^ state >>> 15, 1 | state);
    t ^= t + Math.imul(t ^ t >>> 7, 61 | t);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function weighted(random, rows, weight) {
  let left = random() * rows.reduce((sum, row) => sum + weight(row), 0);
  return rows.find(row => (left -= weight(row)) < 0) ?? rows.at(-1);
}

// Whether a one-way road is one half of a divided road: a lane of the same name running the other way within CARRIAGEWAY_M
// (ASSUMED). Its count or class value then covers both halves.
function carriagewayPair(road, map, ways) {
  return map.lanes.some(lane => {
    const tags = ways.get(lane.source_way_id);
    if (!tags || ![...roadNames(tags)].some(name => road.names.has(name))) return false;
    return lane.centerline_m.slice(1).some((to, index) => {
      const from = lane.centerline_m[index];
      const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
      const t = Math.max(0, Math.min(1, ((road.point[0] - from[0]) * dx + (road.point[1] - from[1]) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(from[0] + t * dx - road.point[0], from[1] + t * dy - road.point[1]) <= CARRIAGEWAY_M &&
        Math.abs(turnBetween(road.heading, headingOf(from, to))) > 150;
    });
  });
}

// The lanes of each road at the edge of the area, grouped by road segment and direction of travel.
function boundaryRoads(map, ways, level, country, atHour) {
  const { area } = map.import_metadata;
  const project = createWgs84EnuProjector(area.origin);
  const extent = area.bounds && siteExtent(area, project);
  const half = extent ? null : area.half_size_m;
  const atEdge = ([x, y]) => extent ? Math.min(x - extent[0][0], extent[1][0] - x, y - extent[0][1], extent[1][1] - y) <= BOUNDARY_M :
    Math.abs(x) >= half - BOUNDARY_M || Math.abs(y) >= half - BOUNDARY_M;
  const usable = map.lanes.filter(lane => lane.allowed_types.includes("car"));
  const fed = new Set(usable.flatMap(lane => lane.successors));
  const interior = { entries: 0, exits: 0 };
  const group = (lanes, end) => {
    const inside = lanes.filter(lane => atEdge(lane.centerline_m.at(end ? -1 : 0)));
    interior[end ? "exits" : "entries"] += lanes.length - inside.length;
    return [...Map.groupBy(inside, lane => `${lane.source_segment_id}:${lane.source_direction}`)].map(([key, members]) => {
      const line = members[0].centerline_m;
      const [from, to] = end ? line.slice(-2) : line;
      const tags = ways.get(members[0].source_way_id) ?? {};
      const road = { key, lanes: members, names: roadNames(tags), label: tags.name ?? tags.ref ?? tags.highway ?? String(members[0].source_way_id),
        highway: tags.highway, tunnel: tags.tunnel === "yes", segment: members[0].source_segment_id, point: end ? to : from, heading: headingOf(from, to) };
      const oneway = /^(yes|true|1|-1)$/.test(tags.oneway ?? "") || tags.junction === "roundabout";
      const paired = oneway && tags.junction !== "roundabout" && carriagewayPair(road, map, ways);
      // a lane kept for buses is one of the road's lanes all the same: the volume of its class does not fall with it
      const count = members.length + map.lanes.filter(lane => `${lane.source_segment_id}:${lane.source_direction}` === key &&
        !lane.allowed_types.includes("car") && lane.allowed_types.includes("bus")).length;
      return { ...road, ...roadVolume({ ...road, lanes: count, oneway, paired }, level, country, project, COUNTS, atHour) };
    }).sort((a, b) => a.key.localeCompare(b.key));
  };
  return { entries: group(usable.filter(lane => !fed.has(lane.id)), false), exits: group(usable.filter(lane => !lane.successors.length), true),
    interior };
}

/** The hour a run opens at when none is named and the place is counted by the hour: the one hour of its entries' counts, where the
 *  level is the everyday one or its own hour was counted (the peak's 17:00). Otherwise the volumes are scaled from a count as before;
 *  counts of different hours decide nothing. */
export function countedHour(map, ways, level) {
  const country = countryForPoint(map.import_metadata.area.origin.lat, map.import_metadata.area.origin.lon);
  const hours = new Set(boundaryRoads(map, ways, level, country).entries.map(entry => entry.count_hour).filter(hour => hour !== undefined));
  const [hour] = hours;
  return hours.size === 1 && (level === "normal" || hour === DEMAND_LEVELS[level].hour) ? hour : undefined;
}

// How near a turning count's point a movement must pass and still be of the counted junction (ASSUMED: the width of a wide
// junction; the lane behind the block at Songjiang leaves 50 m on).
const COUNTED_JUNCTION_M = 30;

/** Of the (start lane, exit lane) pairs to one exit road, those whose route does not pass a junction twice; all of them where every
 *  one does (a banned turn, gone round the block). A lane the exit is not reached from directly is no lane to arrive in for it:
 *  planned from there, the trip went round the block and crossed the same junction again. `nodes(start, end)` lists the route's. */
const repeats = nodes => new Set(nodes).size < nodes.length;
export function directPairs(pairs, nodes) {
  const direct = pairs.filter(([start, end]) => !repeats(nodes(start, end)));
  return direct.length ? direct : pairs;
}

/** What every seed has in common: each entry with its exits, their weights and routes, and what the volumes are based on.
 *  `companion(carLaneIds)` gives the motorcycle's lanes. */
export function planDemand(map, ways, { level, motorcyclePercent, explicitPercent, atHour, companion, buses }) {
  const country = countryForPoint(map.import_metadata.area.origin.lat, map.import_metadata.area.origin.lon);
  const { entries, exits, interior } = boundaryRoads(map, ways, level, country, atHour);
  const network = createLaneNetwork(map);
  const compile = compileRoutes(map);
  const byId = new Map(map.lanes.map(lane => [lane.id, lane]));
  const routes = new Map(), searches = new Map();
  const routeOf = (start, end) => {
    const key = `${start}>${end}`;
    if (!routes.has(key)) {
      const car = (searches.get(start) ?? searches.set(start, network.routesFrom(start, "car")).get(start))(end);
      const length = car ? compile(car).length : 0;
      routes.set(key, length >= 30 ? { car, motorcycle: companion(car), desired_mps: routeDesiredMps(car.map(id => byId.get(id))) } : null);
    }
    return routes.get(key);
  };
  const nodeOf = new Map(map.movements.map(move => [`${move.incoming_lane_id}>${move.outgoing_lane_id}`, move.source_node_id]));
  const moveOf = new Map(map.movements.map(move => [`${move.incoming_lane_id}>${move.outgoing_lane_id}`, move]));
  const countProject = createWgs84EnuProjector(map.import_metadata.area.origin);
  const nodesAlong = lanes => lanes.map((id, i) => nodeOf.get(`${id}>${lanes[i + 1]}`)).filter(node => node !== undefined);
  const nodesOf = (start, end) => nodesAlong(routeOf(start, end).car);
  // The same roads with no turn rule, to tell a way round the block that a rule makes.
  const unruled = map.route_restrictions?.length ? createLaneNetwork({ ...map, route_restrictions: undefined }) : null;
  // Where a vehicle can be put: the lane at the edge, or, where the edge cuts it to a stub shorter than a car, the lanes after it.
  const startsOf = (lane, seen = new Set()) => seen.has(lane.id) || !seen.add(lane.id) ? [] : compile([lane.id]).length >= 4.5 ? [lane] :
    lane.successors.map(id => byId.get(id)).filter(next => next.allowed_types.includes("car")).flatMap(next => startsOf(next, seen));
  const drawn = [], rows = [], unserved = [], heldInCounts = [];
  // A route's steps within COUNTED_JUNCTION_M of a counted point.
  const movesNear = ([start, end], [x, y]) => {
    const lanes = routeOf(start, end).car;
    return lanes.slice(1).map((id, i) => [lanes[i], id]).filter(([from, to]) =>
      moveOf.get(`${from}>${to}`)?.path_m.some(point => Math.hypot(point[0] - x, point[1] - y) < COUNTED_JUNCTION_M));
  };
  const hour = atHour ?? DEMAND_LEVELS[level].hour;
  const project = buses && createWgs84EnuProjector(map.import_metadata.area.origin);
  const pointCounted = entry => { const count = entry.turns && matchCount(COUNTS, entry.names, entry.point, entry.heading, countProject, hour, entry.tunnel);
    return count?.path.length === 1 ? countProject({ lon: count.path[0][0], lat: count.path[0][1] }) : null; };
  const countedPoints = entries.map(pointCounted).filter(Boolean);
  for (const entry of entries) {
    const starts = [...new Set(entry.lanes.flatMap(lane => startsOf(lane)))];
    // Exits reachable from this road, without turning back along it. A road that only clips a corner of the area is its own exit.
    const reached = exits.filter(exit => (exit.segment !== entry.segment || exit.key === entry.key) &&
      !(Math.abs(turnBetween(entry.heading, exit.heading)) > 150 && [...exit.names].some(name => entry.names.has(name))))
      .map(exit => ({ exit, pairs: directPairs(starts.flatMap(start => exit.lanes.filter(end => routeOf(start.id, end.id)).map(end => [start.id, end.id])), nodesOf) }))
      .filter(choice => choice.pairs.length);
    // Outside TW, GB and US (whose places were measured as they are): a route keeps to its lanes, so some exits are reached only by
    // going round the block, and those trips are not made. And a count at a junction holds every vehicle that passes it: of an
    // uncounted road, only the trips that keep clear of it are added.
    const known = country !== null, once = known ? [] : reached.filter(({ pairs: [pair] }) => !repeats(nodesOf(...pair)));
    let choices = once.length ? once : reached;
    if (!known && entry.basis === "class" && entry.vph > 0 && choices.length) {
      const total = choices.reduce((sum, choice) => sum + choice.exit.vph, 0);
      const clear = choices.filter(({ pairs: [pair] }) => !countedPoints.some(point => movesNear(pair, point).length));
      const share = clear.reduce((sum, choice) => sum + choice.exit.vph, 0) / total;
      if (share < 1) heldInCounts.push({ road: entry.label, vehicles_per_hour: Math.round(entry.vph * (1 - share)) });
      if (!clear.length) continue;
      entry.vph *= share;
      choices = clear;
    }
    if (!choices.length || !(entry.vph > 0)) {
      if (entry.vph > 0) unserved.push({ road: entry.label, vehicles_per_hour: Math.round(entry.vph) });
      continue;
    }
    const classed = turn => Math.abs(turn) <= 45 ? "through" : turn > 0 ? "left" : "right";
    const byHeading = choice => classed(turnBetween(entry.heading, choice.exit.heading));
    // An exit of a counted entry that only a turn rule in force keeps from being reached directly (banned, to all but buses
    // where the count has any) is no car's or motorcycle's: its trips would go round the block and pass the counted junction
    // twice. They are sent to the other exits, by the counted shares.
    const barred = new Set(!entry.turns || !unruled ? [] : choices.filter(choice => repeats(nodesOf(...choice.pairs[0])) &&
      starts.some(start => choice.exit.lanes.some(end => { const route = unruled.findRoute(start.id, end.id, "car");
        return route !== null && !repeats(nodesAlong(route)); }))));
    const open = choices.filter(choice => !barred.has(choice));
    if (!open.length) barred.clear();
    // Counted turn shares are of the turns made at the counted junction: a car that goes straight on there and leaves to the side
    // further along has gone through. Where a route does not pass it (or the count is of a section), and for a banned exit, the
    // exit's own direction says.
    const junction = pointCounted(entry);
    const turnAtJunction = ([start, end]) => {
      const here = movesNear([start, end], junction);
      if (!here.length) return null;
      const into = byId.get(here[0][0]).centerline_m, out = byId.get(here.at(-1)[1]).centerline_m;
      return classed(turnBetween(headingOf(into.at(-2), into.at(-1)), headingOf(out[0], out[1])));
    };
    // An exit is reached by the turn of the shortest of its ways, from the lanes that take that turn: from another lane the way
    // goes straight on and round, or turns and comes back.
    const turns_at = new Map();
    for (const choice of junction ? open : []) {
      const lengthOf = ([start, end]) => compile(routeOf(start, end).car).length;
      const turn = turnAtJunction(choice.pairs.reduce((best, pair) => lengthOf(pair) < lengthOf(best) ? pair : best));
      if (turn === null) continue;
      turns_at.set(choice, turn);
      choice.pairs = choice.pairs.filter(pair => turnAtJunction(pair) === turn);
    }
    const turnOf = choice => turns_at.get(choice) ?? byHeading(choice);
    const notMade = [...new Set([...barred].map(turnOf))].filter(turn => entry.turns[turn] > 0);
    // Counted turn shares split the arrivals among the left, through and right exits; within one, by the exits' volumes.
    const inClass = entry.turns && new Map([...Map.groupBy(choices, turnOf)].map(([turn, list]) => [turn, list.reduce((sum, row) => sum + row.exit.vph, 0)]));
    const weight = choice => !entry.turns ? choice.exit.vph :
      inClass.get(turnOf(choice)) > 0 ? entry.turns[turnOf(choice)] * choice.exit.vph / inClass.get(turnOf(choice)) : 0;
    // Buses (site-buses.mjs): how many of the drawn cars of each turn stand for buses already, and are taken out again.
    let standing;
    if (buses && entry.basis === "count") {
      const count = matchCount(COUNTS, entry.names, entry.point, entry.heading, project, hour, entry.tunnel);
      const inserted = { left: 0, through: 0, right: 0 };
      const entering = new Set([...entry.lanes, ...starts].map(lane => lane.id));
      for (const route of buses.routes) if (entering.has(route.entry)) inserted[route.turn] += route.per_hour[hour];
      standing = replacedByBuses({ counted: count.buses, inserted, scale: entry.vph / (count.hourly ?? entry.vph), large: count.types?.large });
    }
    const weights = choices.map(weight), weightless = weights.every(value => value === 0);
    // Where every weight is nothing, each exit is as likely as another. choice -> its weight; `again`: only the exits not barred.
    const openWeights = open.map(weight), openWeightless = openWeights.every(value => value === 0);
    drawn.push({ key: entry.key, label: entry.label, vph: entry.vph,
      // The share the entry's own count found, unless one was given for the run.
      motorcyclePercent: explicitPercent ?? entry.motorcycle_percent ?? motorcyclePercent,
      choices: choices.map((choice, i) => ({ weight: weightless ? 1 : weights[i], barred: barred.has(choice), turn: turnOf(choice),
        // the lanes to arrive in, each with the routes from it
        starts: [...Map.groupBy(choice.pairs, ([start]) => start).values()].map(pairs => pairs.map(([start, end]) => routeOf(start, end))) })),
      open: open.map((choice, i) => ({ choice: choices.indexOf(choice), weight: openWeightless ? 1 : openWeights[i] })), ...(standing && { standing }) });
    // Its own lanes first, then any lane after a stub where its vehicles are put.
    rows.push({ road: entry.label, lane_ids: [...new Set([...entry.lanes, ...starts].map(lane => lane.id))], vehicles_per_hour: Math.round(entry.vph),
      basis: entry.basis, source: entry.source, ...(entry.count && { count: entry.count }), ...(entry.turns && { turns_percent: entry.turns }),
      ...(notMade.length && { turns_not_made: notMade }),
      ...(explicitPercent === undefined && entry.motorcycle_percent !== undefined && { motorcycle_percent: Math.round(10 * entry.motorcycle_percent) / 10 }),
      ...(entry.vph > ENTRY_SATURATION_VPH * entry.lanes.length && { over_capacity: true }) });
  }
  return { drawn, buses, hour, summary: demandSummary(level, rows, { interior, unserved, atHour, heldInCounts }) };
}

/** The arrivals of one seed over `ticks` ticks (10 a second). */
export function drawDemand({ drawn: entries, buses, hour, summary }, { seed, ticks }) {
  const arrivals = [], replaced = new Set(), shortfalls = [];
  for (const { key, label, vph, motorcyclePercent, choices, open, standing } of entries) {
    // The second draw has its own stream: a trip that keeps its exit is the same trip with the ban and without.
    const random = stream(`${seed}:${key}`), again = stream(`${seed}:ban:${key}`), first = arrivals.length, turns = new Map();
    for (let seconds = 0;;) {
      seconds -= Math.log(1 - random()) * 3600 / vph;
      const tick = Math.max(1, Math.ceil(seconds * 10));
      if (tick > ticks) break;
      let choice = weighted(random, choices, row => row.weight);
      const { turn } = choice;
      if (choice.barred) choice = choices[weighted(again, open, row => row.weight).choice];
      const route = weighted(random, weighted(random, choice.starts, () => 1), () => 1);
      const type = random() * 100 < motorcyclePercent && route.motorcycle ? "motorcycle" : "car";
      const laneIds = type === "car" ? route.car : route.motorcycle;
      // It arrives already driving, so it enters at the speed it wants, or as fast as the road in front allows.
      arrivals.push({ tick, type, start_lane_id: laneIds[0], end_lane_id: laneIds.at(-1), desired_mps: route.desired_mps,
        entry_speed_mps: route.desired_mps, route_lane_ids: laneIds });
      // Under the turn counted, also where it was sent elsewhere: it stands for a counted bus of that turn.
      if (buses) turns.set(arrivals.at(-1), turn);
    }
    if (!standing) continue;
    const chance = stream(`${seed}:nobus:${key}`);
    for (const [turn, perHour] of Object.entries(standing)) {
      const cars = arrivals.slice(first).filter(arrival => arrival.type === "car" && turns.get(arrival) === turn);
      let wanted = Math.floor(perHour * ticks / 36000 + chance());
      for (; wanted > 0 && cars.length; wanted--) replaced.add(cars.splice(Math.floor(chance() * cars.length), 1)[0]);
      if (wanted > 0) shortfalls.push({ road: label, turn, vehicles: wanted });
    }
  }
  arrivals.sort((a, b) => a.tick - b.tick);
  // Numbered before any is taken out, so that a car keeps its name with the buses on and off.
  const numbered = arrivals.map((arrival, index) => [arrival, { id: `site-trip-${index + 1}`, ...arrival }]);
  if (!buses) return { arrivals: numbered.map(([, row]) => row), summary };
  const added = busArrivals(buses.routes, { hour, ticks, phase: key => stream(`${seed}:bus:${key}`)(), desiredMps: routeDesiredMps });
  const perHour = Math.round(10 * buses.routes.reduce((sum, route) => sum + route.per_hour[hour], 0)) / 10;
  const without = buses.left_out.map(route => `${route.name}（${route.go_back ? "返" : "去"}，${route.why}）`);
  return { arrivals: [...numbered.filter(([arrival]) => !replaced.has(arrival)).map(([, row]) => row), ...added].sort((a, b) => a.tick - b.tick),
    summary: { ...summary,
      buses: { mode: "timetable", hour, per_hour: perHour, routes: buses.routes.length, arrivals: added.length, cars_taken_out: replaced.size,
        stops: "not modelled", source: buses.source, licence: buses.licence, ...(shortfalls.length && { fewer_cars_than_counted_buses: shortfalls }),
        ...(without.length && { left_out: without }) },
      text: `${summary.text}公車：依 ${String(hour).padStart(2, "0")}:00 時刻表班距每小時約 ${perHour} 班（${buses.routes.length} 個路線方向，區內不停站），從統計車流扣回 ${
        replaced.size} 輛小客車。` } };
}

export function demandSummary(level, rows, { interior, unserved, atHour, heldInCounts = [] } = {}) {
  const counted = rows.filter(row => row.basis === "count");
  const names = list => [...new Set(list.map(row => SOURCES[row.source].short))].join("、");
  const total = rows.reduce((sum, row) => sum + row.vehicles_per_hour, 0);
  const assumed = rows.filter(row => row.basis === "class");
  const basis = [counted.length && `${counted.length} 個入口用交通量統計（${names(counted)}）`,
    assumed.length && `${assumed.length} 個入口沒有統計，依道路等級推定（${names(assumed)}的典型值）`].filter(Boolean).join("，");
  // Volume that has a road in but no way out of the area gets no vehicles: said, with the roads, not dropped in silence.
  const left = unserved?.length ? `另有 ${unserved.length} 個入口（${[...new Set(unserved.map(row => row.road))].join("、")}，每小時約 ${
    unserved.reduce((sum, row) => sum + row.vehicles_per_hour, 0)} 輛）在範圍內沒有通到出口的路線，沒有放車。` : "";
  const held = heldInCounts.length ? `沒有統計的入口中，會經過統計路口的車（每小時約 ${heldInCounts.reduce((sum, row) => sum + row.vehicles_per_hour, 0)
    } 輛）已算在統計裡，沒有另外加。` : "";
  const clock = atHour !== undefined ? `${String(atHour).padStart(2, "0")}:00` : null;
  const taken = clock ? `統計入口用 ${clock} 當小時的實際輛數，未換算，號誌時制取同一時段；沒有統計的入口仍按「${DEMAND_LEVELS[level].label}」推定。` : "";
  const shares = rows.map(row => row.motorcycle_percent).filter(value => value !== undefined);
  const moto = shares.length ? `${shares.length} 個統計入口的機車比例取自同一份統計的車種分類（${Math.round(Math.min(...shares))}% 至 ${
    Math.round(Math.max(...shares))}%）。` : "";
  return { level, hour: atHour ?? DEMAND_LEVELS[level].hour, warmup_s: DEMAND_WARMUP_S, vehicles_per_hour: total, entries: rows,
    sources: [...new Set(rows.map(row => row.source))].map(id => ({ id, ...SOURCES[id] })),
    text: `車流量（${clock ? `${clock} 統計時段` : DEMAND_LEVELS[level].label}）：每小時約 ${total} 輛進入；${basis || "此範圍沒有可進車的道路"}。${taken}${moto}${held}${left}`,
    ...(interior && { interior_dead_ends: interior }), ...(unserved?.length && { roads_without_exit: unserved }),
    ...(heldInCounts.length && { held_in_counts: heldInCounts }) };
}
