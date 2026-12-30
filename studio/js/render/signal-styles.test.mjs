// Signals by country (signal-styles.js, signal-places.js): which country a map is in, where heads and posts stand, which lamps light.
import assert from "node:assert/strict";
import test from "node:test";
import { inRoad, unsupported } from "./fixtures/in-road.js";
import { MeshBuilder, STRIDE, color } from "./geometry.js";
import { lineRules } from "./imported-lines.js";
import { Renderer } from "./renderer.js";
import { buildScene } from "./scene-builder.js";
import { SIGNAL_HOUSING_COLOR, addPedestrianFigure, countdownSeconds, equipmentFrame, pedestrianLamps, vehicleLamps } from "./signal-lamps.js";
import { SIGNAL_STYLES, countryOf } from "./signal-styles.js";

const ORIGINS = { US: [41.856, -87.661], GB: [51.4928, -0.2248], other: [48.137, 11.575], TW: [25.006, 121.312] };
const LEFT = new Set(["GB"]);
const at = (country, side = LEFT.has(country) ? "left" : "right") => ({ coordinate_frame: { origin: { lat: ORIGINS[country][0], lon: ORIGINS[country][1] } }, import_metadata: { driving_side: side } });

test("one function names the country from the map's origin; paint keeps what it did", () => {
  for (const country of Object.keys(ORIGINS)) assert.equal(countryOf(at(country)), country);
  assert.equal(countryOf({ ...at("other", "left"), coordinate_frame: { origin: { lat: 35.68, lon: 139.76 } } }), "JP");
  assert.equal(countryOf({}), null);
  assert.equal(countryOf({ coordinate_frame: { origin: null } }), null);
  assert.equal(countryOf(at("GB", "right")), "other");
  const dublin = { coordinate_frame: { origin: { lat: 53.35, lon: -6.26 } }, import_metadata: { driving_side: "left" } };
  const toronto = { coordinate_frame: { origin: { lat: 43.65, lon: -79.38 } }, import_metadata: { driving_side: "right" } };
  assert.equal(countryOf(dublin), "other");
  assert.equal(countryOf(toronto), "other");
  assert.equal(lineRules(dublin), "GB");
  assert.equal(lineRules(toronto), "US");
});

test("cities beside a border get their own side's lights, and paint agrees", () => {
  for (const [name, lat, lon, country] of [["Detroit", 42.3314, -83.0458, "US"], ["Windsor", 42.3017, -83.023, "other"], ["El Paso", 31.7619, -106.485, "US"], ["Ciudad Juarez", 31.6904, -106.4245, "other"],
    ["San Diego", 32.7157, -117.1611, "US"], ["Tijuana", 32.5149, -117.0382, "other"], ["Buffalo", 42.8864, -78.8784, "US"], ["Niagara Falls, Ontario", 43.0896, -79.0849, "other"], ["Seattle", 47.6062, -122.3321, "US"],
    ["Victoria", 48.4284, -123.3656, "other"], ["Vancouver", 49.2827, -123.1207, "other"], ["Miami", 25.7617, -80.1918, "US"], ["Key West", 24.5551, -81.78, "US"], ["Nassau", 25.0443, -77.3504, "other"], ["Chicago", 41.856, -87.661, "US"],
    ["Belfast", 54.597, -5.93, "GB"], ["Derry", 54.9966, -7.3086, "GB"], ["Dublin", 53.35, -6.26, "other"], ["Dundalk", 54.0, -6.405, "other"], ["Glasgow", 55.8642, -4.2518, "GB"], ["Stornoway", 58.209, -6.389, "GB"], ["Penzance", 50.118, -5.537, "GB"],
    ["Brighton", 50.822, -0.137, "GB"], ["Dover", 51.129, 1.308, "GB"], ["Peterhead", 57.509, -1.784, "GB"], ["Fraserburgh", 57.693, -2.005, "GB"], ["Lerwick", 60.155, -1.145, "GB"], ["Kirkwall", 58.981, -2.96, "GB"], ["Castlebay", 56.955, -7.49, "GB"],
    ["Neah Bay", 48.368, -124.625, "US"], ["Port Angeles", 48.118, -123.431, "US"], ["Port Renfrew", 48.555, -124.42, "other"], ["Sooke", 48.374, -123.736, "other"], ["Letterkenny", 54.95, -7.733, "other"], ["Norwich", 52.63, 1.297, "GB"], ["Calais", 50.9513, 1.8587, "other"]]) {
    const map = { coordinate_frame: { origin: { lat, lon } }, import_metadata: { driving_side: country === "GB" || /Dublin|Dundalk|Letterkenny|Nassau/.test(name) ? "left" : "right" } };
    assert.equal(countryOf(map), country, name);
    if (country !== "other") assert.equal(lineRules(map), country, name);
  }
});

