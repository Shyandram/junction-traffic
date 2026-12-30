import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CLASS_MIN_RADIUS_M, observePoses, wrapAngle } from "./junction-pose-invariants.mjs";
import { expandSignalCycles } from "./signal-timeline.mjs";
import { junctionPath } from "./site-junction-paths.mjs";
import { importSiteOsm } from "./site-osm.mjs";
import { CAR_TURN_M } from "./site-junction-paths.mjs";
import { selectSiteBounds } from "./site-selection.mjs";

const origin = { lat: 24.8, lon: 120.97, elevation_m: 0 };
const area = { origin, half_size_m: 200 };
const DT = 0.1, GREEN_TICK = 300, DURATION = 700;

// A signalised crossroads, west-east and south-north, arms of 150 m; `lanes` counts both directions.
function crossroads(lanes = "2") {
  const at = (east, north) => ({ lat: origin.lat + north / 110_760, lon: origin.lon + east / (111_320 * Math.cos(origin.lat * Math.PI / 180)) });
  const nodes = [[1, 0, 0, { highway: "traffic_signals" }], [2, -150, 0], [3, 150, 0], [4, 0, -150], [5, 0, 150]]
    .map(([id, x, y, tags]) => ({ type: "node", id, ...at(x, y), ...(tags && { tags }) }));
  const way = (id, refs) => ({ type: "way", id, nodes: refs, tags: { highway: "primary", lanes } });
  return { version: 0.6, elements: [...nodes, way(10, [2, 1]), way(11, [1, 3]), way(12, [4, 1]), way(13, [1, 5])] };
}

const imported = (side, lanes) => importSiteOsm(crossroads(lanes), area, { drivingSide: side });
// Two layouts that let a rider stop beside a car: two lanes per direction (it filters along the lane line, on the outside of
// the turns below) and one 4.5 m lane (it filters along the right edge, which is the inside of a right turn). The importer
// gives 3.25 m lanes; the wide lane is set by hand on the imported map.
const LAYOUTS = {
  "lane line": side => imported(side, "4").map,
  "wide lane": side => {
    const { map } = imported(side, "2");
    return { ...map, lanes: map.lanes.map(lane => ({ ...lane, width_m: 4.5 })) };
  },
};
const headingOf = points => Math.atan2(points.at(-1)[1] - points.at(-2)[1], points.at(-1)[0] - points.at(-2)[0]);

// The turning movement from the west arm: `turn` is +1 (left) or -1 (right).
function westTurn(map, turn) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const found = map.movements.find(movement => {
    const lane = lanes.get(movement.incoming_lane_id), exit = lanes.get(movement.outgoing_lane_id);
    const [a] = lane.centerline_m, b = lane.centerline_m.at(-1);
    if (!(a[0] < -100 && b[0] < 0)) return false;
    const change = wrapAngle(headingOf(exit.centerline_m.slice(0, 2)) - headingOf(lane.centerline_m));
    return Math.abs(change - turn * Math.PI / 2) < 0.1;
  });
  assert.ok(found, "a turning movement from the west arm");
  return found;
}

