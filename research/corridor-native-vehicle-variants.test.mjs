// closed_loop.vehicle_variants (design 2026-12-26-extension-protocols section 3): sizes of models within a class, one resolver for
// every way a vehicle gets into the core. Needs JUNCTION_CORE_CLI; the smoke binary is looked for beside it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { CorridorWorld } from "./corridor-world.mjs";
import { largestOfClass, vehicleVariantsBlock } from "./vehicle-variants.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const smoke = cli && join(dirname(cli), "junction_vehicle_variants_test");

const model = (cls, length_m, width_m, height_m, more = {}) => ({ class: cls, length_m, width_m, height_m, long_vehicle: false, axles: null, ...more });
const LONG = model("car", 6.2, 2.05, 1.9), SHORT = model("car", 3.4, 1.55, 1.5), SEDAN = model("car", 4.63, 1.78, 1.435);
const block = variants => ({ version: "v1", variants });
const TABLE = block({ "car.long": LONG, "car.short": SHORT, "car.sedan": SEDAN });
const lane = (id, points, successors = []) => ({ id, centerline_m: points, width_m: 3.5, successors, allowed_types: ["car", "motorcycle"] });
const car = (id, on, variant, more = {}) => ({ id, type: "car", tick: 1, start_lane_id: on, end_lane_id: on, desired_mps: 8, ...(variant && { variant }), ...more });

function scene({ ticks = 100, closedLoop = {}, map, arrivals = [], parking, actions }) {
  return { ticks, arrivals, parking, actions,
    map: { topology_version: "connected-3d-v1", movements: [], stop_lines: [], signal_groups: [], ...map },
    manifest: { schema_version: "0.1", scenario_id: "vehicle-variants", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000,
      duration_ticks: ticks, map: "map.json", closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", demand: "arrivals.json",
        ...(parking && { parking: "parking.json" }), ...closedLoop } } };
}