// A junction: arms = [{ angle (degrees, pointing away from the centre), in, out, median }]. Lanes 3.3 m, stop lines R (12 m) from the centre.
const R = 12, W = 3.3;
function junction(country, arms, side = LEFT.has(country) ? "left" : "right", R = 12) {
  const sign = side === "left" ? 1 : -1, lanes = [], movements = [], stop_lines = [], signal_groups = [], crosswalks = [];
  const ends = arms.map((arm, a) => {
    const t = arm.angle * Math.PI / 180, u = [Math.cos(t), Math.sin(t)];
    const make = (kind, i) => {
      const yaw = kind === "in" ? t + Math.PI : t, n = [-Math.sin(yaw), Math.cos(yaw)], side = sign * ((arm.median ?? 0) / 2 + W * (i + 0.5));
      const p = r => [u[0] * r + n[0] * side, u[1] * r + n[1] * side, 0];
      const lane = { id: `${a}-${kind}-${i}`, width_m: W, allowed_types: ["car"], centerline_m: kind === "in" ? [p(R + 48), p(R)] : [p(R), p(R + 48)] };
      lanes.push(lane);
      return { lane, p, n, side };
    };
    const incoming = Array.from({ length: arm.in ?? 2 }, (_, i) => make("in", i)), outgoing = Array.from({ length: arm.out ?? 2 }, (_, i) => make("out", i));
    if (incoming.length) {
      for (const { lane, p, n } of incoming) {
        const end = p(R);
        stop_lines.push({ id: `stop-${lane.id}`, lane_id: lane.id, line_m: [[end[0] - n[0] * W / 2, end[1] - n[1] * W / 2, 0], [end[0] + n[0] * W / 2, end[1] + n[1] * W / 2, 0]] });
      }
      signal_groups.push({ id: `g${a}`, stop_line_ids: incoming.map(({ lane }) => `stop-${lane.id}`) });
    }
    const half = (arm.median ?? 0) / 2 + W * Math.max(arm.in ?? 2, arm.out ?? 2), n = [-u[1], u[0]], r = R + 3;
    crosswalks.push({ id: `walk-${a}`, signal_group_id: `w${a}`, path_m: [[u[0] * r - n[0] * (half + 1), u[1] * r - n[1] * (half + 1), 0], [u[0] * r + n[0] * (half + 1), u[1] * r + n[1] * (half + 1), 0]] });
    return { incoming, outgoing, angle: arm.angle };
  });
  for (const [a, from] of ends.entries()) {
    for (const [b, to] of ends.entries()) {
      if (a === b) continue;
      for (const [i, { lane, p }] of from.incoming.entries()) {
        const out = to.outgoing[Math.min(i, to.outgoing.length - 1)];
        if (out) movements.push({ id: `${lane.id}>${out.lane.id}`, incoming_lane_id: lane.id, outgoing_lane_id: out.lane.id, path_m: [p(R), [(p(R)[0] + out.p(R)[0]) / 4, (p(R)[1] + out.p(R)[1]) / 4, 0], out.p(R)] });
      }
    }
  }
  return { ...at(country, side), lanes, movements, stop_lines, signal_groups, crosswalks };
}

const cross = [{ angle: 0 }, { angle: 90 }, { angle: 180 }, { angle: 270 }];
const LAYOUTS = {
  four: cross,
  one_way: [{ angle: 0, in: 2, out: 0 }, { angle: 90, in: 2, out: 0 }, { angle: 180, in: 0, out: 2 }, { angle: 270, in: 0, out: 2 }],
  divided: cross.map(arm => ({ ...arm, median: 4 })),
  tee: [{ angle: 0 }, { angle: 180 }, { angle: 270 }],
  skewed: [{ angle: 0 }, { angle: 65 }, { angle: 180 }, { angle: 245 }],
};

const vehicle = built => built.signalHeads.filter(head => head.kind === "vehicle");
const posts = built => [...built.signalPosts ?? [], ...built.signalHeads.filter(head => head.kind === "pedestrian").map(head => head.base)];

test("no post stands in a carriageway and every approach has its heads, in every country and layout", () => {
  for (const country of ["US", "GB", "other"]) for (const [name, arms] of Object.entries(LAYOUTS)) {
    const map = junction(country, arms), built = buildScene({ map });
    assert.deepEqual(built.signalGaps, [], `${country} ${name}`);
    assert(built.signalPosts.length > 0);
    for (const base of posts(built)) assert.equal(inRoad(map, base), undefined, `${country} ${name} post at ${base.map(v => v.toFixed(1))}`);
    for (const group of map.signal_groups) {
      const heads = vehicle(built).filter(head => head.groupId === group.id);
      assert(heads.length >= (country === "US" || country === "GB" ? 2 : 1), `${country} ${name} ${group.id}: ${heads.length}`);
      assert.equal(heads.filter(head => head.line).length, 1, "one stop-line band per group");
    }
  }
});

// Metres past the stop line (along) and to the driver's left of the approach centre (left) for a point, for the arm at `angle`.
const approachFrame = (map, group) => {
  const stops = map.signal_groups.find(item => item.id === group).stop_line_ids.map(id => map.stop_lines.find(stop => stop.id === id));
  const lane = map.lanes.find(item => item.id === stops[0].lane_id), [a, b] = lane.centerline_m;
  const yaw = Math.atan2(b[1] - a[1], b[0] - a[0]), mids = stops.map(({ line_m: [p, q] }) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]);
  const origin = [0, 1].map(k => mids.reduce((sum, mid) => sum + mid[k], 0) / mids.length);
  return point => ({ along: (point[0] - origin[0]) * Math.cos(yaw) + (point[1] - origin[1]) * Math.sin(yaw), left: -(point[0] - origin[0]) * Math.sin(yaw) + (point[1] - origin[1]) * Math.cos(yaw) });
};

test("GB: a primary just past the stop line on the left, a second head far side or on the right", () => {
  for (const name of ["four", "tee", "one_way", "divided"]) {
    const map = junction("GB", LAYOUTS[name]), heads = vehicle(buildScene({ map }));
    for (const group of map.signal_groups) {
      const local = heads.filter(head => head.groupId === group.id).map(head => approachFrame(map, group.id)(head.base));
      const primary = local.find(p => p.along >= 1.4 && p.along <= 4.6 && p.left > W);
      assert(primary, `${name} ${group.id} ${JSON.stringify(local)}`);
      const second = local.find(p => p !== primary);
      assert(second.left < 0, "off side");
      assert(Math.hypot(second.along, second.left) <= 50);
    }
  }
  // The primary's stem approach of a T has no road ahead: its second head is beyond the cross road, within 30 degrees.
  const tee = junction("GB", LAYOUTS.tee), stem = vehicle(buildScene({ map: tee })).filter(head => head.groupId === "g2").map(head => approachFrame(tee, "g2")(head.base));
  assert(stem.some(p => p.along > 2 * R - 8), JSON.stringify(stem));
});

