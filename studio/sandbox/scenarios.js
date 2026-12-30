// Built-in sandbox scenes. Each returns a protocol-1 map (plus sandbox lane extensions:
// opposite_lane_id, adjacent_left_id, adjacent_right_id, shoulder_right_m, passing_places, speed_limit_mps),
// signal programs, demand, pedestrian demand, static obstacles and scripted events.

export const COMMON_SETTINGS = [
  { key: "seed", label: "Random seed", type: "number", min: 0, max: 4294967295, step: 1, default: 7 },
  { key: "fidelity", label: "Behaviour", type: "select", default: "minimal",
    options: [["minimal", "Basic · instant response"], ["detailed", "Detailed · varied following gaps and reactions"]] },
  { key: "demandScale", label: "Demand multiplier", type: "range", min: 0.2, max: 3, step: 0.1, default: 1, unit: "×" },
  { key: "motorcycleShare", label: "Motorcycle share", type: "range", min: 0, max: 0.8, step: 0.05, default: 0.35, unit: "", percent: true },
  { key: "heavyShare", label: "Heavy vehicle share", type: "range", min: 0, max: 0.3, step: 0.01, default: 0.04, percent: true },
  // Studio default is "variant"; the engine itself treats an absent value as "class" (sandbox-run.mjs does the same for
  // old experiment records), so the default here only applies to what Studio and new designs record explicitly.
  { key: "vehicleDetail", label: "Vehicle variants", type: "select", default: "variant",
    options: [["variant", "Sample size and mass by model"], ["class", "One size per vehicle type"]] },
  { key: "pedestrianScale", label: "Pedestrian multiplier", type: "range", min: 0, max: 3, step: 0.1, default: 1, unit: "×" },
  // Automatic flaggers (G19, spec §4.6): applied when the world is built; "flagger" in older scenes means the same.
  { key: "trafficControl", label: "Automatic flaggers", type: "select", default: "none",
    options: [["none", "Manual traffic control only"], ["flagger", "Assign flaggers at blocked lanes"]] },
  { key: "clearTime", label: "Clearance time", type: "range", min: 5, max: 120, step: 5, default: 40, unit: " s" },
  { key: "aggressiveShare", label: "Aggressive drivers", type: "range", min: 0, max: 1, step: 0.05, default: 0.15, percent: true, detailed: true },
  { key: "reaction", label: "Reaction time", type: "range", min: 0, max: 1.6, step: 0.1, default: 0.9, unit: " s", detailed: true },
  { key: "distractionRate", label: "Distraction rate", type: "range", min: 0, max: 3, step: 0.1, default: 0.3, unit: " /min", detailed: true },
  { key: "redRunner", label: "Red light violations", type: "range", min: 0, max: 0.3, step: 0.01, default: 0.02, percent: true, detailed: true },
  // Physics and weather (../../physics): impacts with crush damage, wrecks sliding on tyres, road friction and visibility.
  { key: "physics", label: "Physics", type: "select", default: "full",
    options: [["full", "Full · impact, crush, tyre slip and weather"], ["basic", "Basic · normal impulse"]] },
  { key: "weather", label: "Weather", type: "select", default: "clear",
    options: [["clear", "Clear"], ["cloudy", "Overcast"], ["rain", "Rain (6 mm/h)"], ["heavy_rain", "Heavy rain (40 mm/h)"], ["fog", "Dense fog (120 m)"],
      ["snow", "Snow"], ["ice", "Ice"]] },
  { key: "weatherChange", label: "Weather changes", type: "select", default: "steady",
    options: [["steady", "Steady"], ["onset", "Start at 60 s"], ["clearing", "Clear after 120 s"]] },
  { key: "windSpeed", label: "Crosswind", type: "range", min: 0, max: 25, step: 1, default: 0, unit: " m/s" },
  { key: "timeOfDay", label: "Time of day", type: "range", min: 0, max: 24, step: 0.5, default: 13, unit: " h" },
];

// Weather model options (physics/weather.js) from sandbox settings.
export function weatherOptions(settings) {
  const condition = settings.weather ?? "clear";
  const wind = { wind_mps: settings.windSpeed ?? 0, wind_from_rad: settings.windFrom ?? Math.PI / 2 };
  const base = { condition, time_of_day_h: settings.timeOfDay ?? 13, ...wind };
  if (settings.weatherChange === "onset" && condition !== "clear") {
    return { ...base, timeline: [{ t: 0, condition: "cloudy" }, { t: 60, condition: "cloudy" }, { t: 180, condition }] };
  }
  if (settings.weatherChange === "clearing" && condition !== "clear") {
    return { ...base, timeline: [{ t: 0, condition }, { t: 120, condition }, { t: 240, condition: "clear" }] };
  }
  return base;
}

// --- geometry helpers -----------------------------------------------------------------------------

function offsetLine(points, offset) {
  return points.map((point, i) => {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    const yaw = Math.atan2(next[1] - prev[1], next[0] - prev[0]);
    return [point[0] - Math.sin(yaw) * offset, point[1] + Math.cos(yaw) * offset, point[2] ?? 0];
  });
}

