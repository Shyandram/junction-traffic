// Pedestrians of an imported place (site-walkers.mjs), on the synthetic map of site-walkers.synthetic.mjs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { selectSite } from "./site-selection.mjs";
import { siteWalkerTrips, walkerScale } from "./site-walkers.mjs";
import { synthetic } from "./site-walkers.synthetic.mjs";

const LAT = 25, LON = 121;

const AREA = selectSite(`${LAT},${LON}`, 150).area;
const plan = (settings = {}) => planSiteScenario(synthetic(), AREA, { drivingSide: "right", trafficProfile: "mixed", ...settings });

const segmentDistance = ([x, y], [ax, ay], [bx, by]) => {
  const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
};
const meets = (a, b, c, d) => {
  const side = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
};

test("without a pedestrian level, and with none, the package is the same", () => {
  const scene = settings => JSON.stringify(createApproximateSiteScenario(plan(settings), { seed: 3 }));
  assert.equal(scene({ pedestrians: "none" }), scene());
});

test("crossings lie on junction paths, unmarked ones are not bound, and no walking line enters the carriageway", () => {
  const { map, diagnostics } = plan({ pedestrians: "some" });
  assert.ok(map.crosswalks.length >= 5, `crosswalks ${map.crosswalks.length} ${JSON.stringify(diagnostics)}`);
  for (const crossing of map.crosswalks) {
    assert.equal(crossing.path_m.length, 2);
    assert.equal(crossing.path_m[0][2], crossing.path_m[1][2]);
    assert.ok(crossing.conflict_movement_ids.length, crossing.id);
    for (const lane of map.lanes) for (let i = 1; i < lane.centerline_m.length; i++) {
      assert.ok(!meets(crossing.path_m[0], crossing.path_m[1], lane.centerline_m[i - 1], lane.centerline_m[i]), `${crossing.id} crosses ${lane.id}`);
    }
  }
  assert.ok(map.crosswalks.some(row => row.signal_group_id) && map.crosswalks.some(row => !row.signal_group_id));
  const south = map.crosswalks.filter(row => row.path_m.every(([, y]) => Math.abs(y + 12) < 4));
  assert.ok(south.length && south.every(row => row.signal_group_id), "a marked crossing on a signalled road node is signalled");
  assert.ok(diagnostics.some(row => row.code === "walk_crossing_unmarked_unbound"));
  assert.ok(!map.crosswalks.some(row => Math.abs(row.path_m[0][0] + 80) < 5));
  assert.ok(!map.crosswalks.some(row => Math.abs(row.path_m[0][0] + 40) < 5), "no walking on a cycles-only crossing");
  const nodes = new Map(map.pedestrian_network.nodes.map(row => [row.id, row.position_m]));
  for (const link of map.pedestrian_network.links.filter(row => !row.crosswalk_id)) {
    const a = nodes.get(link.from_node_id), b = nodes.get(link.to_node_id);
    for (let t = 0; t <= 1; t += 0.05) {
      const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      for (const lane of map.lanes) for (let i = 1; i < lane.centerline_m.length; i++) {
        assert.ok(segmentDistance(p, lane.centerline_m[i - 1], lane.centerline_m[i]) > lane.width_m / 2, `${link.id} enters ${lane.id} at ${p}`);
      }
    }
  }
  const edge = map.pedestrian_network.links.filter(row => row.inferred === "road_edge");
  assert.ok(edge.some(row => Math.abs(nodes.get(row.from_node_id)[1]) > 30), "a walking line along the street without a footway");
  assert.ok([...nodes.values()].some(([x, y]) => x > 140 && Math.abs(y + 8) < 1), "a footway leaving the selection is cut at its edge");
});

test("a crossing on the way into a roundabout is left unbound and cuts no lane", () => {
  const elements = [];
  let next = 1;
  const node = (x, y, tags) => (elements.push({ type: "node", id: next, lat: LAT + y / 110750, lon: LON + x / 100950, ...(tags && { tags }) }), next++);
  const way = (nodes, tags) => elements.push({ type: "way", id: next++, nodes, tags });
  const ring = [node(14, 0), node(0, 14), node(-14, 0), node(0, -14)];
  way([...ring, ring[0]], { highway: "residential", junction: "roundabout", oneway: "yes" });
  const zebra = node(30, 0, { highway: "crossing", crossing: "zebra" });
  way([ring[0], zebra, node(140, 0)], { highway: "residential" });
  way([ring[2], node(-140, 0)], { highway: "residential" });
  const bytes = new TextEncoder().encode(JSON.stringify({ version: 0.6, elements,
    bounds: { minlat: LAT - 0.0015, maxlat: LAT + 0.0015, minlon: LON - 0.0017, maxlon: LON + 0.0017 } }));
  const place = settings => planSiteScenario(bytes, AREA, { drivingSide: "right", trafficProfile: "mixed", ...settings });
  const walking = place({ pedestrians: "some" });
  assert.equal(walking.map.crosswalks?.length ?? 0, 0);
  assert.ok(walking.diagnostics.some(row => row.reason === "roundabout_approach"));
  assert.deepEqual(walking.map.lanes.map(lane => lane.centerline_m), place().map.lanes.map(lane => lane.centerline_m));
});