test("US: mast arm on the far side, two faces 8 ft apart, 40-180 ft past the stop line, at least 15 ft up", () => {
  for (const name of ["four", "tee", "one_way", "divided", "skewed"]) {
    const map = junction("US", LAYOUTS[name]), built = buildScene({ map });
    for (const group of map.signal_groups) {
      const heads = vehicle(built).filter(head => head.groupId === group.id), local = heads.map(head => approachFrame(map, group.id)(head.base));
      assert.equal(heads.length, 2, `${name} ${group.id}`);
      assert(local.every(p => p.along >= 12.19 && p.along <= 54.9), `${name} ${group.id} ${JSON.stringify(local)}`);
      assert(Math.abs(local[0].left - local[1].left) >= 2.43);
      assert(local.every(p => Math.abs(p.left) <= (p.along + 3) * Math.tan(20 * Math.PI / 180)), "within 20 degrees");
      assert(heads.every(head => Math.min(...head.face.lamps.map(([, , z]) => z)) - 0.18 >= 4.572 && Math.max(...head.face.lamps.map(([, , z]) => z)) + 0.18 <= 7.8));
    }
  }
  // A single through lane still gets two faces.
  const single = junction("US", cross.map(arm => ({ ...arm, in: 1, out: 1 })));
  assert.equal(vehicle(buildScene({ map: single })).filter(head => head.groupId === "g0").length, 2);
});

test("US: where no far side is found the faces go to 40 ft; past 180 ft a near-side face is added", () => {
  const lane = { id: "l", width_m: W, centerline_m: [[-60, 0, 0], [0, 0, 0]] };
  const base = { ...at("US"), lanes: [lane], stop_lines: [{ id: "s", lane_id: "l", line_m: [[0, -W / 2, 0], [0, W / 2, 0]] }], signal_groups: [{ id: "g", stop_line_ids: ["s"] }] };
  const dead = vehicle(buildScene({ map: base }));
  assert.equal(dead.length, 2);
  assert(dead.every(head => Math.abs(head.base[0] - 40 * 0.3048) < 0.6), JSON.stringify(dead.map(head => head.base)));
  const wide = { ...base, lanes: [lane, { id: "out", width_m: W, centerline_m: [[70, 0, 0], [130, 0, 0]] }], movements: [{ id: "m", incoming_lane_id: "l", outgoing_lane_id: "out", path_m: [[0, 0, 0], [70, 0, 0]] }] };
  const heads = vehicle(buildScene({ map: wide })), far = heads.filter(head => head.base[0] > 50), near = heads.filter(head => head.base[0] < 5);
  assert.equal(far.length, 2);
  assert(far.every(head => head.base[0] <= 54.87));
  assert.equal(near.length, 1);
});

test("another country gets one black vertical head per approach on the kerb of its driving side", () => {
  for (const [side, sign] of [["right", -1], ["left", 1]]) {
    const map = junction("other", LAYOUTS.four, side);
    const heads = vehicle(buildScene({ map }));
    assert.equal(heads.length, 4);
    for (const head of heads) assert(approachFrame(map, head.groupId)(head.base).left * sign > 0);
    assert.deepEqual(buildScene({ map }).signalGaps, []);
  }
  assert.notEqual(SIGNAL_STYLES.other.housing, "#1f3d2c");
});

const overlay = (heads, signals, timeNs) => {
  const opaque = new MeshBuilder(), renderer = Object.create(Renderer.prototype);
  renderer.built = { signalHeads: heads };
  renderer.buildStateOverlays({ signals, timeNs }, opaque, new MeshBuilder());
  const mesh = opaque.toArray();
  return Array.from({ length: mesh.length / STRIDE }, (_, i) => mesh.slice(i * STRIDE, (i + 1) * STRIDE)).filter(p => p[9] > 1.5);
};

test("red_yellow lights red and amber together", () => {
  assert.deepEqual(vehicleLamps("red_yellow"), ["red", "yellow"]);
  assert.deepEqual(vehicleLamps("permissive_green"), ["green"]);
  const heads = vehicle(buildScene({ map: junction("GB", LAYOUTS.four) })).filter(head => head.groupId === "g0").slice(0, 1);
  const lit = overlay(heads, { g0: { state: "red_yellow" } }, 0), height = heads[0].base[2];
  const heightsLit = z => lit.some(p => Math.abs(p[2] - height - z) < 0.08);
  assert(heightsLit(3.33) && heightsLit(3.0) && !heightsLit(2.67));
});

test("pedestrian clearance: flashing green man in Taiwan, blackout in GB, flashing orange hand in the US", () => {
  assert.deepEqual(pedestrianLamps("yellow", 0.2e9), { red: false, green: true });
  assert.deepEqual(pedestrianLamps("yellow", 0.2e9, "blackout"), { red: false, green: false });
  assert.deepEqual(pedestrianLamps("yellow", 0.2e9, "flash-red"), { red: true, green: false });
  assert.deepEqual(pedestrianLamps("yellow", 0.7e9, "flash-red"), { red: false, green: false });
  for (const [country, lamps] of [["GB", 0], ["US", 1]]) {
    const heads = buildScene({ map: junction(country, LAYOUTS.four) }).signalHeads.filter(head => head.kind === "pedestrian");
    assert(heads.length > 0 && heads.every(head => head.faces.length === 1), "one face, across the crossing");
    const lit = overlay(heads, Object.fromEntries(heads.map(head => [head.groupId, { state: "yellow" }])), 0.2e9);
    assert.equal(Math.min(lit.length, 1), lamps, country);
    if (country === "US") assert(lit.every(p => p[3 + 3] > p[3 + 4] && p[3 + 4] > p[3 + 5]), "orange");
  }
});

test("US pedestrian symbols are at least 6 in high and stay inside the lens", () => {
  for (const lamp of ["red", "green"]) {
    const mesh = new MeshBuilder();
    addPedestrianFigure(mesh, equipmentFrame([0, 0, 0], 0), lamp, 0, [1, 1, 1], "hand");
    const data = mesh.toArray(), points = Array.from({ length: data.length / STRIDE }, (_, i) => [data[i * STRIDE + 1], data[i * STRIDE + 2]]);
    const high = Math.max(...points.map(p => p[1])) - Math.min(...points.map(p => p[1]));
    assert(high >= 0.152, `${lamp} ${high}`);
    assert(points.every(([u, v]) => Math.hypot(u, v) <= 0.099), lamp);
  }
});