// Runs the core; `args(dir)` adds flags. Returns the process result and the observed frames.
function run(made, args = () => [], keep) {
  const dir = mkdtempSync(join(tmpdir(), "variants-"));
  try {
    for (const [name, value] of [["manifest", made.manifest], ["map", made.map], ["arrivals", made.arrivals], ["parking", made.parking]]) {
      if (value) writeFileSync(join(dir, `${name}.json`), JSON.stringify(value));
    }
    const extra = args(dir);
    if (made.actions) {
      writeFileSync(join(dir, "actions.jsonl"), made.actions.map(row => JSON.stringify(row)).join("\n"));
      extra.push("--actions", join(dir, "actions.jsonl"));
    }
    const child = spawnSync(cli, [dir, ...extra], { encoding: "utf8", maxBuffer: 1 << 30 });
    const lines = child.stdout.split("\n").filter(Boolean).map(line => JSON.parse(line));
    const frames = lines.filter(row => row.type === "frame"), header = lines.find(row => row.type === "scene");
    return { status: child.status, stderr: child.stderr, frames, header, kept: keep?.(dir) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const ran = (made, args, keep) => {
  const result = run(made, args, keep);
  assert.equal(result.status, 0, result.stderr.slice(0, 600));
  return result;
};
const seen = (frames, id) => frames.flatMap(frame => frame.observation.agents.filter(agent => agent.id === id));
const sizeOf = agent => [agent.length_m, agent.width_m, agent.height_m];
const wanted = row => [row.length_m, row.width_m, row.height_m];

// Every way in but the flow checkpoint: a planned arrival, a vehicle sent in while running, one parked from the start and one
// standing at the roadside.
function entries(variant, closedLoop = {}) {
  const map = { lanes: [lane("in", [[0, 0, 0], [30, 0, 0]]), lane("out", [[30, 4, 0], [45, 4, 0]], ["street"]),
    lane("street", [[45, 4, 0], [140, 4, 0]]), lane("main", [[0, 20, 0], [200, 20, 0]]), lane("sent", [[0, 30, 0], [200, 30, 0]]),
    lane("kerb", [[0, 40, 0], [200, 40, 0]])],
    roadside_stops: [{ id: "stopped", lane_id: "kerb", type: "car", s_m: 100, lateral_offset_m: 0, kind: "obstruction", ...(variant && { variant }) }] };
  const parking = { facilities: [{ id: "lot", entry_lane_id: "in", exit_lane_id: "out", capacity: 1, entry_gates: 1, entry_service_ticks: 15,
    exit_gates: 1, exit_service_ticks: 10 }],
    initial_parked: [{ id: "parked", type: "car", facility_id: "lot", release_tick: 5, exit_end_lane_id: "street", desired_mps: 6, ...(variant && { variant }) }] };
  const actions = Array.from({ length: 100 }, (_, i) => i ? {} : { arrivals: [car("sent", "sent", variant)] });
  return scene({ map, parking, actions, arrivals: [car("planned", "main", variant)], closedLoop: { external_flow: true, ...closedLoop } });
}

test("every way a vehicle gets in gives the model's size", { skip: !cli }, () => {
  const { frames } = ran(entries("car.long", { vehicle_variants: TABLE }));
  for (const id of ["planned", "sent", "parked", "stopped"]) {
    const rows = seen(frames, id);
    assert.ok(rows.length, `${id} is seen`);
    for (const agent of rows) assert.deepEqual([...sizeOf(agent), agent.variant], [...wanted(LONG), "car.long"], id);
  }
});

test("a vehicle saved in a flow checkpoint, running or waiting, comes back with the model's size", { skip: !cli }, () => {
  const map = { lanes: [lane("main", [[0, 0, 0], [400, 0, 0]])] };
  const flow = (ticks, actions) => scene({ ticks, map, actions, closedLoop: { external_flow: true, vehicle_variants: TABLE } });
  const sent = [car("first", "main", "car.long"), car("waiting", "main", "car.short")];
  const saved = ran(flow(3, [{ arrivals: sent }, {}, {}]), dir => ["--checkpoint-flow", join(dir, "flow.json")],
    dir => readFileSync(join(dir, "flow.json"), "utf8")).kept;
  const state = JSON.parse(saved);
  assert.deepEqual(state.active.map(row => [row.id, row.variant, row.length_m]), [["first", "car.long", LONG.length_m]]);
  assert.deepEqual(state.pending.map(row => [row.id, row.variant, row.length_m]), [["waiting", "car.short", SHORT.length_m]]);
  const restored = ran(flow(200, Array.from({ length: 197 }, () => ({}))), dir => {
    writeFileSync(join(dir, "flow.json"), saved);
    return ["--restore-flow", join(dir, "flow.json")];
  });
  for (const [id, row] of [["first", LONG], ["waiting", SHORT]]) {
    const rows = seen(restored.frames, id);
    assert.ok(rows.length, `${id} is seen`);
    for (const agent of rows) assert.deepEqual(sizeOf(agent), wanted(row), id);
  }
});

test("a sent vehicle's own size still wins, and a variant not in the table is refused while running", { skip: !cli }, () => {
  const map = { lanes: [lane("main", [[0, 0, 0], [400, 0, 0]])] };
  const flow = row => scene({ ticks: 2, map, actions: [{ arrivals: [row] }, {}], closedLoop: { external_flow: true, vehicle_variants: TABLE } });
  const [own] = seen(ran(flow(car("own", "main", "car.long", { length_m: 5.1 }))).frames, "own");
  assert.deepEqual(sizeOf(own), [5.1, LONG.width_m, LONG.height_m]);
  const bad = run(flow(car("own", "main", "car.hovercraft")));
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Unknown vehicle variant for external arrival own: car\.hovercraft/);
});

test("the block is checked at load", { skip: !cli }, () => {
  const load = (closedLoop, variant = "car.long") => run(scene({ ticks: 2, map: { lanes: [lane("main", [[0, 0, 0], [200, 0, 0]])] },
    arrivals: [car("a", "main", variant)], closedLoop }));
  assert.equal(load({ vehicle_variants: TABLE }).status, 0);
  assert.equal(load({ vehicle_variants: null }, "car.anything").status, 0, "without the block the variant is only drawn");
  const axles = { wheelbase_m: 3.6, overhang_front_m: 1.2, overhang_rear_m: 1.4, max_steer_rad: 0.6, steer_rate_radps: 0.9 };
  assert.equal(load({ vehicle_variants: block({ "car.long": { ...LONG, axles } }) }).status, 0);
  const one = (id, row) => block({ [id]: row, "car.long": LONG });
  for (const [variants, said, variant] of [
    [TABLE, /Unknown vehicle variant for arrival a: car\.hovercraft/, "car.hovercraft"],
    [block({ "motorcycle.big": model("motorcycle", 2.2, 0.8, 1.2) }), /is not a car: arrival a/, "motorcycle.big"],
    [one("bus.x", LONG), /bus\.x: the id must be car\.<model>/],
    [one("car.x", { ...LONG, class: "boat" }), /car\.x: class must be one of/],
    [one("articulated_vehicle.x", model("articulated_vehicle", 17, 2.5, 3.6)), /articulated_vehicle has no variants/],
    [one("car.x", { ...LONG, length_m: 0 }), /car\.x: length_m must be a positive/],
    [one("car.x", { ...LONG, width_m: -1 }), /car\.x: width_m must be a positive/],
    [one("car.x", { ...LONG, height_m: "tall" }), /car\.x: height_m must be a positive/],
    [one("car.x", { ...LONG, mass_kg: 1200 }), /car\.x: unknown key mass_kg/],
    [one("car.x", { ...LONG, long_vehicle: undefined }), /car\.x: long_vehicle must be true or false/],
    [one("car.x", { ...LONG, axles: undefined }), /car\.x: axles must be given/],
    [one("car.x", { ...LONG, axles: { ...axles, overhang_rear_m: 1.5 } }), /must equal length_m/],
    [one("car.x", { ...LONG, axles: { ...axles, max_steer_rad: 2 } }), /less than a right angle/],
    [one("car.x", { ...LONG, axles: { ...axles, track_m: 1.5 } }), /car\.x axles: unknown key track_m/],
    [one("car.x", { ...LONG, axles: { ...axles, steer_rate_radps: undefined } }), /steer_rate_radps must be a positive/],
    [one("bicycle.x", model("bicycle", 3.9, 0.7, 1.7, { axles })), /bicycle has no axles/],
    [{ ...TABLE, version: "v2" }, /version must be v1/],
    [{ ...TABLE, mass: {} }, /unknown key mass/],
    [{ version: "v1", variants: [] }, /variants must be an object/],
  ]) {
    const result = load({ vehicle_variants: variants }, variant);
    assert.notEqual(result.status, 0, String(said));
    assert.match(result.stderr, said);
  }
});

// The same run with a table of the classes' own sizes: only the printed model is new, and a motorcycle's height, which its class
// does not have (1.5 m is what the core takes for it without one).
test("a table of class sizes changes nothing but what is printed", { skip: !cli }, () => {
  const rider = model("motorcycle", 1.8, 0.7, 1.5);
  const made = vehicle_variants => {
    const base = entries("car.sedan", vehicle_variants && { vehicle_variants });
    base.arrivals.push({ ...car("rider", "main", "motorcycle.std", { tick: 40 }), type: "motorcycle" });
    return base;
  };
  const strip = frames => JSON.parse(JSON.stringify(frames, (key, value) => key === "variant" ? undefined :
    value && value.type === "motorcycle" && "height_m" in value ? { ...value, height_m: undefined } : value));
  const plain = ran(made()), tabled = ran(made(block({ "car.sedan": SEDAN, "motorcycle.std": rider })));
  const without = plain.frames, within = tabled.frames;
  // The result names the models whose mass and crush are only their class's.
  assert.deepEqual(tabled.header.variants_with_class_mass, ["car.sedan", "motorcycle.std"]);
  assert.equal(plain.header.variants_with_class_mass, undefined);
  assert.equal(seen(within, "rider")[0].height_m, 1.5);
  assert.equal(seen(without, "rider")[0].height_m, undefined);
  assert.deepEqual(strip(within), strip(without));
  const longer = ran(made(block({ "car.sedan": { ...SEDAN, length_m: 4.93 }, "motorcycle.std": rider }))).frames;
  assert.notDeepEqual(strip(longer), strip(without), "the comparison sees a size");
});

// A car of one model comes up behind one of another standing in its lane.
function queued(standing, follower) {
  const map = { lanes: [lane("main", [[0, 0, 0], [200, 0, 0]])],
    roadside_stops: [{ id: "stopped", lane_id: "main", type: "car", s_m: 120, lateral_offset_m: 0, kind: "obstruction", variant: standing }] };
  const { frames } = ran(scene({ ticks: 600, map, arrivals: [car("behind", "main", follower)], closedLoop: { vehicle_variants: TABLE } }));
  const last = seen(frames, "behind").at(-1);
  assert.ok(Math.hypot(...last.velocity_mps) < 0.01, "it has come to rest");
  return { centre: last.position_m[0], gap: 120 - last.position_m[0] - (TABLE.variants[standing].length_m + last.length_m) / 2 };
}

test("a queue is as long as its models, and each keeps the class's gap", { skip: !cli }, () => {
  const rows = [["car.long", "car.sedan"], ["car.sedan", "car.sedan"], ["car.short", "car.sedan"], ["car.sedan", "car.long"], ["car.sedan", "car.short"]]
    .map(([standing, follower]) => queued(standing, follower));
  for (const row of rows) assert.ok(Math.abs(row.gap - rows[1].gap) < 0.1, `gap ${row.gap} against ${rows[1].gap}`);
  const [longAhead, plain, shortAhead, longBehind, shortBehind] = rows.map(row => row.centre);
  assert.ok(longAhead < plain - 0.6 && shortAhead > plain + 0.4, `${longAhead} ${plain} ${shortAhead}`);
  assert.ok(longBehind < plain - 0.6 && shortBehind > plain + 0.4, `${longBehind} ${plain} ${shortBehind}`);
});

// The box the core observes through a left turn of 8 m radius about (0, 8): how far out its corners reach.
function swept(variant) {
  // The last point is written out: a rounding's distance to the exit lane's start is no piece of a route.
  const arc = [...Array.from({ length: 16 }, (_, i) => [8 * Math.sin(i * Math.PI / 32), 8 * (1 - Math.cos(i * Math.PI / 32)), 0]), [8, 8, 0]];
  const map = { lanes: [lane("in", [[-60, 0, 0], [0, 0, 0]], ["out"]), lane("out", [[8, 8, 0], [8, 80, 0]])],
    movements: [{ id: "left", incoming_lane_id: "in", outgoing_lane_id: "out", path_m: arc, curve_min_radius_m: 8 }] };
  const { frames } = ran(scene({ ticks: 300, map, closedLoop: { vehicle_variants: TABLE },
    arrivals: [{ ...car("turner", "in", variant), end_lane_id: "out" }] }));
  let reach = 0;
  for (const agent of seen(frames, "turner")) {
    const [x, y] = agent.position_m, c = Math.cos(agent.yaw_rad), s = Math.sin(agent.yaw_rad);
    if (x < 0 || y > 8) continue; // only on the arc
    for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      reach = Math.max(reach, Math.hypot(x + a * c * agent.length_m / 2 - b * s * agent.width_m / 2,
        y + a * s * agent.length_m / 2 + b * c * agent.width_m / 2 - 8));
    }
  }
  return reach;
}

test("a turning model sweeps as wide as its size", { skip: !cli }, () => {
  const [long, plain, short] = ["car.long", "car.sedan", "car.short"].map(swept);
  assert.ok(long > plain + 0.2 && plain > short + 0.2, `${long} ${plain} ${short}`);
});

test("the native resolver and the class envelope", { skip: !cli }, t => {
  assert.ok(existsSync(smoke), `${smoke} is built with the core`);
  const child = spawnSync(smoke, [], { encoding: "utf8" });
  assert.equal(child.status, 0, child.stdout + child.stderr);
});

test("the writer takes library models with sourced sizes only", () => {
  const written = vehicleVariantsBlock(["car.suv", "bus.city"]);
  assert.deepEqual(written.variants["bus.city"], { class: "bus", length_m: 11.98, width_m: 2.49, height_m: 3.28, long_vehicle: true, axles: null });
  assert.equal(written.variants["car.suv"].long_vehicle, false);
  assert.throws(() => vehicleVariantsBlock(["car.hovercraft"]), /not in the library/);
  const made = status => ({ variants: [{ id: "car.x", class: "car", physical: { length_m: { value: 4, status: "measured" },
    width_m: { value: 1.7, status: "measured" }, height_m: { value: 1.5, status } } }] });
  assert.equal(vehicleVariantsBlock(["car.x"], made("derived")).variants["car.x"].height_m, 1.5);
  for (const status of ["assumed", "legacy", "unavailable"]) assert.throws(() => vehicleVariantsBlock(["car.x"], made(status)), /height_m has no source/);
  assert.deepEqual(largestOfClass(block({ "car.long": LONG, "car.short": SHORT }), "car"), { length: LONG.length_m, width: LONG.width_m });
  assert.equal(largestOfClass(undefined, "car"), undefined);
  assert.equal(largestOfClass(TABLE, "bus"), undefined);
});

test("the old engine refuses the block", () => {
  const made = scene({ ticks: 2, map: { lanes: [lane("main", [[0, 0, 0], [200, 0, 0]])] }, arrivals: [car("a", "main")],
    closedLoop: { vehicle_variants: TABLE } });
  delete made.manifest.map;
  delete made.manifest.closed_loop.demand;
  const scenario = { manifest: made.manifest, map: made.map, arrivals: made.arrivals };
  assert.throws(() => new CorridorWorld().reset(scenario), /vehicle_variants is read by the native core only/);
});
