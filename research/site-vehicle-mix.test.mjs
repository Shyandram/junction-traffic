import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { placeById } from "../studio/js/places.js";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createApproximateSiteScenario, planSiteScenario, previewSiteScenario } from "./site-scenario.mjs";
import { selectSite } from "./site-selection.mjs";

const SITES = {
  a05: { id: "place-a05", coords: "25.006206,121.312167", half: 150 },
  bridge: { id: "place-bridge-tunnel", coords: "24.2203678,121.689306", half: 150 },
  london: { id: "place-london-bloomsbury", coords: "51.5238,-0.1295", half: 80, drivingSide: "left" },
  chicago: { id: "place-chicago-pilsen", coords: "41.8560622,-87.6612638", half: 65 },
};
const plans = new Map();
async function plan(key, trafficProfile = "single") {
  const site = SITES[key];
  const bytes = plans.get(site.id) ?? await readFile(`research/fixtures/${site.id}/osm.json`);
  plans.set(site.id, bytes);
  return planSiteScenario(bytes, selectSite(site.coords, site.half).area, { trafficProfile, ...(site.drivingSide && { drivingSide: site.drivingSide }) });
}
const motorcycles = scenario => scenario.arrivals.filter(row => row.type === "motorcycle").length;
const sha = bytes => createHash("sha256").update(bytes).digest("hex");