test("the US hand has a solid palm", () => {
  const mesh = new MeshBuilder();
  addPedestrianFigure(mesh, equipmentFrame([0, 0, 0], 0), "red", 0, [1, 1, 1], "hand");
  const data = mesh.toArray(), corner = i => [data[i * STRIDE + 1], data[i * STRIDE + 2]], side = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  const covered = p => Array.from({ length: data.length / STRIDE / 3 }, (_, k) => [0, 1, 2].map(i => corner(3 * k + i))).some(([a, b, c]) => {
    const turns = [side(a, b, p), side(b, c, p), side(c, a, p)];
    return turns.every(v => v >= 0) || turns.every(v => v <= 0);
  });
  for (let u = -0.04; u <= 0.04; u += 0.004) for (let v = -0.07; v <= -0.016; v += 0.004) if (Math.hypot(u, v + 0.045) < 0.028) assert(covered([u, v]), `${u} ${v}`);
});

test("each signal head has a simpler version for far off, of the same outline, and the near ones stand last in the opaque mesh", () => {
  for (const country of Object.keys(ORIGINS)) {
    const built = buildScene({ map: junction(country, LAYOUTS.four) }), box = (data, { first, count }) => [0, 1, 2].flatMap(k => {
      const values = Array.from({ length: count }, (_, i) => data[(first + i) * STRIDE + k]);
      return [Math.min(...values), Math.max(...values)];
    });
    assert(built.headParts.length > 0, country);
    let end = built.headsFrom, far = 0;
    for (const part of built.headParts) {
      assert.deepEqual([part.near.first, part.far.first], [end, far], country);
      assert(part.far.count < 0.65 * part.near.count, `${country}: ${part.far.count} of ${part.near.count}`);
      const [near, simple] = [box(built.opaque, part.near), box(built.farHeads, part.far)];
      near.forEach((value, i) => assert(Math.abs(value - simple[i]) < 0.02, `${country}: ${near} ${simple}`));
      end += part.near.count;
      far += part.far.count;
    }
    assert.deepEqual([end * STRIDE, far * STRIDE], [built.opaque.length, built.farHeads.length]);
  }
});

test("US countdown: seconds left of the change interval beside the hand, nothing when the end is not known", () => {
  assert.equal(countdownSeconds({ state: "yellow", until_tick: 400 }, 30e9, 1e8), 10);
  assert.equal(countdownSeconds({ state: "yellow" }, 30e9, 1e8), null);
  assert.equal(countdownSeconds({ state: "green", until_tick: 400 }, 30e9, 1e8), null);
  const head = buildScene({ map: junction("US", LAYOUTS.four) }).signalHeads.find(item => item.kind === "pedestrian");
  const lit = (signal, stepNs) => {
    const opaque = new MeshBuilder(), renderer = Object.create(Renderer.prototype);
    renderer.built = { signalHeads: [head] };
    renderer.buildStateOverlays({ signals: { [head.groupId]: signal }, timeNs: 30.7e9, stepNs }, opaque, new MeshBuilder());
    return opaque.toArray().length;
  };
  // At 30.7 s the hand is in its dark half: only the digits are lit.
  assert(lit({ state: "yellow", until_tick: 400 }, 1e8) > lit({ state: "yellow" }, 1e8));
});

// Every coordinate lifted by f(x, y).
const lifted = (map, f) => {
  const up = path => path.map(([x, y, z]) => [x, y, z + f(x, y)]);
  return { ...map, lanes: map.lanes.map(lane => ({ ...lane, centerline_m: up(lane.centerline_m) })), movements: (map.movements ?? []).map(item => ({ ...item, path_m: up(item.path_m) })),
    stop_lines: map.stop_lines.map(stop => ({ ...stop, line_m: up(stop.line_m) })), crosswalks: (map.crosswalks ?? []).map(item => ({ ...item, path_m: up(item.path_m) })) };
};
// Two one-way roads eastbound: at z 0 and, `offset` metres to the north, at z 7.
const stacked = (country, offset) => {
  const lane = (id, y, z) => ({ id, width_m: W, centerline_m: [[-80, y, z], [0, y, z]] }), out = (id, y, z) => ({ id, width_m: W, centerline_m: [[20, y, z], [80, y, z]] });
  const rows = [["low", 0, 0], ["high", offset, 7]];
  return { ...at(country), lanes: rows.flatMap(([id, y, z]) => [lane(id, y, z), out(`${id}-out`, y, z)]),
    movements: rows.map(([id, y, z]) => ({ id: `m-${id}`, incoming_lane_id: id, outgoing_lane_id: `${id}-out`, path_m: [[0, y, z], [20, y, z]] })),
    stop_lines: rows.map(([id, y, z]) => ({ id: `s-${id}`, lane_id: id, line_m: [[0, y - W / 2, z], [0, y + W / 2, z]] })),
    signal_groups: rows.map(([id]) => ({ id: `g-${id}`, stop_line_ids: [`s-${id}`] })) };
};

test("every post stands on the ground or is held by the deck beside it, on a slope and beside raised roads", () => {
  for (const country of ["US", "GB", "other"]) {
    const maps = { slope: lifted(junction(country, LAYOUTS.four), x => 0.08 * x), raised: lifted(junction(country, LAYOUTS.four), () => 6),
      "raised on one side": { ...lifted(junction(country, LAYOUTS.four), () => 6) }, stacked: stacked(country, 0), offset: stacked(country, 8) };
    maps["raised on one side"].lanes = [...maps["raised on one side"].lanes, { id: "ground", width_m: W, centerline_m: [[-80, -200, 0], [80, -200, 0]] }];
    for (const [name, map] of Object.entries(maps)) {
      const built = buildScene({ map }), bases = posts(built);
      assert(built.signalPosts.length > 0, `${country} ${name}`);
      assert.deepEqual(bases.map(base => unsupported(map, built, base)).filter(Boolean), [], `${country} ${name}`);
      // Heads are at the height of their own road.
      for (const head of vehicle(built)) {
        const group = map.signal_groups.find(item => item.id === head.groupId), stop = map.stop_lines.find(item => item.id === group.stop_line_ids[0]);
        const slope = name === "slope" ? 0.08 * (head.base[0] - stop.line_m[0][0]) : 0;
        assert(Math.abs(head.base[2] - stop.line_m[0][2] - slope) < 0.5, `${country} ${name} ${head.groupId} ${head.base.map(v => v.toFixed(1))}`);
      }
    }
  }
});

