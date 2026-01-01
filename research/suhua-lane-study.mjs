import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { CorridorWorld } from "./corridor-world.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { requireValid } from "./road-map.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { selectSite } from "./site-selection.mjs";

const TUNNEL_WAY_ID = 1238863925;
const fixture = new URL("./fixtures/place-bridge-tunnel/", import.meta.url);
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function replay(scene, exposureTicks) {
  const world = new CorridorWorld();
  world.reset(scene);
  const lanes = new Map(scene.map.lanes.map(lane => [lane.id, lane]));
  const requests = new Map(scene.arrivals.map(row => [row.id, row]));
  const types = ["car", "motorcycle"];
  const outcome = Object.fromEntries(types.map(type => [type, { completed: 0, durationTicks: 0, tunnelLanes: new Set() }]));
  const trace = createHash("sha256");
  const yieldingAgents = new Set();
  let mixedTicks = 0;
  let sharedLaneTicks = 0;
  let overlapTicks = 0;
  let lastFinish = 0;
  let frame;
  for (let index = 0; index < exposureTicks; index++) {
    frame = world.step();
    trace.update(JSON.stringify(frame));
    const byLane = new Map();
    const insideTypes = new Set();
    const bodies = frame.observation.agents.map(footprint);
    if (bodies.some((body, i) => bodies.slice(i + 1).some(other => footprintsOverlap(body, other)))) overlapTicks++;
    for (const agent of frame.observation.agents) {
      if (lanes.get(agent.lane_id)?.source_way_id !== TUNNEL_WAY_ID) continue;
      if (!byLane.has(agent.lane_id)) byLane.set(agent.lane_id, new Set());
      byLane.get(agent.lane_id).add(agent.type);
      insideTypes.add(agent.type);
      outcome[agent.type].tunnelLanes.add(agent.lane_id);
    }
    if (insideTypes.size > 1) mixedTicks++;
    if ([...byLane.values()].some(group => group.size > 1)) sharedLaneTicks++;
    for (const { type, agent_id: id, tick } of frame.events) {
      if (type === "yield_wait") yieldingAgents.add(id);
      if (type !== "despawn") continue;
      const request = requests.get(id);
      outcome[request.type].completed++;
      outcome[request.type].durationTicks += tick - request.tick;
      lastFinish = tick;
    }
  }
  const dt = scene.manifest.step_ns / 1e9;
  return {
    tunnel_lanes: scene.map.lanes.filter(lane => lane.source_way_id === TUNNEL_WAY_ID).length,
    modelled_portal_yield_rules: scene.map.yield_rules?.length ?? 0,
    simultaneous_car_and_motorcycle_ticks: mixedTicks,
    same_lane_car_and_motorcycle_ticks: sharedLaneTicks,
    projected_body_overlap_ticks: overlapTicks,
    unique_agents_waiting_at_yield: yieldingAgents.size,
    final_completion_s: lastFinish * dt,
    by_type: Object.fromEntries(types.map(type => {
      const { completed, durationTicks, tunnelLanes } = outcome[type];
      return [type, { completed, mean_request_to_exit_s: completed ? durationTicks * dt / completed : null,
        observed_tunnel_lane_ids: [...tunnelLanes].sort() }];
    })),
    remaining: frame.observation.agents.length + Object.values(frame.observation.pending).reduce((sum, count) => sum + count, 0),
    trace_sha256: trace.digest("hex"),
  };
}

function queueStress(scene) {
  const { route } = scene.manifest.generation;
  const arrivals = Array.from({ length: 12 }, (_, i) => {
    const type = i % 2 ? "motorcycle" : "car";
    const laneIds = route.lane_ids_by_type[type];
    return { id: `pair-${i}`, tick: 50 + Math.floor(i / 2) * 20, type, start_lane_id: laneIds[0],
      end_lane_id: laneIds.at(-1), desired_mps: route.desired_mps };
  });
  return replay({ ...scene, arrivals }, scene.manifest.duration_ticks);
}

try {
  const [snapshot, design] = await Promise.all([readFile(new URL("osm.json", fixture)), readFile(new URL("cross-sections.json", fixture))]);
  const { area } = selectSite("24.2203678,121.689306", 150);
  const baseline = createApproximateSiteScenario(planSiteScenario(snapshot, area));
  const crossSection = createApproximateSiteScenario(planSiteScenario(snapshot, area, { crossSections: design }));
  const wholeDemand = scene => scene.arrivals.map(({ id, type, tick, desired_mps }) => ({ id, type, tick, desired_mps }));
  const demandHash = digest(wholeDemand(baseline));
  requireValid(demandHash === digest(wholeDemand(crossSection)), "The paired demand differs");
  const course = scene => {
    const lanes = new Map(scene.map.lanes.map(lane => [lane.id, lane]));
    return Object.entries(scene.manifest.generation.route.lane_ids_by_type).map(([type, ids]) => [
      type, ids.map(id => [lanes.get(id).source_segment_id, lanes.get(id).source_direction]),
    ]);
  };
  requireValid(digest(course(baseline)) === digest(course(crossSection)), "The paired source road sequences differ");
  const exposureTicks = Math.min(baseline.manifest.duration_ticks, crossSection.manifest.duration_ticks);
  console.log(JSON.stringify({
    method: "renshui-design-cross-section-pair-v1",
    area, source: baseline.manifest.source, cross_sections: crossSection.map.import_metadata.cross_sections,
    demand_sha256: demandHash, requests: baseline.arrivals.length, exposure_ticks: exposureTicks, step_ns: baseline.manifest.step_ns,
    baseline: replay(baseline, exposureTicks), cross_section: replay(crossSection, exposureTicks),
    synchronized_pairs: { pairs: 6, seconds_between_pairs: 2, result: queueStress(crossSection) },
  }, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
