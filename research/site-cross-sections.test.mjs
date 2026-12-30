import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { CorridorWorld } from "./corridor-world.mjs";
import { createLaneNetwork } from "./road-map.mjs";
import { planSiteScenario, createApproximateSiteScenario } from "./site-scenario.mjs";
import { selectSite } from "./site-selection.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";

const base = "research/fixtures/place-bridge-tunnel";
const area = selectSite("24.2203678,121.689306", 150).area;
const tunnel = 1238863925;
const bridge = 395300460;

test("binds the design cross-section to the source snapshot and routes each modelled type through its own tunnel lane", async () => {
  const [source, crossSections] = await Promise.all([readFile(`${base}/osm.json`), readFile(`${base}/cross-sections.json`)]);
  const plan = planSiteScenario(source, area, { crossSections });
  assert.equal(plan.canExport, true);
  const { map, route } = plan;
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  for (const direction of ["forward", "backward"]) {
    const section = map.lanes.filter(lane => lane.source_way_id === tunnel && lane.source_direction === direction);
    assert.deepEqual(section.map(lane => lane.width_m), [3.5, 2]);
    assert.deepEqual(section.map(lane => lane.allowed_types), [["car"], ["motorcycle"]]);
    assert.deepEqual(section.map(lane => lane.design_offset_m), [-2.55, -5.3]);
    assert(section.every(lane => lane.left_boundary_m.length > 1 && lane.right_boundary_m.length > 1));
  }
  assert(map.lanes.filter(lane => lane.source_way_id === bridge).every(lane => !lane.design_offset_m));
  const northBridge = map.lanes.find(lane => lane.source_way_id === bridge && lane.source_direction === "backward");
  const northTunnel = map.lanes.filter(lane => lane.source_way_id === tunnel && lane.source_direction === "backward");
  const network = createLaneNetwork(map);
  assert(northTunnel.every(lane => northBridge.successors.includes(lane.id)));
  assert.equal(network.findRoute(northBridge.id, northTunnel[1].id, "car"), null);
  assert.equal(map.yield_rules.length, 1);
  assert.deepEqual(route.lane_ids_by_type.motorcycle.map(id => lanes.get(id).source_segment_id),
    route.lane_ids.map(id => lanes.get(id).source_segment_id));
  assert(!route.lane_ids_by_type.motorcycle.includes(route.lane_ids[0]));

  const baseline = createApproximateSiteScenario(planSiteScenario(source, area));
  const upgraded = createApproximateSiteScenario(plan);
  const demand = scene => scene.arrivals.map(({ id, type, tick, desired_mps }) => ({ id, type, tick, desired_mps }));
  assert.deepEqual(demand(upgraded), demand(baseline));
  assert.notEqual(upgraded.manifest.scenario_id, baseline.manifest.scenario_id);
  const core = new CorridorWorld();
  core.reset(upgraded);
  const completed = new Set();
  const tunnelAgents = new Map();
  let frame;
  do {
    frame = core.step();
    for (const agent of frame.observation.agents) {
      const lane = lanes.get(agent.lane_id);
      if (lane?.source_way_id !== tunnel) continue;
      assert.deepEqual(lane.allowed_types, [agent.type]);
      tunnelAgents.set(agent.id, agent.type);
    }
    const bodies = frame.observation.agents.map(footprint);
    assert(!bodies.some((body, index) => bodies.slice(index + 1).some(other => footprintsOverlap(body, other))));
    for (const event of frame.events) if (event.type === "despawn") completed.add(event.agent_id);
  } while (!frame.done);
  assert.equal(completed.size, 12);
  assert.deepEqual([...tunnelAgents.values()].filter(type => type === "motorcycle").length, 4);
  assert.deepEqual([...tunnelAgents.values()].filter(type => type === "car").length, 8);
  assert.deepEqual(planSiteScenario(source, area, { crossSections }), plan);

  const altered = Buffer.concat([source, Buffer.from(" ")]);
  assert.throws(() => planSiteScenario(altered, area, { crossSections }), /cross-section.*snapshot/i);
});

test("CLI loads the cross-section and preserves evidence in the scene preview", () => {
  const result = spawnSync(process.execPath, ["research/site-scenario-cli.mjs", "24.2203678,121.689306",
    "--osm", `${base}/osm.json`, "--cross-sections", `${base}/cross-sections.json`, "--map"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const { map, diagnostics } = JSON.parse(result.stdout);
  assert.deepEqual(map.import_metadata.cross_sections.applied_way_ids, [tunnel]);
  assert(map.import_metadata.vertical_profiles.applied_way_ids.includes(tunnel));
  assert(!diagnostics.some(row => row.code === "estimated_vertical_profile"));
});

test("the offline paired benchmark separates the mixed stream and actively yields under synchronized portal arrivals", () => {
  const result = spawnSync(process.execPath, ["research/suhua-lane-study.mjs"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert(report.baseline.same_lane_car_and_motorcycle_ticks > 0);
  assert(report.cross_section.simultaneous_car_and_motorcycle_ticks > 0);
  assert.equal(report.cross_section.same_lane_car_and_motorcycle_ticks, 0);
  const stress = report.synchronized_pairs.result;
  assert(stress.unique_agents_waiting_at_yield > 0);
  assert.equal(stress.by_type.car.completed, 6);
  assert.equal(stress.by_type.motorcycle.completed, 6);
  assert.equal(stress.projected_body_overlap_ticks, 0);
  assert.equal(stress.remaining, 0);
});