// The junction with arm 0's two lanes in a group each, and only the movements `keep` names: [inner lane's arms, outer lane's arms].
function phased(country, lanes, keep, side) {
  const map = junction(country, cross.map(arm => ({ ...arm, in: lanes, out: lanes })), side);
  map.movements = map.movements.filter(item => { const [arm, , i] = item.incoming_lane_id.split("-"); return arm !== "0" || keep[Number(i)].includes(item.outgoing_lane_id.split("-")[0]); });
  map.signal_groups = [...map.signal_groups.filter(group => group.id !== "g0"), ...keep.map((_, i) => ({ id: `g0.${i}`, stop_line_ids: [`stop-0-in-${i}`] }))];
  return map;
}

test("US: the through movement has two faces whichever group it is in, not one per lane; from 45 mph as many as its three or more lanes", () => {
  // From arm 0 the driver heads west: arm 3 is a left turn, arm 2 straight on, arm 1 a right turn.
  for (const [keep, counts] of [[[["3"], ["2"]], [1, 2]], [[["3"], ["2"], ["1"]], [1, 2, 1]], [[["3"], ["3"], ["2"]], [1, 1, 2]], [[["2"], ["2"], ["3"]], [1, 1, 1]]]) {
    const map = phased("US", keep.length, keep), built = buildScene({ map });
    assert.deepEqual(keep.map((_, i) => vehicle(built).filter(head => head.groupId === `g0.${i}`).length), counts, JSON.stringify(keep));
    const local = vehicle(built).filter(head => head.groupId.startsWith("g0")).map(head => approachFrame(map, "g0.0")(head.base)).sort((a, b) => a.left - b.left);
    for (let i = 1; i < local.length; i++) assert(local[i].left - local[i - 1].left >= 2.43, "8 ft apart");
  }
  const three = junction("US", cross.map(arm => ({ ...arm, in: 3, out: 3 })));
  const faces = limit => vehicle(buildScene({ map: { ...three, lanes: three.lanes.map(lane => ({ ...lane, speed_limit_mps: limit })) } })).filter(head => head.groupId === "g0").length;
  assert.deepEqual([undefined, 13.4, 20.2].map(faces), [2, 2, 3]);
});

test("TW: §221 one near face and one far-left face per direction, 10 m on, however many lanes; no post in a road", () => {
  for (const name of ["four", "tee", "one_way", "divided", "skewed"]) for (const lanes of [1, 2, 3]) {
    const map = junction("TW", LAYOUTS[name].map(arm => ({ ...arm, ...(arm.in !== 0 && { in: lanes }), ...(arm.out !== 0 && { out: lanes }) }))), built = buildScene({ map });
    assert.deepEqual(built.signalGaps, [], `${name} ${lanes}`);
    for (const group of map.signal_groups) {
      const heads = vehicle(built).filter(head => head.groupId === group.id), frame = approachFrame(map, group.id);
      assert.deepEqual(heads.map(head => head.position).sort(), ["far-left", "near"], `${name} ${lanes} ${group.id}`);
      const [far, near] = ["far-left", "near"].map(position => frame(heads.find(head => head.position === position).base));
      assert(far.along >= 10 && near.along > -6.01 && near.along <= 1 && far.left > near.left, `${name} ${lanes} ${group.id} ${JSON.stringify([near, far])}`);
    }
    assert.deepEqual(built.twPosts.filter(base => inRoad(map, base)), [], `${name} ${lanes}`);
  }
});

test("TW: groups with their own phase have a face each, on one post", () => {
  const map = phased("TW", 2, [["3"], ["2"]]), built = buildScene({ map });
  const near = vehicle(built).filter(head => head.groupId.startsWith("g0") && head.position === "near");
  assert.deepEqual(near.map(head => head.groupId).sort(), ["g0.0", "g0.1"]);
  assert(Math.hypot(near[0].base[0] - near[1].base[0], near[0].base[1] - near[1].base[1]) < 1.5);
  assert.equal(built.twPosts.length, new Set(built.twPosts.map(String)).size);
});

test("TW: the far-left face never hangs at the next junction down the road", () => {
  // Two T-shaped junctions 70 m apart: eastbound stops at the first, westbound at the second. Each needs its own far post.
  const lane = (id, y, from, to) => ({ id, width_m: W, centerline_m: [[from, y, 0], [to, y, 0]] });
  const stop = (id, laneId, x, y) => ({ id, lane_id: laneId, line_m: [[x, y - W / 2, 0], [x, y + W / 2, 0]] });
  const map = { ...at("TW"), lanes: [lane("e", -W / 2, -60, 0), lane("w", W / 2, 130, 70), lane("e2", -W / 2, 12, 130), lane("w2", W / 2, 58, -60)],
    stop_lines: [stop("se", "e", 0, -W / 2), stop("sw", "w", 70, W / 2)], signal_groups: [{ id: "ge", stop_line_ids: ["se"] }, { id: "gw", stop_line_ids: ["sw"] }],
    movements: [{ id: "me", incoming_lane_id: "e", outgoing_lane_id: "e2", path_m: [[0, -W / 2, 0], [12, -W / 2, 0]] }, { id: "mw", incoming_lane_id: "w", outgoing_lane_id: "w2", path_m: [[70, W / 2, 0], [58, W / 2, 0]] }] };
  const far = Object.fromEntries(vehicle(buildScene({ map })).filter(head => head.position === "far-left").map(head => [head.groupId, head.base[0]]));
  assert(far.ge >= 10 && far.ge < 30, `eastbound far face at ${far.ge}`);
  assert(far.gw <= 60 && far.gw > 40, `westbound far face at ${far.gw}`);
});