test("trips follow the level and the seed", () => {
  const scene = seed => createApproximateSiteScenario(plan({ pedestrians: "some" }), { seed, durationSeconds: 300 });
  const a = scene(3);
  assert.equal(a.pedestrians.length, 50);
  assert.deepEqual(a.pedestrians, scene(3).pedestrians);
  assert.notDeepEqual(a.pedestrians, scene(4).pedestrians);
  assert.equal(createApproximateSiteScenario(plan({ pedestrians: "few" }), { seed: 3, durationSeconds: 300 }).pedestrians.length, 17);
  assert.equal(a.manifest.closed_loop.pedestrian_crowd.version, "social-force-v1");
});

test("in the native core people finish their walks, cross at the crossings and do not overlap on them",
  { skip: !process.env.JUNCTION_CORE_CLI, timeout: 600_000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), "site-walkers-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const scene = createApproximateSiteScenario(plan({ pedestrians: "some" }), { seed: 3, durationSeconds: 600 });
    await writeCorridorPackage(scene, join(root, "scene"));
    const run = spawnSync(process.env.JUNCTION_CORE_CLI, [join(root, "scene")], { encoding: "utf8", maxBuffer: 1 << 29 });
    assert.equal(run.status, 0, run.stderr);
    const rows = run.stdout.split("\n").filter(Boolean).map(line => JSON.parse(line));
    const events = rows.flatMap(row => row.events ?? []);
    const done = events.filter(event => event.type === "despawn" && event.reason === "route_completed" && event.agent_id.startsWith("walker-"));
    assert.ok(done.length > 30, `finished ${done.length}`);
    assert.ok(events.some(event => event.type === "pedestrian_crosswalk_exit"));
    let overlaps = 0;
    for (const frame of rows.filter(row => row.type === "frame")) {
      const crossing = (frame.agents ?? frame.observation?.agents ?? []).filter(a => a.type === "pedestrian" && a.crosswalk_id && !a.wait_reason);
      for (const [i, a] of crossing.entries()) for (const b of crossing.slice(i + 1)) {
        if (a.crosswalk_id === b.crosswalk_id && Math.hypot(a.position_m[0] - b.position_m[0], a.position_m[1] - b.position_m[1]) < 0.3) overlaps++;
      }
    }
    assert.equal(overlaps, 0);
  });

test("a selection larger than the built-in places gets people in proportion to its area", () => {
  const square = half => [[-half, -half], [half, half]];
  assert.equal(walkerScale(square(65)), 1);
  assert.equal(walkerScale(square(150)), 1);
  assert.equal(walkerScale(square(212.132)).toFixed(3), "2.000");
  assert.equal(walkerScale(square(1500)), 4);
  const terminals = [{ id: "a", position_m: [0, 0], component: "c" }, { id: "b", position_m: [50, 0], component: "c" }];
  assert.equal(siteWalkerTrips({ terminals }, "some", 1, 36000).length, 600);
  assert.equal(siteWalkerTrips({ terminals, scale: 2 }, "some", 1, 36000).length, 1200);
});

test("only a download that asks for it scales its people; other snapshots keep the plain rates", () => {
  const area = selectSite(`${LAT},${LON}`, 250).area;
  const perHour = source => createApproximateSiteScenario(planSiteScenario(new TextEncoder().encode(JSON.stringify(source)), area,
    { drivingSide: "right", trafficProfile: "mixed", pedestrians: "some" }), { seed: 3 }).manifest.generation.pedestrians.people_per_hour;
  const source = JSON.parse(new TextDecoder().decode(synthetic()));
  Object.assign(source.bounds, { minlat: LAT - 0.003, maxlat: LAT + 0.003, minlon: LON - 0.0033, maxlon: LON + 0.0033 });
  assert.equal(perHour(source), 600);
  assert.ok(perHour({ ...source, source: { walker_demand: "area" } }) > 1500);
});