function boundaries(center, width) {
  return { left_boundary_m: offsetLine(center, width / 2), right_boundary_m: offsetLine(center, -width / 2) };
}

function bezier(a, c, b, count = 14) {
  return Array.from({ length: count }, (_, i) => {
    const t = i / (count - 1);
    const u = 1 - t;
    return [u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1], 0];
  });
}

function lineIntersection(p, d, q, e) {
  const denominator = d[0] * e[1] - d[1] * e[0];
  if (Math.abs(denominator) < 1e-9) return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const t = ((q[0] - p[0]) * e[1] - (q[1] - p[1]) * e[0]) / denominator;
  return [p[0] + d[0] * t, p[1] + d[1] * t];
}

function arcLengths(points) {
  const out = [0];
  for (let i = 1; i < points.length; i++) out.push(out[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  return out;
}

function slice(points, from, to) {
  const cum = arcLengths(points);
  return points.filter((_, i) => cum[i] >= from - 1e-6 && cum[i] <= to + 1e-6);
}

function bayPolygon(center, laneWidth, place, side = -1) {
  const cum = arcLengths(center);
  const edge = offsetLine(center, side * laneWidth / 2);
  const inner = [];
  const outer = [];
  for (let i = 0; i < center.length; i++) {
    if (cum[i] < place.s_from_m || cum[i] > place.s_to_m) continue;
    const ramp = Math.min(1, Math.min(cum[i] - place.s_from_m, place.s_to_m - cum[i], 4) / 4);
    const yaw = Math.atan2(center[Math.min(center.length - 1, i + 1)][1] - center[Math.max(0, i - 1)][1],
      center[Math.min(center.length - 1, i + 1)][0] - center[Math.max(0, i - 1)][0]);
    const extra = side * place.extra_width_m * ramp;
    inner.push(edge[i]);
    outer.push([edge[i][0] - Math.sin(yaw) * extra, edge[i][1] + Math.cos(yaw) * extra, edge[i][2]]);
  }
  return [...inner, ...outer.reverse()];
}

// --- 1. signalized four-way junction ----------------------------------------------------------------

// Sources for the junction geometry and signals:
//   U = 市區道路及附屬工程設計規範 (內政部, 民國115年4月23日修正),
//       https://www.nlma.gov.tw/uploads/files/809e1715f07b881d5ab3f282d4f4b8ec.pdf
//   H = 公路路線設計規範 (交通部, 民國115年7月, 行政院公報 第032卷第137期), read via
//       https://www.rootlaw.com.tw/Attach/L-Doc/A040110050012900-1150728-1000-001.pdf
//   R = 道路交通標誌標線號誌設置規則 (K0040014, as amended 2026-03-11),
//       https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040014&flno=<article>
//
// Lane width. A single lane per direction is a mixed lane (cars and motorcycles, no slow lane): U §2.2.3 puts the
// outermost mixed lane at no less than §2.2.1 (3.0 m on major and minor roads) and 不宜大於 4.5 m; 4.5 m, the upper
// bound, keeps the most room for motorcycles beside cars (the value inside the range is a choice; was 5 m).
const MIXED_LANE_WIDTH_M = 4.5;
// Two or more lanes, and the left-turn lane: 3.5 m. U §2.2.1 asks ≥ 3.0 m; H §2.2 Table 2.2.1 gives 3.00-3.50 m for
// Vd ≤ 50 km/h; the kerb lane stays within U §2.2.3 (3.0-4.5 m); U §4.2.6 ¶1(1) puts a turn lane 宜 at the through
// lane's width and ≥ 2.7 m. The value inside the range is a choice (the upper end).
const MULTI_LANE_WIDTH_M = 3.5;
// Speed limit 50 km/h, stored exactly (R §231 bands are in km/h; 13.9 m/s was 50.04 km/h).
const SPEED_LIMIT_MPS = 50 / 3.6;
// Cross-section along an approach, from the crossing street's pavement edge outward:
//   R §185 ¶2: the crosswalk 3-5 m from the cross-street pavement edge (as a principle): 3.5 m, the earlier value.
//   Crosswalk depth 3 m: R §185 ¶1 bar length 2-8 m (CROSSWALK_WIDTH_M in the renderer).
//   R §170 ¶2: 2-3 m clear between stop line and crosswalk (≥ 1 m): 2 m. R §170 ¶5: the line is 0.30-0.40 m and is
//   drawn 0.40 m about line_m, so its centre is 0.20 m further out.
const CROSSWALK_SETBACK_M = 3.5;
const CROSSWALK_DEPTH_M = 3;
const STOP_CLEAR_M = 2;
const STOP_LINE_HALF_M = 0.20;
// Signals, R §231: yellow 3 s at a limit ≤ 50 km/h (¶1(1)); all-red ≥ 1 s (¶1(2)) kept at 2 s, which is at least the
// (P+L)/2V minimum of the 宜 formula for the default (P = 21.2 m stop line to far crosswalk, L = 6 m, V = 13.9 m/s:
// 0.98 s) and the (P+L)/V principle (1.96 s). Wider approaches lengthen P: at 3 lanes plus the left-turn lane the
// principle is 3.3 s and 2 s sits between it and the 1.7 s minimum (derived check, not changed). With the clearance
// below, the shortest green is MIN_WALK_S + 9 s and the shortest cycle 36 s, inside R §233 ¶1(2) (30-200 s, 原則).
// Pedestrian clearance (¶1(5)): flashing green for dw / v with v = 1.0 m/s in general, dw the crossing width (kerb to
// kerb). The walk interval (green + clearance) ends with the parallel vehicle green (a choice; the regulation does not
// place it), its green is at least MIN_WALK_S (the earlier value, assumed), and a vehicle green too short for both is
// lengthened to fit them.
const YELLOW_S = 3;
const ALL_RED_S = 2;
const WALK_SPEED_MPS = 1.0;
const MIN_WALK_S = 4;
// R §221: at least one vehicle head far-side left, ≥ 10 m beyond the near stop line; post-mounted, one on each far
// side. Posts stand 0.9 m beyond the kerb lines, like the near-side post the renderer places (offset assumed).
const POST_OFFSET_M = 0.9;
// Length of the solid no-lane-change section (禁止變換車道線, 道路交通標誌標線號誌設置規則 §167:
// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040014&flno=167) before the stop line: assumed (needs
// source). §167 places the line "Approaching junction" but gives no length.
const SOLID_BEFORE_STOP_M = 30;

const junction = {
  id: "junction", label: "Signalised intersection", summary: "Change green times, turning demand and pedestrian crossings at a four-way junction.",
  settings: [
    { key: "greenNS", label: "North–south green", type: "range", min: 8, max: 45, step: 1, default: 22, unit: " s" },
    { key: "greenEW", label: "East–west green", type: "range", min: 8, max: 45, step: 1, default: 18, unit: " s" },
    { key: "approachRate", label: "Flow per approach", type: "range", min: 60, max: 900, step: 20, default: 380, unit: " veh/h" },
    { key: "turnShare", label: "Turning share", type: "range", min: 0, max: 0.8, step: 0.05, default: 0.35, percent: true },
    { key: "lanesPerApproach", label: "Lanes per direction", type: "range", min: 1, max: 3, step: 1, default: 1, unit: " lanes" },
    { key: "leftTurnLane", label: "Left-turn lane", type: "select", default: "off",
      options: [["off", "Use the inside lane"], ["on", "Dedicated inside lane"]] },
    // Markings are drawn only: the sandbox has no lane-change model, so no driver reads them.
    { key: "laneDivider", label: "Lane markings", type: "select", default: "lane_dashed",
      options: [["lane_dashed", "Dashed white"], ["lane_double_solid", "Double solid white"], ["none", "None"]] },
    { key: "solidBeforeStop", label: "No lane changes before stop line", type: "range", min: 0, max: 60, step: 5, default: SOLID_BEFORE_STOP_M, unit: " m" },
    { key: "centreLine", label: "Centre line", type: "select", default: "centre_double",
      options: [["centre_double", "Double solid yellow"], ["centre_solid", "Solid yellow"], ["centre_dashed", "Dashed yellow"], ["none", "None"]] },
    { key: "stopLineMarking", label: "Stop lines", type: "select", default: "on", options: [["on", "Draw"], ["off", "Hide markings but retain signals"]] },
    { key: "crosswalkMarking", label: "Crosswalks", type: "select", default: "on", options: [["on", "Draw"], ["off", "Hide markings but retain crossing paths"]] },
  ],
  defaults: { motorcycleShare: 0.4 },
  create(settings) {
    const throughCount = Math.max(1, Math.min(3, Math.round(Number(settings.lanesPerApproach ?? 1))));
    const bay = settings.leftTurnLane === "on";
    const multi = throughCount > 1 || bay;
    const throughWidth = throughCount === 1 ? MIXED_LANE_WIDTH_M : MULTI_LANE_WIDTH_M;
    const bayWidth = bay ? MULTI_LANE_WIDTH_M : 0;
    const inWidth = bayWidth + throughCount * throughWidth;
    const outWidth = throughCount * throughWidth;
    // Stop line position from the junction centre: the crossing street's wider side, then the crosswalk setback,
    // the crosswalk, the clear distance and half the line (13.2 m for the 4.5 m default).
    const reach = Math.max(inWidth, outWidth);
    const STOP = reach + CROSSWALK_SETBACK_M + CROSSWALK_DEPTH_M + STOP_CLEAR_M + STOP_LINE_HALF_M;
    const crossNear = -STOP + STOP_LINE_HALF_M + STOP_CLEAR_M;
    const crossFar = crossNear + CROSSWALK_DEPTH_M;
    const IN = 120;
    const OUT = 100;
    const directions = [["north", 0, 1, "ns"], ["south", 0, -1, "ns"], ["east", 1, 0, "ew"], ["west", -1, 0, "ew"]];
    const frame = (dx, dy) => (along, lateral) => [dx * along + dy * lateral, dy * along - dx * lateral, 0];
    const map = { lanes: [], movements: [], stop_lines: [], signal_groups: [], crosswalks: [] };
    const names = Object.fromEntries(directions.map(([name, dx, dy]) => [`${dx},${dy}`, name]));
    // Lanes of each approach, left (centre line) to right (kerb). Lateral offsets are measured right of the centre line.
    const incomingOf = {};
    const outgoingOf = {};
    const lane = (id, center, width) => ({ id, centerline_m: center, width_m: width, road_class: "town", successors: [],
      allowed_types: ["car", "motorcycle", "heavy_vehicle"], shoulder_right_m: 0, speed_limit_mps: SPEED_LIMIT_MPS, ...boundaries(center, width) });
    const link = lanes => lanes.forEach((item, i) => {
      if (i > 0) item.adjacent_left_id = lanes[i - 1].id;
      if (i < lanes.length - 1) item.adjacent_right_id = lanes[i + 1].id;
    });
    for (const [name, dx, dy] of directions) {
      const point = frame(dx, dy);
      const specs = [...(bay ? [["bay", 0, bayWidth]] : []),
        ...Array.from({ length: throughCount }, (_, k) => [String(k + 1), bayWidth + k * throughWidth, throughWidth])];
      const incoming = specs.map(([tag, left, width]) => {
        const item = lane(multi ? `${name}-in-${tag}` : `${name}-in`, [point(-IN, left + width / 2), point(-STOP, left + width / 2)], width);
        item.tag = tag;
        item.offset = left;
        return item;
      });
      const outgoing = Array.from({ length: throughCount }, (_, k) =>
        lane(multi ? `${name}-out-${k + 1}` : `${name}-out`, [point(STOP, k * throughWidth + throughWidth / 2), point(OUT, k * throughWidth + throughWidth / 2)], throughWidth));
      if (multi) {
        link(incoming);
        link(outgoing);
      }
      incomingOf[name] = incoming;
      outgoingOf[name] = outgoing;
      for (const item of incoming) {
        map.lanes.push(item);
        map.stop_lines.push({ id: multi ? `stop-${name}-${item.tag}` : `stop-${name}`, lane_id: item.id,
          line_m: [point(-STOP, item.offset + 0.1), point(-STOP, item.offset + item.width_m)] });
      }
      map.lanes.push(...outgoing);
      map.crosswalks.push({
        id: `cross-${name}`, signal_group_id: dx === 0 ? "walk-ew" : "walk-ns",
        polygon_m: [point(crossNear, -outWidth - 1.5), point(crossNear, inWidth + 1.5), point(crossFar, inWidth + 1.5), point(crossFar, -outWidth - 1.5)],
      });
    }
    // Through from every through lane into the matching outgoing lane, right from the kerb lane into the kerb lane,
    // left from the leftmost lane (the left-turn lane when there is one) into the leftmost lane. Left turns are
    // permissive: they share the approach's signal group and yield through the computed conflicts.
    const permitted = {};
    for (const [name, dx, dy] of directions) {
      const incoming = incomingOf[name];
      const through = incoming.filter(item => item.tag !== "bay");
      const routes = (permitted[name] = { through: [], right: [], left: [] });
      for (const item of incoming) {
        for (const [turn, tx, ty] of [["through", dx, dy], ["right", dy, -dx], ["left", -dy, dx]]) {
          const targets = outgoingOf[names[`${tx},${ty}`]];
          let out;
          if (turn === "through" && item.tag !== "bay") out = targets[through.indexOf(item)];
          if (turn === "right" && item === incoming.at(-1)) out = targets.at(-1);
          if (turn === "left" && item === incoming[0]) out = targets[0];
          if (!out) continue;
          item.successors.push(out.id);
          const a = item.centerline_m.at(-1);
          const b = out.centerline_m[0];
          const path = turn === "through" ? [a, b] : bezier(a, lineIntersection(a, [dx, dy], b, [tx, ty]), b);
          map.movements.push({ id: multi ? `${name}-${turn}-${item.tag}` : `${name}-${turn}`, incoming_lane_id: item.id, outgoing_lane_id: out.id, path_m: path });
          routes[turn].push([item.id, out.id]);
        }
      }
    }
    // Paint (lane left_marking, stop line / crosswalk painted): visual only, read by the renderer and nobody else.
    // Left as derived (absent) where the derived marking already matches, so the default map stays as it was.
    const divider = settings.laneDivider ?? "lane_dashed";
    const solid = Math.max(0, Number(settings.solidBeforeStop ?? SOLID_BEFORE_STOP_M));
    const centre = settings.centreLine ?? "centre_double";
    for (const name of Object.keys(incomingOf)) {
      for (const item of incomingOf[name]) {
        if (!item.adjacent_left_id) {
          if (centre !== "centre_double") item.left_marking = centre;
          continue;
        }
        const total = arcLengths(item.centerline_m).at(-1);
        if (divider !== "lane_dashed") item.left_marking = divider;
        else if (solid > 0) {
          const from = Math.max(0, total - solid);
          item.left_marking = [...(from > 0 ? [{ style: "lane_dashed", from_m: 0, to_m: from }] : []), { style: "lane_double_solid", from_m: from, to_m: total }];
        }
      }
      for (const item of outgoingOf[name]) {
        if (!item.adjacent_left_id) { if (centre !== "centre_double") item.left_marking = centre; }
        else if (divider !== "lane_dashed") item.left_marking = divider;
      }
      for (const item of incomingOf[name]) { delete item.tag; delete item.offset; }
    }
    // With a left-turn lane the through paths shift one lane across the box (the arm is one lane wider inbound than
    // outbound), and the movement strips leave slivers and a hole in the middle: pave each arm up to the centre.
    // Drawn only (sandbox extension read by the renderer).
    if (bay) {
      map.paved_areas = directions.map(([name, dx, dy]) => {
        const point = frame(dx, dy);
        return { id: `paving-${name}`, polygon_m: [point(-STOP, -outWidth), point(-STOP, inWidth), point(0, inWidth), point(0, -outWidth)] };
      });
    }
    // Far-side vehicle heads (R §221): for each approach, one post past the crossing street on each side, facing the
    // approach. Drawn only (sandbox extension read by the renderer); the near-side head stays at the kerb stop line.
    map.signal_heads = directions.flatMap(([name, dx, dy, group]) => {
      const point = frame(dx, dy);
      const yaw = Math.atan2(dy, dx);
      const far = reach + POST_OFFSET_M;
      return [["left", -inWidth - POST_OFFSET_M], ["right", outWidth + POST_OFFSET_M]].map(([side, lateral]) =>
        ({ id: `far-${name}-${side}`, signal_group_id: group, position_m: point(far, lateral), yaw_rad: yaw }));
    });
    if (settings.stopLineMarking === "off") for (const stop of map.stop_lines) stop.painted = false;
    if (settings.crosswalkMarking === "off") for (const crossing of map.crosswalks) crossing.painted = false;
    const nsMovements = map.movements.filter(item => item.id.startsWith("north") || item.id.startsWith("south")).map(item => item.id);
    const ewMovements = map.movements.filter(item => item.id.startsWith("east") || item.id.startsWith("west")).map(item => item.id);
    const stopIds = group => map.stop_lines.filter(stop => directions.find(([name]) => stop.lane_id.startsWith(`${name}-`))[3] === group).map(stop => stop.id);
    map.signal_groups.push(
      { id: "ns", stop_line_ids: stopIds("ns"), movement_ids: nsMovements },
      { id: "ew", stop_line_ids: stopIds("ew"), movement_ids: ewMovements },
      { id: "walk-ns", stop_line_ids: [], movement_ids: [] },
      { id: "walk-ew", stop_line_ids: [], movement_ids: [] },
    );
    // Every crosswalk spans the same kerb-to-kerb width (one approach's lanes plus the opposite outgoing lanes).
    const clearance = (inWidth + outWidth) / WALK_SPEED_MPS;
    const g1 = Math.max(settings.greenNS, MIN_WALK_S + clearance);
    const g2 = Math.max(settings.greenEW, MIN_WALK_S + clearance);
    const between = YELLOW_S + ALL_RED_S;
    const total = g1 + between + g2 + between;
    // The engine's walk groups use "yellow" for the clearance interval: no new starts, those on the crossing finish.
    const signals = {
      ns: { cycle: [["green", g1], ["yellow", YELLOW_S], ["red", total - g1 - YELLOW_S]] },
      ew: { cycle: [["red", g1 + between], ["green", g2], ["yellow", YELLOW_S], ["red", ALL_RED_S]] },
      "walk-ns": { cycle: [["green", g1 - clearance], ["yellow", clearance], ["red", total - g1]] },
      "walk-ew": { cycle: [["red", g1 + between], ["green", g2 - clearance], ["yellow", clearance], ["red", between]] },
    };
    // Demand: each approach lists every permitted (incoming lane, outgoing lane) route. The engine draws one uniformly
    // per arrival and the vehicle keeps that lane (lane choice at spawn, uniform among permitted lanes — heuristic,
    // no lane changing). While an arrival waits for room at the entry the engine redraws the route every tick, so
    // under a backed-up entry the realised split leans toward lanes with room. Each movement's copies are scaled by
    // the lanes that carry the other movements so the
    // through/turn shares stay those of the single-lane scene; one lane reproduces the original list and order.
    const turns = settings.turnShare;
    const demand = directions.map(([name, dx]) => {
      const { through, right, left } = permitted[name];
      const options = [];
      const throughWeight = Math.round((1 - turns) * 20);
      const turnWeight = Math.round(turns * 10);
      for (let i = 0; i < throughWeight; i++) options.push(...through);
      for (let i = 0; i < turnWeight * through.length; i++) options.push(...right, ...left);
      return { prefix: name, route: options.length ? options : through, rate_vph: settings.approachRate * (dx === 0 ? 1.1 : 0.9) };
    });
    const pedestrians = directions.map(([name]) => ({ crosswalk_id: `cross-${name}`, rate_ph: 140, width_m: 3 }));
    return {
      manifest: { scenario_id: "studio-junction", site_id: "studio-synthetic" },
      map, signals, demand, pedestrians,
    };
  },
};

// --- 2. narrow two-way mountain road ------------------------------------------------------------------

const narrow = {
  id: "narrow", label: "Mountain pass", summary: "Watch opposing traffic negotiate a one-lane bridge and passing bays.",
  settings: [
    { key: "roadWidth", label: "Road width", type: "range", min: 3.6, max: 7, step: 0.1, default: 4.6, unit: " m" },
    { key: "bridgeWidth", label: "Bridge width", type: "range", min: 3.0, max: 7, step: 0.1, default: 3.4, unit: " m" },
    { key: "bays", label: "Passing bays", type: "range", min: 0, max: 5, step: 1, default: 3, unit: " bays" },
    { key: "grade", label: "Grade", type: "range", min: 0, max: 0.08, step: 0.005, default: 0.025, percent: true },
    { key: "rate", label: "Flow per approach", type: "range", min: 30, max: 400, step: 10, default: 150, unit: " veh/h" },
  ],
  defaults: { motorcycleShare: 0.25, heavyShare: 0.08, pedestrianScale: 0 },
  create(settings) {
    const LENGTH = 560;
    const BRIDGE = [250, 300];
    const road = [];
    for (let t = 0; t <= LENGTH; t += 4) {
      const y = 22 * Math.sin(t / 75) + 7 * Math.sin(t / 27);
      const lift = t >= BRIDGE[0] - 15 && t <= BRIDGE[1] + 15 ? 3.5 * Math.sin(Math.PI * (t - BRIDGE[0] + 15) / (BRIDGE[1] - BRIDGE[0] + 30)) : 0;
      road.push([t - LENGTH / 2, y, settings.grade * t + lift]);
    }
    const cum = arcLengths(road);
    const total = cum.at(-1);
    const sOf = t => cum[Math.round(t / 4)];
    const bridgeFrom = sOf(BRIDGE[0]);
    const bridgeTo = sOf(BRIDGE[1]);
    const laneWidth = settings.roadWidth / 2 - 0.2;
    const bridgeLane = settings.bridgeWidth / 2 - 0.1;
    const segments = [["a", 0, bridgeFrom, laneWidth, "mountain"], ["b", bridgeFrom, bridgeTo, bridgeLane, "bridge"], ["c", bridgeTo, total, laneWidth, "mountain"]];
    const map = { lanes: [], movements: [], stop_lines: [], signal_groups: [], passing_places: [] };
    for (const [key, from, to, width, roadClass] of segments) {
      const piece = slice(road, from, to);
      // Taper bridge lanes so lane centerlines stay continuous.
      const offsets = piece.map((_, i) => {
        if (roadClass !== "bridge") return width / 2;
        const along = arcLengths(piece)[i];
        const span = arcLengths(piece).at(-1);
        const ramp = Math.min(along, span - along, 8) / 8;
        return laneWidth / 2 + (width / 2 - laneWidth / 2) * Math.min(1, ramp);
      });
      const east = piece.map((point, i) => offsetLine(piece, -offsets[i])[i]);
      const west = piece.map((point, i) => offsetLine(piece, offsets[i])[i]).reverse();
      const shoulder = roadClass === "bridge" ? 0.1 : 0.2;
      map.lanes.push({ id: `east-${key}`, centerline_m: east, width_m: width, road_class: roadClass, successors: [],
        opposite_lane_id: `west-${key}`, shoulder_right_m: shoulder, speed_limit_mps: roadClass === "bridge" ? 8.3 : 11.1,
        allowed_types: ["car", "motorcycle", "heavy_vehicle"], passing_places: [] });
      map.lanes.push({ id: `west-${key}`, centerline_m: west, width_m: width, road_class: roadClass, successors: [],
        opposite_lane_id: `east-${key}`, shoulder_right_m: shoulder, speed_limit_mps: roadClass === "bridge" ? 8.3 : 11.1,
        allowed_types: ["car", "motorcycle", "heavy_vehicle"], passing_places: [] });
    }
    const chain = (prefix, keys) => keys.forEach((key, i) => {
      if (i < keys.length - 1) map.lanes.find(lane => lane.id === `${prefix}-${key}`).successors.push(`${prefix}-${keys[i + 1]}`);
    });
    chain("east", ["a", "b", "c"]);
    chain("west", ["c", "b", "a"]);
    // Passing places alternate sides, away from the bridge.
    const count = settings.bays;
    const candidates = [70, 400, 170, 470, 120].slice(0, count);
    candidates.forEach((t, index) => {
      const eastSide = index % 2 === 0;
      const lane = map.lanes.find(item => item.id === (eastSide ? (sOf(t) < bridgeFrom ? "east-a" : "east-c") : (sOf(t) < bridgeFrom ? "west-a" : "west-c")));
      const laneCum = arcLengths(lane.centerline_m);
      // Position along this lane.
      let local;
      if (eastSide) local = sOf(t) - (lane.id.endsWith("a") ? 0 : bridgeTo);
      else {
        const sWest = total - sOf(t);
        local = sWest - (lane.id.endsWith("c") ? 0 : total - bridgeFrom);
      }
      const place = { s_from_m: Math.max(2, local - 14), s_to_m: Math.min(laneCum.at(-1) - 2, local + 14), extra_width_m: 2.6 };
      lane.passing_places.push(place);
      map.passing_places.push({ id: `bay-${index + 1}`, lane_id: lane.id, polygon_m: bayPolygon(lane.centerline_m, lane.width_m, place) });
    });
    return {
      manifest: { scenario_id: "studio-narrow-road", site_id: "studio-synthetic" },
      map, signals: {},
      demand: [
        { prefix: "east", route: ["east-a", "east-b", "east-c"], rate_vph: settings.rate, min_headway_s: 4 },
        { prefix: "west", route: ["west-c", "west-b", "west-a"], rate_vph: settings.rate, min_headway_s: 4 },
      ],
    };
  },
};

// --- 3. double-parked truck and roadworks on a two-way street --------------------------------------

const obstacle = {
  id: "obstacle", label: "Blocked lane", summary: "A parked lorry and cones obstruct a two-way street. Watch drivers find a gap.",
  settings: [
    { key: "laneWidth", label: "Lane width", type: "range", min: 2.8, max: 4.2, step: 0.1, default: 3.4, unit: " m" },
    { key: "intrusion", label: "Blocked width", type: "range", min: 0.4, max: 2.6, step: 0.1, default: 1.6, unit: " m" },
    { key: "eastRate", label: "Eastbound demand", type: "range", min: 60, max: 900, step: 20, default: 420, unit: " veh/h" },
    { key: "westRate", label: "Westbound demand", type: "range", min: 0, max: 900, step: 20, default: 360, unit: " veh/h" },
    { key: "truckStay", label: "Parking duration", type: "range", min: 0, max: 600, step: 10, default: 0, unit: " s (0 keeps the vehicle parked)" },
  ],
  defaults: { motorcycleShare: 0.35, pedestrianScale: 0 },
  create(settings) {
    const LENGTH = 380;
    const w = settings.laneWidth;
    const shoulder = 0.8;
    const centerEast = [[-LENGTH / 2, -w / 2, 0], [LENGTH / 2, -w / 2, 0]];
    const centerWest = [[LENGTH / 2, w / 2, 0], [-LENGTH / 2, w / 2, 0]];
    const lane = (id, centerline, opposite) => ({
      id, centerline_m: centerline, width_m: w, road_class: "town", successors: [], opposite_lane_id: opposite,
      shoulder_right_m: shoulder, speed_limit_mps: 13.9, allowed_types: ["car", "motorcycle", "heavy_vehicle"],
      left_boundary_m: offsetLine(centerline, w / 2), right_boundary_m: offsetLine(centerline, -w / 2 - shoulder),
    });
    const map = { lanes: [lane("east", centerEast, "west"), lane("west", centerWest, "east")], movements: [], stop_lines: [], signal_groups: [],
      roadside_stops: [] };
    const truckOffset = -(w / 2 + shoulder) + 2.5 / 2 + (settings.intrusion - shoulder);
    const statics = [
      { id: "illegal-truck", type: "heavy_vehicle", lane_id: "east", s_m: 170, lateral_offset_m: Math.min(0, truckOffset), length_m: 8.5, width_m: 2.5,
        height_m: 3.2, kind: "illegal-stop", clear_after_s: settings.truckStay > 0 ? settings.truckStay : null },
      ...[0, 1, 2, 3].map(i => ({ id: `cone-${i + 1}`, type: "obstacle", lane_id: "west", s_m: 120 + i * 2.2,
        lateral_offset_m: -w / 2 + 0.4 + i * 0.35, length_m: 0.45, width_m: 0.45, height_m: 0.75, kind: "roadworks" })),
      { id: "roadworks-barrier", type: "obstacle", lane_id: "west", s_m: 131, lateral_offset_m: -w / 2 + 1.3, length_m: 6, width_m: 1.4,
        height_m: 1.0, kind: "roadworks" },
    ];
    map.roadside_stops.push({ id: "illegal-truck", lane_id: "east", s_m: 170, lateral_offset_m: Math.min(0, truckOffset), kind: "illegal-stop", length_m: 9, width_m: 2.7 });
    return {
      manifest: { scenario_id: "studio-roadside-obstacle", site_id: "studio-synthetic" },
      map, signals: {}, statics,
      demand: [
        { prefix: "east", route: ["east"], rate_vph: settings.eastRate },
        { prefix: "west", route: ["west"], rate_vph: settings.westRate },
      ],
    };
  },
};

// --- 4. rear-end crash on a two-lane arterial ------------------------------------------------------

const crash = {
  id: "crash", label: "Rear-end crash", summary: "A sudden stop and a distracted driver test how approaching traffic responds.",
  settings: [
    { key: "rate", label: "Total demand", type: "range", min: 300, max: 2600, step: 50, default: 1500, unit: " veh/h" },
    { key: "brakeTime", label: "Braking time", type: "range", min: 8, max: 180, step: 1, default: 30, unit: " s" },
    { key: "distractFollower", label: "Following driver distraction", type: "range", min: 0, max: 3, step: 0.1, default: 2.2, unit: " s" },
  ],
  defaults: { fidelity: "detailed", reaction: 1.0, distractionRate: 0.4, aggressiveShare: 0.3, motorcycleShare: 0.25, pedestrianScale: 0 },
  create(settings) {
    const LENGTH = 720;
    const w = 3.5;
    const right = [[-LENGTH / 2, -w / 2, 0], [LENGTH / 2, -w / 2, 0]];
    const left = [[-LENGTH / 2, w / 2, 0], [LENGTH / 2, w / 2, 0]];
    const lane = (id, centerline, extra) => ({ id, centerline_m: centerline, width_m: w, road_class: "freeway", successors: [],
      speed_limit_mps: 16.7, allowed_types: ["car", "motorcycle", "heavy_vehicle"], shoulder_right_m: 0.6, ...extra,
      ...boundaries(centerline, w) });
    const map = { lanes: [lane("right", right, { adjacent_left_id: "left" }), lane("left", left, { adjacent_right_id: "right", shoulder_right_m: 0 })],
      movements: [], stop_lines: [], signal_groups: [] };
    return {
      manifest: { scenario_id: "studio-rear-end", site_id: "studio-synthetic" },
      map, signals: {},
      demand: [
        { prefix: "r", route: ["right"], rate_vph: settings.rate * 0.55, min_headway_s: 0.9 },
        { prefix: "l", route: ["left"], rate_vph: settings.rate * 0.45, min_headway_s: 0.9 },
      ],
      scripts: [{ time: settings.brakeTime, type: "sudden_brake", lane_id: "right", near_s: 360, decel: 7.5, hold: 5,
        distract_follower: settings.distractFollower }],
    };
  },
};

// --- 5. run the sandbox on any loaded protocol-1 map ------------------------------------------------

export function sceneScenario(scene) {
  return {
    id: "scene", label: `沙盒：${scene.manifest?.scenario_id ?? "Loaded map"}`, summary: "Use the current core scene in the sandbox.",
    settings: [{ key: "entryRate", label: "Flow per entry", type: "range", min: 30, max: 900, step: 10, default: 240, unit: " veh/h" }],
    defaults: { pedestrianScale: 1 },
    create(settings, rng) {
      const map = structuredClone(scene.map);
      const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
      const predecessors = new Set(map.lanes.flatMap(lane => lane.successors ?? []));
      for (const movement of map.movements ?? []) {
        predecessors.add(movement.outgoing_lane_id);
        const lane = lanes.get(movement.incoming_lane_id);
        if (lane && !(lane.successors ?? []).includes(movement.outgoing_lane_id)) (lane.successors ??= []).push(movement.outgoing_lane_id);
      }
      const entries = map.lanes.filter(lane => !predecessors.has(lane.id) && lane.centerline_m?.length >= 2 &&
        (lane.allowed_types ?? ["car"]).some(type => type !== "pedestrian"));
      const routesFrom = (start, limit = 40) => {
        const routes = [];
        const walk = (path, depth) => {
          const lane = lanes.get(path.at(-1));
          const next = (lane?.successors ?? []).filter(id => lanes.has(id) && !path.includes(id));
          if (!next.length || depth > 12) { routes.push(path); return; }
          for (const id of next) {
            if (routes.length >= limit) return;
            walk([...path, id], depth + 1);
          }
        };
        walk([start], 0);
        return routes;
      };
      const demand = entries.map(lane => ({ prefix: lane.id, route: routesFrom(lane.id), rate_vph: settings.entryRate }));
      const signals = {};
      const groups = map.signal_groups ?? [];
      groups.forEach((group, index) => {
        const phase = 24;
        const cycle = Math.max(2, groups.length) * (phase + 5);
        signals[group.id] = { cycle: [["green", phase], ["yellow", 3], ["red", cycle - phase - 3]], offset: -index * (phase + 5) };
      });
      const pedestrians = (map.crosswalks ?? []).map(crossing => ({ crosswalk_id: crossing.id, rate_ph: 100 }));
      void rng;
      return { manifest: { scenario_id: `sandbox-${scene.manifest?.scenario_id ?? "scene"}`, site_id: scene.manifest?.site_id ?? "loaded" },
        map, signals, demand, pedestrians };
    },
  };
}

export const SCENARIOS = [junction, narrow, obstacle, crash];

export function settingsFor(scenario, overrides = {}) {
  const values = {};
  for (const field of [...COMMON_SETTINGS, ...scenario.settings]) values[field.key] = field.default;
  return { ...values, ...(scenario.defaults ?? {}), ...overrides };
}