// A road eastbound through junction 1: its stop line at x 0, its exit from x 12; `more` adds lanes, stops, groups and movements.
function eastbound(more = {}) {
  const lane = (id, y, from, to) => ({ id, width_m: W, centerline_m: [[from, y, 0], [to, y, 0]] });
  return { ...at("TW"), lanes: [lane("e", -W / 2, -60, 0), lane("e2", -W / 2, 12, 80), ...more.lanes ?? []],
    stop_lines: [{ id: "se", lane_id: "e", line_m: [[0, -W, 0], [0, 0, 0]] }, ...more.stop_lines ?? []],
    signal_groups: [{ id: "ge", stop_line_ids: ["se"], source_node_id: 1 }, ...more.signal_groups ?? []],
    movements: [{ id: "me", source_node_id: 1, incoming_lane_id: "e", outgoing_lane_id: "e2", path_m: [[0, -W / 2, 0], [12, -W / 2, 0]] }, ...more.movements ?? []] };
}
const farOf = (map, group) => vehicle(buildScene({ map })).find(head => head.groupId === group && head.position === "far-left").base;

test("TW: the far-left face hangs on an opposite arm of the same junction only, however near the other one is", () => {
  // Another junction's westbound approach 36 m to the left, its stop line 10 m on (Hsinchu 96751429, review of e917c650).
  const lane = (id, from, to) => ({ id, width_m: W, centerline_m: [[from, 36, 0], [to, 36, 0]] });
  const map = eastbound({ lanes: [lane("w", 60, 10), lane("w2", 0, -60)], stop_lines: [{ id: "sw", lane_id: "w", line_m: [[10, 36 - W / 2, 0], [10, 36 + W / 2, 0]] }],
    signal_groups: [{ id: "gw", stop_line_ids: ["sw"], source_node_id: 2 }], movements: [{ id: "mw", source_node_id: 2, incoming_lane_id: "w", outgoing_lane_id: "w2", path_m: [[10, 36, 0], [0, 36, 0]] }] });
  const far = farOf(map, "ge");
  assert(far[1] < 10, `eastbound far face at ${far.map(v => v.toFixed(1))}`);
});

test("TW: the program's own far post stands past the junction, not where the road straight on starts", () => {
  // A crossing road of the same junction 20 m on, past where this road's exit lane begins (place-a05 replay, 27007266:12).
  const map = eastbound({ lanes: [{ id: "n", width_m: W, centerline_m: [[20, -60, 0], [20, -30, 0]] }, { id: "n2", width_m: W, centerline_m: [[20, 30, 0], [20, 60, 0]] }],
    movements: [{ id: "mn", source_node_id: 1, incoming_lane_id: "n", outgoing_lane_id: "n2", path_m: [[20, -30, 0], [20, 30, 0]] }] });
  const far = farOf(map, "ge");
  assert(far[0] > 20 + W / 2, `far face at ${far.map(v => v.toFixed(1))}`);
});

test("TW: §221 the far-left face is 10 m on even across a small junction", () => {
  const map = junction("TW", cross, undefined, 3.5), heads = vehicle(buildScene({ map }));
  for (const group of map.signal_groups) {
    const far = heads.filter(head => head.groupId === group.id && head.position === "far-left").map(head => approachFrame(map, group.id)(head.base).along);
    assert(far.length === 1 && far[0] >= 10, `${group.id} ${far}`);
  }
});

test("TW: faces of several groups stand in the order of their lanes, near and far, on an opposite arm and on their own post", () => {
  for (const lanes of [2, 3, 4]) for (const own of [false, true]) {
    const map = phased("TW", lanes, Array.from({ length: lanes }, () => ["2"]));
    if (own) { map.lanes = map.lanes.filter(lane => !lane.id.startsWith("2-in")); map.stop_lines = map.stop_lines.filter(stop => !stop.id.startsWith("stop-2-")); map.signal_groups = map.signal_groups.filter(group => group.id !== "g2"); map.movements = map.movements.filter(item => !item.incoming_lane_id.startsWith("2-")); }
    const heads = vehicle(buildScene({ map })), frame = approachFrame(map, "g0.0");
    for (const position of ["near", "far-left"]) {
      const left = Array.from({ length: lanes }, (_, i) => frame(heads.find(head => head.groupId === `g0.${i}` && head.position === position).base).left);
      assert.deepEqual(left, [...left].sort((a, b) => b - a), `${lanes} ${own ? "own post" : "opposite arm"} ${position} ${left.map(v => v.toFixed(1))}`);
    }
  }
});

test("US: a turn-only lane in the through movement's group adds no through face", () => {
  const map = junction("US", cross.map(arm => ({ ...arm, in: 3, out: 3 })));
  map.movements = map.movements.filter(item => !item.incoming_lane_id.startsWith("0-in-0") || item.outgoing_lane_id.startsWith("3-"));
  map.lanes = map.lanes.map(lane => ({ ...lane, speed_limit_mps: 20.2 }));
  assert.equal(vehicle(buildScene({ map })).filter(head => head.groupId === "g0").length, 2);
});

test("a post's heads are in the order of their lanes, on either kerb", () => {
  for (const [country, side] of [["GB", "left"], ["other", "left"], ["other", "right"]]) for (const lanes of [2, 3]) {
    const map = phased(country, lanes, Array(lanes).fill(["2"]), side);
    const built = buildScene({ map }), frame = approachFrame(map, "g0.0");
    const lane = Array.from({ length: lanes }, (_, i) => frame(map.stop_lines.find(stop => stop.id === `stop-0-in-${i}`).line_m[0]).left);
    for (const base of built.signalPosts) {
      const heads = vehicle(built).filter(head => head.groupId.startsWith("g0") && Math.hypot(head.base[0] - base[0], head.base[1] - base[1]) < 3);
      for (const a of heads) for (const b of heads) {
        const i = Number(a.groupId.split(".")[1]), j = Number(b.groupId.split(".")[1]);
        if (lane[i] > lane[j]) assert(frame(a.base).left > frame(b.base).left, `${country} ${side} ${lanes} ${a.groupId} ${b.groupId}`);
      }
    }
  }
});

