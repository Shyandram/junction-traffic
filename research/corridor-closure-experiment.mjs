import { createHash } from "node:crypto";

import { createTunnelClosureScenario } from "./corridor-example.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const upstream = new Set(["town", "ramp", "bridge", "rural"]);

function measure(detourAvailable) {
  const scenario = createTunnelClosureScenario(detourAvailable);
  const { tick: start, until_tick: reopen } = scenario.manifest.closed_loop.experiment;
  const world = new CorridorWorld();
  const trace = createHash("sha256");
  const rerouted = new Set();
  const heldAtReopen = new Set();
  let recoveryTick = null;
  let requested = 0;
  let completed = 0;
  let peakQueue = 0;
  let peakBridge = 0;
  let safetyBrakes = 0;
  let result;
  world.reset(scenario);
  do {
    result = world.step();
    trace.update(JSON.stringify(result));
    const { tick, agents } = result.observation;
    if (tick >= start && tick <= reopen) {
      const queued = agents.filter(agent => upstream.has(agent.lane_id) &&
        (agent.wait_reason === "closure" || agent.wait_reason === "queue"));
      peakQueue = Math.max(peakQueue, queued.length);
      peakBridge = Math.max(peakBridge, queued.filter(agent => agent.lane_id === "bridge").length);
      if (tick === reopen) for (const agent of queued) heldAtReopen.add(agent.id);
    }
    for (const event of result.events) {
      if (event.type === "arrival_requested") requested++;
      if (event.type === "despawn") completed++;
      if (event.type === "route_changed") rerouted.add(event.agent_id);
      if (isCannotStopEvent(event)) safetyBrakes++;
      if (tick > reopen && event.type === "movement_enter" && event.movement_id === "tunnel-portal") {
        heldAtReopen.delete(event.agent_id);
      }
    }
    if (tick >= reopen && recoveryTick === null && heldAtReopen.size === 0) recoveryTick = tick;
  } while (!result.done);
  return {
    detour_available: detourAvailable, requested, completed, rerouted: rerouted.size, unfinished: requested - completed,
    peak_queue: peakQueue, peak_stopped_on_bridge: peakBridge,
    seconds_to_recover: recoveryTick === null ? null : (recoveryTick - reopen) * scenario.manifest.step_ns / 1e9,
    safety_brakes: safetyBrakes, trace_sha256: trace.digest("hex"),
  };
}

export function runClosureExperiment() {
  const { manifest } = createTunnelClosureScenario(false);
  const { lane_id, tick, until_tick } = manifest.closed_loop.experiment;
  return {
    experiment: "tunnel-closure", duration_s: manifest.duration_ticks * manifest.step_ns / 1e9,
    closure: { lane_id, from_s: tick * manifest.step_ns / 1e9, until_s: until_tick * manifest.step_ns / 1e9 },
    runs: [measure(false), measure(true)],
  };
}
