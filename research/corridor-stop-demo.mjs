import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const STEP_NS = 100_000_000;
const STOP_SECONDS = 0.6;
const MINOR_MOVEMENT = "south-to-north";
const PRIORITY_MOVEMENT = "west-to-east";
const STOP_LINE = "south-stop-line";

function lane(id, centerline_m, successors = []) {
  return { id, centerline_m, successors, allowed_types: ["car"] };
}

function arrival(id, tick, start_lane_id, end_lane_id) {
  return { id, tick, type: "car", start_lane_id, end_lane_id, desired_mps: 8 };
}

function createScenario(withStop) {
  const caseId = withStop ? "stop-and-yield" : "yield-only";
  return {
    manifest: {
      schema_version: "0.1", scenario_id: `synthetic-stop-comparison-${caseId}`, site_id: "synthetic-stop-comparison",
      coordinate_frame: { axes: "ENU", origin: null }, step_ns: STEP_NS, duration_ticks: 440,
      source: { dataset: "synthetic", recording_id: "two-approach-intersection" },
      closed_loop: { model: "lane-following-v1" },
    },
    map: {
      topology_version: "connected-3d-v1",
      lanes: [
        lane("west", [[-60, 0, 0], [-5, 0, 0]], ["east"]),
        lane("east", [[5, 0, 0], [58, 0, 0]]),
        lane("south", [[0, -45, 0], [0, -5, 0]], ["north"]),
        lane("north", [[0, 5, 0], [0, 50, 0]]),
      ],
      movements: [
        { id: PRIORITY_MOVEMENT, incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[-5, 0, 0], [5, 0, 0]] },
        { id: MINOR_MOVEMENT, incoming_lane_id: "south", outgoing_lane_id: "north", path_m: [[0, -5, 0], [0, 5, 0]] },
      ],
      stop_lines: withStop ? [{ id: STOP_LINE, lane_id: "south", line_m: [[-1.75, -5, 0], [1.75, -5, 0]] }] : [],
      signal_groups: [],
      yield_rules: [{
        id: "minor-yields-to-main", movement_id: MINOR_MOVEMENT, priority_movement_ids: [PRIORITY_MOVEMENT],
        min_gap_s: 3, priority_lookahead_m: 40,
      }],
      ...(withStop ? { stop_controls: [{
        id: "south-stop-sign", movement_id: MINOR_MOVEMENT, stop_line_id: STOP_LINE, min_stop_s: STOP_SECONDS,
      }] } : {}),
    },
    arrivals: [
      arrival("minor-first", 1, "south", "north"),
      arrival("priority", 1, "west", "east"),
      arrival("minor-later", 220, "south", "north"),
    ],
  };
}

function measure(scenario) {
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeMovements: true });
  const trace = createHash("sha256");
  const movementEntries = [];
  const stopEvents = [];
  const completed = [];
  const waitTicks = Object.fromEntries(scenario.arrivals.map(({ id }) => [id, {}]));
  world.reset(scenario);
  let result;
  do {
    result = world.step();
    trace.update(JSON.stringify(result));
    audit.step(result.observation.agents);
    for (const agent of result.observation.agents) {
      const reason = agent.wait_reason;
      if (reason) waitTicks[agent.id][reason] = (waitTicks[agent.id][reason] ?? 0) + 1;
    }
    for (const event of result.events) {
      if (event.type === "despawn" && event.reason === "route_completed") completed.push(event.agent_id);
      if (event.type === "movement_enter") {
        movementEntries.push({ agent_id: event.agent_id, movement_id: event.movement_id, tick: event.tick });
      }
      if (event.type === "stop_sign_full_stop" || event.type === "stop_sign_pass") stopEvents.push(event);
    }
  } while (!result.done);
  return {
    movement_entries: movementEntries,
    stopped_ticks_by_agent_and_reason: waitTicks,
    stop_events: stopEvents,
    completed_ids: completed,
    footprint_audit: audit.result(),
    trace_sha256: trace.digest("hex"),
  };
}

export function runStopDemo() {
  const baseline = createScenario(false);
  return {
    experiment: "synthetic-stop-comparison",
    step_ns: STEP_NS,
    minimum_stop_s: STOP_SECONDS,
    shared_demand_sha256: createHash("sha256").update(JSON.stringify(baseline.arrivals)).digest("hex"),
    cases: { yield_only: measure(baseline), stop_and_yield: measure(createScenario(true)) },
  };
}

async function exportStopDemo(directory, comparison) {
  requireValid(directory.trim() !== "", "Expected a new directory for the STOP comparison");
  const destination = resolve(directory);
  await mkdir(destination);
  try {
    await writeCorridorPackage(createScenario(false), join(destination, "yield-only"));
    await writeCorridorPackage(createScenario(true), join(destination, "stop-and-yield"));
    const report = join(destination, "comparison.json");
    await writeFile(report, `${JSON.stringify(comparison, null, 2)}\n`, { flag: "wx" });
    return report;
  } catch (error) {
    await rm(destination, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { export: { type: "string" }, ...resultJsonOption } });
    const comparison = runStopDemo();
    const output = values.export === undefined ? JSON.stringify(comparison, null, 2) :
      await exportStopDemo(values.export, comparison);
    process.stdout.write(`${output}\n`);
    // The package holds both cases and their comparison, so the result is the whole comparison.
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values, report: () => comparison });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