test("US: a skewed junction with no far pole spot on the right still gives every approach two faces", () => {
  const map = junction("US", [{ angle: 0 }, { angle: 35 }, { angle: 180 }, { angle: 215 }], "right", 70), built = buildScene({ map });
  for (const group of map.signal_groups) assert(vehicle(built).filter(head => head.groupId === group.id).length >= 2, group.id);
  assert.deepEqual(built.signalGaps, []);
  for (const base of posts(built)) assert.equal(inRoad(map, base), undefined);
});

// Vertex colours of the static mesh within `reach` of a head, at lamp height.
const paintNear = (built, head, reach = 0.6) => {
  const found = [], z = head.face.lamps.map(lamp => lamp[2]), data = built.opaque;
  for (let i = 0; i < data.length; i += STRIDE) {
    if (Math.hypot(data[i] - head.base[0], data[i + 1] - head.base[1]) > reach || data[i + 2] - head.base[2] < Math.min(...z) - 0.4 || data[i + 2] - head.base[2] > Math.max(...z) + 0.4) continue;
    found.push({ position: [data[i], data[i + 1], data[i + 2]], rgb: [...data.slice(i + 6, i + 9)].map(v => v.toFixed(3)).join() });
  }
  return found;
};
const rgb = hex => color(hex).slice(0, 3).map(v => Math.fround(v).toFixed(3)).join();

test("GB heads are black with a backing board and white border; US heads are dull black, not Taiwan green", () => {
  for (const [country, housing] of [["GB", "#151718"], ["US", "#1b1c1d"]]) {
    const built = buildScene({ map: junction(country, LAYOUTS.four) }), head = vehicle(built)[0], paint = paintNear(built, head);
    assert(paint.some(p => p.rgb === rgb(housing)), `${country} housing`);
    assert(!paint.some(p => p.rgb === rgb(SIGNAL_HOUSING_COLOR)), `${country} green`);
    const side = p => Math.abs(-(p.position[0] - head.base[0]) * Math.sin(head.yaw) + (p.position[1] - head.base[1]) * Math.cos(head.yaw));
    if (country !== "GB") continue;
    assert(paint.some(p => p.rgb === rgb("#eceee8") && side(p) > 0.25), "white border");
    assert(paint.some(p => p.rgb === rgb(housing) && side(p) > 0.25), "backing board");
  }
});

test("what could not be placed by the rule is recorded", () => {
  const lane = { id: "l", width_m: W, centerline_m: [[-60, 0, 0], [0, 0, 0]] };
  const map = { ...at("US"), lanes: [lane], stop_lines: [{ id: "s", lane_id: "l", line_m: [[0, -W / 2, 0], [0, W / 2, 0]] }], signal_groups: [{ id: "g", stop_line_ids: ["s"] }] };
  assert.deepEqual(buildScene({ map }).signalFallbacks, [{ approach: "s", head: "far", why: "no far side found: faces at 40 ft" }]);
});

test("US: a far pole spot anywhere from 40 to 180 ft is used before the near side", () => {
  const lane = (id, y, from, to, width = W) => ({ id, width_m: width, centerline_m: [[from, y, 0], [to, y, 0]] });
  // The exit road is past 180 ft, and roads on both sides leave no pole spot there: only nearer stations are clear.
  const map = { ...at("US"), lanes: [lane("l", 0, -60, 0), lane("out", 0, 70, 130), lane("north", 12, 45, 90, 20), lane("south", -12, 45, 90, 20)],
    movements: [{ id: "m", incoming_lane_id: "l", outgoing_lane_id: "out", path_m: [[0, 0, 0], [70, 0, 0]] }], stop_lines: [{ id: "s", lane_id: "l", line_m: [[0, -W / 2, 0], [0, W / 2, 0]] }], signal_groups: [{ id: "g", stop_line_ids: ["s"] }] };
  const built = buildScene({ map }), heads = vehicle(built).filter(head => head.base[0] > 5);
  assert.equal(heads.length, 2);
  assert(heads.every(head => head.base[0] >= 40 * 0.3048 && head.base[0] <= 45), JSON.stringify(heads.map(head => head.base)));
  assert.deepEqual(built.signalFallbacks.map(item => item.why), ["far side beyond 180 ft: near-side face added"]);
});

test("a steep ramp past the stop line does not lift the posts off the line's height", () => {
  for (const country of ["US", "GB", "other"]) {
    const lane = (id, path) => ({ id, width_m: W, centerline_m: path });
    // As at Hammersmith: the lane ends in 4 m climbing 6 m, the movement climbs on, and a road runs 3.5 m above the stop line.
    const map = { ...at(country), lanes: [lane("l", [[-4, 0, 0], [0, 0, 6]]), lane("out", [[8, 0, 11], [60, 0, 11]]), lane("up", [[-60, -5, 9.5], [60, -5, 9.5]])],
      movements: [{ id: "m", incoming_lane_id: "l", outgoing_lane_id: "out", path_m: [[0, 0, 6], [8, 0, 11]] }], stop_lines: [{ id: "s", lane_id: "l", line_m: [[0, -W / 2, 6], [0, W / 2, 6]] }], signal_groups: [{ id: "g", stop_line_ids: ["s"] }] };
    const heads = vehicle(buildScene({ map }));
    assert(heads.length > 0, country);
    for (const head of heads) assert(Math.abs(head.base[2] - 6) <= 0.31 + 0.12 * (Math.hypot(head.base[0], head.base[1]) + 8), `${country} ${head.base}`);
  }
});

test("abroad, a pedestrian post whose corner is in the road moves off it", () => {
  for (const country of ["US", "GB", "other"]) {
    const map = junction(country, LAYOUTS.four);
    map.crosswalks = [{ id: "w", signal_group_id: "w0", path_m: [[15, -3, 0], [15, 3, 0]] }];
    const built = buildScene({ map }), heads = built.signalHeads.filter(head => head.kind === "pedestrian");
    assert.equal(heads.length, 2, country);
    for (const head of heads) assert.equal(inRoad(map, head.base), undefined, `${country} ${head.base}`);
  }
});

