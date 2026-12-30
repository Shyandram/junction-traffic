// settings.driverSpread (off): drivers differ only where a signed rule has a sourced distribution (site-driver-spread.mjs).
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { MOTORCYCLE_GAP } from "./site-driver-spread.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { selectSite } from "./site-selection.mjs";

const node = (id, lat, lon, tags) => ({ type: "node", id, lat, lon, tags });
const way = (id, nodes) => ({ type: "way", id, nodes, tags: { highway: "secondary", lanes: "2" } });
const bytes = new TextEncoder().encode(JSON.stringify({ version: 0.6, elements: [
  node(1, 0, -0.0008), node(2, 0, 0, { highway: "traffic_signals" }), node(3, 0, 0.0008), node(4, 0.0008, 0), node(5, -0.0008, 0),
  way(1, [1, 2]), way(2, [2, 3]), way(3, [2, 4]), way(4, [2, 5]) ] }));
const build = settings => createApproximateSiteScenario(planSiteScenario(bytes, selectSite("0,0", 100).area, {}),
  { seed: 3, motorcyclePercent: 50, ...settings });

// The package without the two things the setting may write.
function without(scenario) {
  const { behaviour_source, ...closedLoop } = scenario.manifest.closed_loop;
  return { map: scenario.map, manifest: { ...scenario.manifest, closed_loop: closedLoop },
    arrivals: scenario.arrivals.map(({ profile, ...arrival }) => arrival) };
}

test("off, every driver of a class is the same", () => {
  const off = build({});
  assert.ok(off.arrivals.every(arrival => !arrival.profile));
  assert.equal(off.manifest.closed_loop.behaviour_source, undefined);
  assert.equal(off.manifest.closed_loop.behaviour.yellow_decision.model, "cannot-stop-goes-v1");
});

test("on, motorcyclists stop at their own gap and nothing else changes", () => {
  const off = build({}), on = build({ driverSpread: true });
  const riders = on.arrivals.filter(arrival => arrival.type === "motorcycle");
  assert.ok(riders.length > 3 && on.arrivals.some(arrival => arrival.type === "car"));
  assert.ok(new Set(riders.map(arrival => arrival.profile.gap_m)).size > 3, "they differ");
  for (const { profile } of riders) {
    assert.deepEqual({ ...profile, gap_m: 0 }, { acceleration_mps2: 3, braking_mps2: 3.5, gap_m: 0, leader_headway_s: 1 });
  }
  assert.ok(on.arrivals.every(arrival => arrival.type === "motorcycle" || !arrival.profile));
  assert.equal(on.manifest.closed_loop.behaviour_source, "library-v1");
  // The signed yellow-light draw (D24) would replace the rule approved on 2026-12-23 (one that cannot stop goes through without a
  // violation), so it is not written until the core can do both.
  assert.equal(on.manifest.closed_loop.behaviour.yellow_decision.model, "cannot-stop-goes-v1");
  assert.deepEqual(without(on), without(off), "the same traffic, under the same scenario id");
});

test("the gap is the registered estimate", async () => {
  const set = JSON.parse(await readFile(new URL("./v09/results/param-set-v1.json", import.meta.url), "utf8"));
  const { note, ...entry } = set.entries.find(row => row.quantity === "gap" && row.key === "motorcycle");
  assert.deepEqual(MOTORCYCLE_GAP, entry);
});

test("the same seed gives the same drivers, another seed others", () => {
  const gaps = seed => build({ driverSpread: true, seed }).arrivals.filter(a => a.profile).map(a => a.profile.gap_m);
  assert.deepEqual(gaps(3), gaps(3));
  assert.notDeepEqual(gaps(3), gaps(4));
});

test("the core takes the package", { skip: !process.env.JUNCTION_CORE_CLI }, async t => {
  const root = await mkdtemp(join(tmpdir(), "spread-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifest = await writeCorridorPackage(build({ driverSpread: true }), join(root, "package"));
  const result = spawnSync(process.env.JUNCTION_CORE_CLI, [manifest, "--record-stride", "100"], { encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(result.status, 0, result.stderr);
});