async function run(t, side, turn, vehicles, layout = "lane line") {
  const map = LAYOUTS[layout](side);
  const movement = westTurn(map, turn);
  const scenarioMap = { ...map, import_metadata: { ...map.import_metadata, controls_resolved: true } };
  const signalCycles = { format: "red-green-cycle-v1", groups: map.signal_groups.map(group => ({ signal_group_id: group.id,
    cycle_ticks: DURATION + 1, green_from_tick: GREEN_TICK, green_until_tick: DURATION, source: "synthetic" })) };
  const arrivals = vehicles.map(([type, tick], i) => ({ id: `${type}-${i}`, tick, type, desired_mps: 10,
    start_lane_id: movement.incoming_lane_id, end_lane_id: movement.outgoing_lane_id }));
  const scenario = {
    manifest: { schema_version: "0.1", scenario_id: "junction-pose", site_id: "junction-pose", coordinate_frame: map.coordinate_frame,
      step_ns: 100_000_000, duration_ticks: DURATION, closed_loop: { model: "lane-following-v1" },
      source: { kind: "synthetic" }, generation: { version: "test", seed: 1 } },
    map: scenarioMap, arrivals, signalCycles, signalIntervals: expandSignalCycles(signalCycles, DURATION),
  };
  const directory = await mkdtemp(join(tmpdir(), "junction-pose-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const manifest = await writeCorridorPackage(scenario, join(directory, "package"));
  const core = spawn(process.env.JUNCTION_CORE_CLI, [manifest, "--record-stride", "1"]);
  const closed = once(core, "close");
  let stderr = "";
  core.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  const frames = [];
  for await (const line of createInterface({ input: core.stdout, crlfDelay: Infinity })) frames.push(JSON.parse(line));
  assert.equal((await closed)[0], 0, stderr);
  const movementRadius = new Map(map.movements.filter(row => row.curve_min_radius_m)
    .map(row => [row.id, row.curve_min_radius_m]));
  return { movement, frames, observed: observePoses(frames, { dt: DT, movementRadius }),
    completed: frames.flatMap(row => row.events ?? []).filter(event => event.type === "despawn" && event.reason === "route_completed").length,
    contacts: frames.flatMap(row => row.events ?? []).filter(event => event.type === "contact").map(event => event.agent_ids) };
}

test("imported junction paths are tangent to the lanes they join", () => {
  for (const side of ["left", "right"]) {
    const { map } = imported(side);
    const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
    for (const movement of map.movements) {
      const enter = headingOf(lanes.get(movement.incoming_lane_id).centerline_m);
      const leave = headingOf(lanes.get(movement.outgoing_lane_id).centerline_m.slice(0, 2));
      const first = headingOf(movement.path_m.slice(0, 2)), final = headingOf(movement.path_m);
      // The first and last chords differ from the true tangent by at most half a sampling step.
      assert.ok(Math.abs(wrapAngle(first - enter)) < 0.05, `${movement.id} enters ${wrapAngle(first - enter)} rad off`);
      assert.ok(Math.abs(wrapAngle(final - leave)) < 0.05, `${movement.id} leaves ${wrapAngle(final - leave)} rad off`);
    }
  }
});

// The importer cuts a curve every 3 degrees of tangent and halves intervals until neighbouring chords (and a chord and the
// lane it joins) differ by at most two such steps. This is the resolution of the polyline, not a behaviour threshold.
const HEADING_RESOLUTION_RAD = 6 * Math.PI / 180;
function maxHeadingStep(path, entry, leave) {
  const headings = [entry, ...path.slice(1).map((point, i) => headingOf([path[i], point])), leave];
  return Math.max(...headings.slice(1).map((heading, i) => Math.abs(wrapAngle(heading - headings[i]))));
}
const assertTangent = (id, path, entry, leave) => assert.ok(maxHeadingStep(path, entry, leave) <= HEADING_RESOLUTION_RAD,
  `${id}: heading steps ${maxHeadingStep(path, entry, leave)} rad over ${path.length} points`);

test("turns below a metre of radius are still tangent-continuous polylines", () => {
  for (const radius of [1.2, 0.9, 0.6, 0.1, 0.001]) {
    for (const turn of [1, -1]) {
      for (const lead of [0, 0.02, 5]) {
        const path = junctionPath("t", [0, 0, 0], 0, [radius + lead, turn * radius, 0], turn * Math.PI / 2);
        assert.ok(path.min_radius_m !== null);
        assertTangent(`R ${radius} turn ${turn} lead ${lead}`, path.path_m, 0, turn * Math.PI / 2);
      }
    }
  }
});

test("a near-cusp path (exit lane starting behind the entry lane end) is sampled finely enough to stay tangent", () => {
  for (const side of [1, -1]) {
    const path = junctionPath("t", [0, 0, 0], 0, [-1, side * 0.05, 0], 0);
    assert.ok(path.min_radius_m < 0.01, `${path.min_radius_m}`);
    assertTangent(`near cusp ${side}`, path.path_m, 0, 0);
  }
});

test("a path that cannot be made tangent says so", () => {
  const cusp = junctionPath("t", [0, 0, 0], 0, [-1, 0, 0], 0);
  assert.ok(Math.abs(cusp.kink_rad - Math.PI) < 1e-9, `${cusp.kink_rad}`);
  assert.equal(junctionPath("t", [0, 0, 0], 0, [10, 10, 0], Math.PI / 2).kink_rad, undefined);
});

test("every movement of the Hsinchu station import is tangent to the lanes it joins", async () => {
  const fixture = name => readFile(new URL(`../studio/fixtures/${name}`, import.meta.url), "utf8").then(JSON.parse);
  const [source, bounds] = await Promise.all([fixture("hsinchu-station-800x600.json"), fixture("hsinchu-bounds.json")]);
  const { map, diagnostics } = importSiteOsm(source, selectSiteBounds(bounds).area);
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  assert.ok(map.movements.length > 1000);
  const off = map.movements.filter(movement => maxHeadingStep(movement.path_m,
    headingOf(lanes.get(movement.incoming_lane_id).centerline_m),
    headingOf(lanes.get(movement.outgoing_lane_id).centerline_m.slice(0, 2))) > HEADING_RESOLUTION_RAD);
  assert.equal(off.length, 0, `${off.length} of ${map.movements.length} kinked, first ${off[0]?.id}`);
  assert.equal(diagnostics.find(row => row.code === "junction_path_not_tangent"), undefined);
});

test("movements no class can steer are listed with their radius", () => {
  for (const side of ["left", "right"]) {
    const { map, diagnostics } = imported(side);
    const listed = diagnostics.find(row => row.code === "junction_path_radius_below_vehicle_minimum");
    const byId = new Map((listed?.movements ?? []).map(row => [row.movement_id, row]));
    for (const movement of map.movements) {
      const radius = movement.curve_min_radius_m ?? Infinity;
      const types = Object.keys(CLASS_MIN_RADIUS_M).filter(type => radius < CLASS_MIN_RADIUS_M[type] &&
        map.lanes.find(lane => lane.id === movement.incoming_lane_id).allowed_types.includes(type) &&
        map.lanes.find(lane => lane.id === movement.outgoing_lane_id).allowed_types.includes(type));
      assert.deepEqual(byId.get(movement.id)?.classes.map(row => row.type) ?? [], types, movement.id);
      if (types.length) assert.equal(byId.get(movement.id).radius_m, radius);
    }
    // The near-side turn of this crossroads was about 3.4 m, below a car's minimum: its lane ends are moved back for it.
    const near = westTurn(map, side === "left" ? 1 : -1);
    assert.ok(near.curve_min_radius_m >= CAR_TURN_M - 1e-3, `${near.curve_min_radius_m}`);
  }
});

test("class minimum radii follow the donors of profile.h", async () => {
  const text = await readFile(new URL("../native/core/world/profile.h", import.meta.url), "utf8");
  assert.match(text, /sedan\{4\.63, 2\.7, sedan_overhang, sedan_overhang, 0\.6,/);
  assert.match(text, /scooter\{1\.8, 1\.25, scooter_overhang, scooter_overhang, 0\.5,/);
  assert.match(text, /city_bus\{11\.98, 6\.1, 2\.73, 3\.3, 0\.62,/);
  assert.match(text, /rigid_truck\{11\.105, 6\.43, 1\.28, 3\.395, 0\.6,/);
});

const TURNS = [["left", 1], ["right", -1]];
const invariants = (result, vehicles) => {
  assert.ok(result.observed.steps > 100);
  assert.deepEqual(result.observed.violations.slice(0, 5), [], `${result.observed.violations.length} violations`);
  if (vehicles === 1) assert.equal(result.completed, 1);
};

for (const side of ["left", "right"]) for (const [name, turn] of TURNS) {
  for (const type of ["car", "motorcycle"]) {
    test(`${side}-hand traffic, ${name} turn, centred ${type}: every step stays inside the pose invariants`,
      { skip: !process.env.JUNCTION_CORE_CLI }, async t => invariants(await run(t, side, turn, [[type, 1]]), 1));
  }
}

// A car waits at red and a motorcycle filters beside it, so both start from rest (creep speed) and the motorcycle takes the
// turn offset from the path. The wide lane offers the right edge only, so its inside case is the right turn.
const PAIRS = [...["left", "right"].flatMap(side => TURNS.map(([name, turn]) => [side, name, turn, "lane line"])),
  ["left", "right", -1, "wide lane"], ["right", "right", -1, "wide lane"]];
for (const [side, name, turn, layout] of PAIRS) {
  const vehicles = [["car", 1], ["motorcycle", 60]];
  const title = `${side}-hand traffic, ${name} turn, ${layout}, car with a motorcycle beside it`;
  test(`${title}: every step stays inside the pose invariants`, { skip: !process.env.JUNCTION_CORE_CLI }, async t => {
    const result = await run(t, side, turn, vehicles, layout);
    invariants(result, 2);
    const offset = result.frames.flatMap(row => row.observation?.agents ?? []).filter(agent =>
      agent.movement_id === result.movement.id && agent.physics_state === undefined && Math.abs(agent.lateral_offset_m ?? 0) > 0.2);
    assert.ok(offset.length > 0, "the motorcycle is offset inside the junction");
    if (layout === "wide lane") assert.ok(offset.every(agent => agent.lateral_offset_m < 0), "inside of the right turn");
  });
  // Body-level overlap of vehicles abreast on one movement is not a pose invariant and these paths do not remove it on the
  // lane-line layout: the room query still compares straight lateral bands (swept-path design, plan 2; yield rules need sign-off).
  const todo = layout === "lane line" && "no in-junction swept-body check yet";
  test(`${title}: both clear the junction without contact`,
    { skip: !process.env.JUNCTION_CORE_CLI, todo }, async t => {
      const result = await run(t, side, turn, vehicles, layout);
      assert.deepEqual(result.contacts, []);
      assert.equal(result.completed, 2);
    });
}