async function packageHashes(scenario) {
  const root = await mkdtemp(join(process.cwd(), ".junction-vehicle-mix-"));
  try {
    const manifest = await writeCorridorPackage(scenario, join(root, "out"));
    const directory = join(root, "out");
    return { manifest: sha(await readFile(manifest)), arrivals: sha(await readFile(join(directory, "arrivals.json"))) };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("nothing set, no country default: the package keeps its pinned bytes (arrivals from 4aed84d8, manifests re-taken 2026-12-23)", async () => {
  // Bridge manifests re-taken 2026-12-25, arrivals unchanged: a car standing at a line is now left 0.1 m beside a turn
  // (site-stop-clearance.mjs), so lane ends there and the route length_m moved.
  // a05/mixed re-taken 2026-12-24, arrivals unchanged: an entry lane (27007266:7) takes its road back past the selection's
  // edge after the lane-end move (site-osm.mjs reachEntries); with that off the earlier three pairs hold.
  // Taiwan has no cited traffic share, so these places keep the original every-third rule.
  // Manifest hashes re-taken 2026-12-23: junction movements became tangent-continuous curves, so the route length_m in the
  // manifest follows the longer path (a05 317.240 -> 317.373 m, bridge 324.011 -> 324.013 m; a05/mixed duration_ticks
  // follows its route lengths). Arrivals are unchanged.
  // Both a05 pairs re-taken 2026-12-23 again, arrivals included: the signal nodes of the A05 junction became one junction
  // (site-signal-clusters.mjs), so lanes, routes and phases there differ. The bridge place has no such nodes and is unchanged.
  // All three manifests re-taken 2026-12-23 for the country signal timing (country-coarse.js): Taiwan greens are followed by 3 s amber and
  // 1 s all-red, so cycles are longer and the default duration_ticks (drain time) with them. Arrivals and maps are unchanged.
  // Manifests re-taken 2026-12-23 once more, arrivals unchanged: junctions with no mapped signal no longer get an invented
  // one (site-priority-controls.mjs), so the map's controls and the duration that followed the signal cycles differ.
  // Manifests re-taken once more 2026-12-23: imported places now set closed_loop.minor_contact_clearance (and the scenario_id
  // covers it). Arrivals are unchanged. The values below are of both changes together.
  // And 2026-12-23 for closed_loop.behaviour.yellow_decision cannot-stop-goes-v1. Arrivals are unchanged.
  // a05/mixed and bridge/single re-taken once more 2026-12-23: lane ends of imported places are where a waiting car is clear and connectors do not fold
  // (site-stop-clearance.mjs), so route lengths differ. Arrivals are unchanged.
  // All three re-taken 2026-12-23: imported places now set closed_loop.crash_physics with computed bodies. Arrivals are unchanged, and
  // with crashPhysics: false the manifests are the ones before (b267b285, 1a73ea12, 420a2796; checked for all three).
  // a05 and bridge manifests re-taken when road heights changed (site-road-heights.mjs): A05's two river bridges are at street
  // level, and the Suhua bridge too short to clear what it crosses carries its ramp onto the highway. Arrivals are unchanged.
  // All three, arrivals included, re-taken for the body types (vehicle-bodies.mjs): each car and motorcycle arrival says its `variant`
  // and crash_physics carries the measured shapes. With both taken out the bytes are the ones before (0a0330ce/2aa51fdc,
  // 9ddc39b1/262d4bd7, d49efe7e/caa07f8b; checked for all three).
  // Both a05 pairs re-taken 2026-12-24, arrivals included: stop lines moved back before the crossings (site-crossings.mjs),
  // so lane ends, route lengths and the default routes differ. The bridge place has no crossing to move for.
  // All three manifests re-taken 2026-12-24: imported places set closed_loop.wreck_clearance. Arrivals are unchanged, and with
  // wreckClearance: false the manifests are the ones before (b5bc6101, 9bbc3ab5, 2a379ee2; checked for all three).
  // a05/mixed re-taken 2026-12-24 again, arrivals unchanged: A05 lanes were re-cut past a node and carried past the selection's
  // edge to hold their stop lines, so the map differs. a05/single and bridge/single did not change (wreckClearance: false gives a64b2cac).
  // Both a05 manifests re-taken 2026-12-24 once more, arrivals unchanged: lane ends moved back where a turn was tighter than a
  // passenger car can follow (site-stop-clearance.mjs widenTurns); the bridge place too, for the same reason.
  // All three manifests re-taken 2026-12-24: imported places set closed_loop.behaviour.yield_sight. Arrivals are unchanged, and
  // with yieldSight: false the manifests are the ones before (e403a0b0, 1e5a7fa5, 245065b9; checked for all three).
  // Re-taken 2026-12-25 for closed_loop.behaviour.full_exit at lights. Arrivals are unchanged, and with fullExit: false the
  // manifests are e4fa0968, 10932e7e, ba64073d as before.
  // a05/mixed re-taken 2026-12-25, arrivals included: the lanes A05 adds at a node where nothing else meets the road are now fed
  // from the lane beside them (site-osm.mjs addedLanes), so routes differ. The other two pairs did not change.
  // All three manifests re-taken 2026-12-26 for closed_loop.behaviour.follow_in_junction and yield_approach. Arrivals are unchanged, and
  // with followInJunction: false and yieldApproach: false the manifests are the ones before (3a51ca58, 438a9fc7, 3be9c6cc; checked for all three).
  // All three re-taken once more 2026-12-26 for closed_loop.behaviour.yield_at_crossing, A05 also for closed_loop.abreast_turn. Arrivals are
  // unchanged, and with yieldAtCrossing: false and abreastTurn: false the manifests are the ones before (13e4bbc4, 3f0bbe21, 92bef599).
  // bridge/single re-taken 2026-12-26, arrivals unchanged: the place has road heights of its own (site-vertical-profiles.mjs), told in the
  // manifest, and the route length_m follows them. With both rules off it is b9a6b464.
  // All three, arrivals included, re-taken 2026-12-26 for the body shares by country (Taiwan's now hold car.taxi). With `variant`
  // and vehicle_bodies taken out, arrivals and manifests are byte for byte those of ca8fe36d (checked for all three).
  const pinned = {
    "a05/single": ["b1c84646e5c4afd7b1b955e5645ccf23ca707528dfcf8185e8077d22400fe8fc", "33c1b382b525c82e4631cb6e4b9476881e807d29d99b5c8fd8ab10fa5ef3a305"],
    "a05/mixed": ["99aa965c49a1bb1e4802ad2476a71732be8bb720c9f47bcc14ac8fab78b98d11", "da8e467da24c9e65275f24040278a2305dec5b31461b4eb9f9615eeda19af2fc"],
    "bridge/single": ["1031a429cca65952771a8839f2d90cd427d6b9535cb4bc934cce329de3d3ecb8", "174488992f6470c9b756b2276fe6cf5e32477aeb913bc3eabdba8ccc89788bc7"],
  };
  for (const [name, [manifest, arrivals]] of Object.entries(pinned)) {
    const [key, profile] = name.split("/");
    const scenario = createApproximateSiteScenario(await plan(key, profile), { seed: 42, mixPlace: placeById(SITES[key].id) });
    assert.equal(scenario.manifest.generation.motorcycle_percent, undefined, name);
    assert.equal(scenario.manifest.generation.motorcycle_mix, undefined, name);
    assert.deepEqual(await packageHashes(scenario), { manifest, arrivals }, name);
  }
});

test("a London or Chicago place with no setting uses its country's cited share and records where it came from", async () => {
  const london = createApproximateSiteScenario(await plan("london", "mixed"), { seed: 42, mixPlace: placeById("place-london-bloomsbury") });
  assert.equal(london.manifest.generation.motorcycle_percent, 1);
  assert.deepEqual(london.manifest.generation.motorcycle_mix, { kind: "jurisdiction", source_id: "GB", label: "英國道路交通統計 2023", measured_percent: 0.88 });
  // With 24 trips at 1 % the draw seldom picks a motorcycle; the old rule gave about a third.
  assert.ok(motorcycles(london) <= 2, `${motorcycles(london)} motorcycles of ${london.arrivals.length}`);
  const chicago = createApproximateSiteScenario(await plan("chicago"), { seed: 42 });
  assert.equal(chicago.manifest.generation.motorcycle_mix.source_id, "US", "found by coordinates alone, no place record needed");
  // The same package as asking for 1 % explicitly, apart from the recorded source.
  const explicit = createApproximateSiteScenario(await plan("chicago"), { seed: 42, motorcyclePercent: 1 });
  assert.deepEqual(chicago.arrivals, explicit.arrivals);
  assert.equal(explicit.manifest.generation.motorcycle_mix, undefined);
});

test("0 % produces no motorcycles and 100 % produces one on every route that allows it", async () => {
  for (const [key, profile] of [["london", "mixed"], ["a05", "mixed"], ["a05", "single"]]) {
    const none = createApproximateSiteScenario(await plan(key, profile), { seed: 7, motorcyclePercent: 0 });
    assert.equal(motorcycles(none), 0, `${key}/${profile} at 0 %`);
    assert.equal(none.manifest.generation.motorcycle_percent, 0);
    const base = await plan(key, profile);
    const all = createApproximateSiteScenario(base, { seed: 7, motorcyclePercent: 100 });
    const routes = base.routes ?? [base.route];
    assert.ok(routes.some(route => route.motorcycle_allowed), `${key}: some route allows motorcycles`);
    assert.ok(motorcycles(all) > 0);
    assert.equal(all.arrivals.every(row => row.type === "motorcycle"), routes.every(route => route.motorcycle_allowed));
  }
});

test("a place's own value outranks its country's, and the run's own setting outranks both", async () => {
  const own = { ...placeById("place-london-bloomsbury"), vehicleMix: { motorcyclePercent: 0, provenance: "測試用地點紀錄" } };
  const placeRun = createApproximateSiteScenario(await plan("london", "mixed"), { seed: 42, mixPlace: own });
  assert.equal(motorcycles(placeRun), 0);
  assert.equal(placeRun.manifest.generation.motorcycle_mix.kind, "place");
  assert.equal(placeRun.manifest.generation.motorcycle_mix.label, "測試用地點紀錄");
  const override = createApproximateSiteScenario(await plan("london", "mixed"), { seed: 42, mixPlace: own, motorcyclePercent: 100 });
  assert.ok(motorcycles(override) > 0);
  assert.equal(override.manifest.generation.motorcycle_mix, undefined);
});

test("the preview states the share, its source and the number the run will use", async () => {
  const london = previewSiteScenario(await plan("london", "mixed"), { seed: 42, mixPlace: placeById("place-london-bloomsbury") });
  assert.equal(london.traffic.motorcyclePercent, 1);
  assert.equal(london.traffic.motorcycleMix.text, "機車比例 1%（英國道路交通統計 2023，可修改）");
  const taiwan = previewSiteScenario(await plan("a05", "mixed"), { seed: 42, mixPlace: placeById("place-a05") });
  assert.equal(taiwan.traffic.motorcyclePercent, undefined);
  assert.equal(taiwan.traffic.motorcycleMix.text, "機車比例約 33%（預設假設，台灣尚無可引用的車流比例，可修改）");
  const zero = previewSiteScenario(await plan("london", "mixed"), { seed: 42, motorcyclePercent: 0 });
  assert.equal(zero.traffic.motorcycleMix.text, "機車比例 0%（本次設定，不會有機車）");
});

test("CLI: --vehicle-mix-place is checked, applies only to an export, and the output says which share was used", async t => {
  const root = await mkdtemp(join(process.cwd(), ".junction-vehicle-mix-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cli = (...args) => spawnSync(process.execPath, ["research/site-scenario-cli.mjs", SITES.london.coords, "--osm", "research/fixtures/place-london-bloomsbury/osm.json",
    "--half-size", "80", "--driving-side", "left", ...args], { encoding: "utf8" });
  const unknown = cli("--approximate", "--output", join(root, "a"), "--vehicle-mix-place", "place-nowhere");
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /Unknown --vehicle-mix-place/u);
  const preview = cli("--vehicle-mix-place", "place-london-bloomsbury");
  assert.notEqual(preview.status, 0, "needs --output like the other traffic controls");
  const ok = cli("--approximate", "--output", join(root, "b"), "--traffic-profile", "mixed", "--vehicle-mix-place", "place-london-bloomsbury");
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout).motorcycle_mix, { text: "機車比例 1%（英國道路交通統計 2023，可修改）", kind: "jurisdiction", percent: 1 });
  const zero = cli("--approximate", "--output", join(root, "c"), "--traffic-profile", "mixed", "--motorcycle-percent", "0");
  assert.equal(JSON.parse(zero.stdout).motorcycle_mix.text, "機車比例 0%（本次設定，不會有機車）");
  const arrivals = JSON.parse(await readFile(join(root, "c", "arrivals.json"), "utf8"));
  assert.equal((arrivals.arrivals ?? arrivals).filter(row => row.type === "motorcycle").length, 0);
});