test("US pedestrian stop lamp is the hand", () => {
  const head = buildScene({ map: junction("US", LAYOUTS.four) }).signalHeads.find(item => item.kind === "pedestrian");
  const figure = symbol => { const mesh = new MeshBuilder(); addPedestrianFigure(mesh, equipmentFrame(head.base, head.faces[0]), "red", 2.9, [1, 0, 0], symbol); return mesh.toArray().length / STRIDE; };
  const lit = overlay([head], { [head.groupId]: { state: "red" } }, 0).length;
  assert.notEqual(figure("hand"), figure("man"));
  assert.equal(lit, figure("hand"));
});

const farOn = (map, built, group) => vehicle(built).filter(head => head.groupId === group && head.position === "far-left").map(head => approachFrame(map, group)(head.base).along);

test("TW: §221 the 10 m hold at the face, which on a skewed opposite arm hangs nearer than its post", () => {
  for (const [R, skew] of [[3.5, -30], [4, -20]]) {
    const map = junction("TW", [0, 90, 180 + skew, 270].map(angle => ({ angle })), undefined, R), built = buildScene({ map });
    for (const group of map.signal_groups) {
      const far = farOn(map, built, group.id);
      assert(far.length === 1 && far[0] > 9.95, `${R} ${skew} ${group.id} ${far}`);
    }
  }
});

test("TW: groups that do not all fit on a one-lane road's arm get a post of their own", () => {
  for (const lanes of [3, 4]) {
    const map = phased("TW", lanes, Array.from({ length: lanes }, () => ["2"]));
    map.lanes = map.lanes.filter(lane => !/^2-in-[1-9]/.test(lane.id));
    map.stop_lines = map.stop_lines.filter(stop => !/^stop-2-in-[1-9]/.test(stop.id));
    map.signal_groups.find(group => group.id === "g2").stop_line_ids = ["stop-2-in-0"];
    map.movements = map.movements.filter(item => !/^2-in-[1-9]/.test(item.incoming_lane_id));
    const built = buildScene({ map });
    assert.deepEqual(built.signalGaps, [], `${lanes}`);
    for (let i = 0; i < lanes; i++) assert.equal(farOn(map, built, `g0.${i}`).length, 1, `${lanes} g0.${i}`);
  }
});

test("TW: every face an arm cannot hold is recorded, not only the first", () => {
  for (const opposite of [true, false]) {
    const map = junction("TW", cross.map(arm => ({ ...arm, in: arm.angle === 180 && !opposite ? 0 : 8, out: 8 })), undefined, 40);
    map.signal_groups = [...map.signal_groups.filter(group => group.id !== "g0"), ...Array.from({ length: 8 }, (_, i) => ({ id: `g0.${i}`, stop_line_ids: [`stop-0-in-${i}`] }))];
    const built = buildScene({ map }), gaps = built.signalGaps.filter(gap => gap.approach.startsWith("stop-0-"));
    for (const head of ["near", "far-left"]) assert.equal(gaps.filter(gap => gap.head === head).length, 2, `${opposite} ${head} ${JSON.stringify(gaps)}`);
    assert.equal(vehicle(built).filter(head => head.groupId.startsWith("g0.") && head.position === "far-left").length, 6, `${opposite}`);
  }
});

// The cross junction with the node names a map import gives: nodes[arm] is the node that arm's movements leave.
function named(nodes, keep = () => true) {
  const map = junction("TW", cross);
  map.movements = map.movements.filter(keep).map(item => ({ ...item, source_node_id: nodes[item.incoming_lane_id[0]] }));
  map.signal_groups = map.signal_groups.map(group => ({ ...group, source_node_id: nodes[group.id[1]] }));
  return map;
}

test("TW: no far face hangs on an opposite arm where the road does not go straight on into it", () => {
  const posts = keep => buildScene({ map: named(["J", "J", "J", "J"], keep) }).twArms.length;
  assert.equal(posts(), 4);
  assert.equal(posts(item => !(item.incoming_lane_id.startsWith("0-") && item.outgoing_lane_id.startsWith("2-"))), 5);
});

test("TW: signal nodes a short road piece joins are one junction", () => {
  const map = named(["A", "A", "B", "B"]), posts = () => buildScene({ map }).twArms.length;
  assert.equal(posts(), 8);
  map.lanes.push({ id: "link", source_start_node: "A", source_end_node: "B", width_m: W, centerline_m: [[-2, 0, 0], [2, 0, 0]] });
  assert.equal(posts(), 4);
});

test("TW: no post stands in a mapped building", () => {
  const map = junction("TW", cross), plain = buildScene({ map });
  const buildings = plain.twPosts.map(([x, y]) => ({ footprint: [[x - 0.6, y - 0.6], [x + 0.6, y - 0.6], [x + 0.6, y + 0.6], [x - 0.6, y + 0.6]] }));
  const built = buildScene({ map }, { buildings });
  assert.equal(built.twPosts.length, plain.twPosts.length);
  for (const [x, y] of built.twPosts) for (const { footprint } of buildings) assert(!(x > footprint[0][0] && x < footprint[2][0] && y > footprint[0][1] && y < footprint[2][1]), `${x} ${y}`);
  // A part raised over the signal heads is no obstacle.
  assert.deepEqual(buildScene({ map }, { buildings: buildings.map(item => ({ ...item, min_height: 12 })) }).twPosts, plain.twPosts);
});

test("the surroundings' buildings rebuild a Taiwanese scene, where they move posts, and no other", () => {
  for (const [country, times] of [["TW", 1], ["GB", 0]]) {
    let rebuilt = 0;
    const renderer = Object.assign(Object.create(Renderer.prototype), { scene: { map: junction(country, cross) }, sceneOptions: {}, built: {}, builtAround: null,
      mappedPaint: [null, null, null, null, null], scenerySerial: 0, setScene: () => rebuilt++, buildSceneryLayer: () => {} });
    renderer.setScenery({ buildings: [] });
    assert.equal(rebuilt, times, country);
  }
});
