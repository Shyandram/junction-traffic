import { createHash } from "node:crypto";
import { isDeepStrictEqual, parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";
import { indexIds, requireValid } from "./road-map.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const COPY_SPACING_TICKS = 4;
const usage = "Usage: node research/amit-turn-conflict-stress.mjs <uniform-manifest> <typed-manifest> --movement ID --multiplier N --scope all|right";

function demandUnderStress(arrivals, isRight, duration, multiplier, scope) {
  const stressed = arrivals.flatMap(request => {
    if (scope === "right" && !isRight(request)) return [request];
    const copies = Math.min(multiplier - 1, Math.floor((duration - request.tick) / COPY_SPACING_TICKS));
    return [request, ...Array.from({ length: copies }, (_, index) => {
      const copy = index + 1;
      return { ...request, id: `stress:${copy}:${request.id}`, tick: request.tick + copy * COPY_SPACING_TICKS };
    })];
  });
  indexIds(stressed, "stress request");
  return stressed;
}

function run(scenario, movementId, rightIds) {
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeMovements: true, captureWitnesses: true, sweptActor: agent => rightIds.has(agent.id) });
  world.reset(scenario);
  let entered = 0, completed = 0, rightEntered = 0, rightCompleted = 0, rightPasses = 0;
  const safetyBrakes = new Map();
  let result;
  do {
    result = world.step();
    audit.step(result.observation.agents);
    for (const event of result.events) {
      const right = rightIds.has(event.agent_id);
      if (event.type === "spawn") {
        entered++;
        if (right) rightEntered++;
      } else if (event.type === "despawn") {
        completed++;
        if (right) rightCompleted++;
      } else if (event.type === "signal_pass" && right && event.movement_id === movementId) {
        rightPasses++;
      } else if (isCannotStopEvent(event)) {
        safetyBrakes.set(event.reason, (safetyBrakes.get(event.reason) ?? 0) + 1);
      }
    }
  } while (!result.done);
  const active = result.observation.agents;
  const inNetwork = active.length;
  const rightInNetwork = active.filter(agent => rightIds.has(agent.id)).length;
  requireValid(entered === completed + inNetwork && rightEntered === rightCompleted + rightInNetwork,
    "Stress request accounting does not balance");
  return { entered, completed, in_network: inNetwork, pending: scenario.arrivals.length - entered,
    right_turn: { entered: rightEntered, completed: rightCompleted, in_network: rightInNetwork,
      pending: rightIds.size - rightEntered, signal_passes: rightPasses },
    safety_brakes_by_reason: Object.fromEntries(safetyBrakes), footprints: audit.result() };
}

export function compareAmitTurnConflictStress(uniform, typed, { movementId, multiplier, scope }) {
  requireValid(Number.isSafeInteger(multiplier) && multiplier >= 1 && ["all", "right"].includes(scope),
    "Expected a positive integer demand multiplier and scope all or right");
  const { path_conflicts: uniformConflicts, ...uniformMap } = uniform.map;
  const { path_conflicts: typedConflicts, ...typedMap } = typed.map;
  requireValid(isDeepStrictEqual(uniformMap, typedMap), "Stress scenarios must use the same map geometry");
  const { manifest: { scenario_id: uniformId, ...uniformManifest }, map: _uniform, ...uniformInput } = uniform;
  const { manifest: { scenario_id: typedId, ...typedManifest }, map: _typed, ...typedInput } = typed;
  requireValid(isDeepStrictEqual(uniformManifest, typedManifest) && isDeepStrictEqual(uniformInput, typedInput),
    "Stress scenarios must use the same timing and demand");
  const movement = uniformMap.movements.find(row => row.id === movementId);
  requireValid(movement, "Unknown right turn movement for stress comparison");
  const isTurnConflict = row => row.paths.some(path => path.some(part => part.movement_id === movementId));
  const uniformTurn = uniformConflicts?.filter(isTurnConflict);
  const typedTurn = typedConflicts?.filter(isTurnConflict);
  requireValid(uniformTurn?.length > 0 && typedTurn?.length > 0 &&
    uniformTurn.every(row => row.vehicle_types === undefined) && typedTurn.every(row => row.vehicle_types !== undefined) &&
    isDeepStrictEqual(uniformConflicts.filter(row => !isTurnConflict(row)), typedConflicts.filter(row => !isTurnConflict(row))),
  "Stress scenarios must differ only in uniform versus typed right turn conflicts");
  const isRight = row => row.start_lane_id === movement.incoming_lane_id && row.end_lane_id === movement.outgoing_lane_id;
  const duration = uniform.manifest.duration_ticks;
  requireValid(uniform.arrivals.some(isRight) && uniform.arrivals.every(row => row.tick <= duration),
    "Expected direct right turn demand within the stress scenario window");
  const arrivals = demandUnderStress(uniform.arrivals, isRight, duration, multiplier, scope);
  const rightIds = new Set(arrivals.filter(isRight).map(row => row.id));
  const demand_sha256 = createHash("sha256").update(JSON.stringify(arrivals)).digest("hex");
  return { scope, multiplier, copy_spacing_ticks: COPY_SPACING_TICKS, demand_sha256, requested: arrivals.length, right_turn_requested: rightIds.size,
    uniform: run({ ...uniform, arrivals }, movementId, rightIds),
    typed: run({ ...typed, arrivals }, movementId, rightIds) };
}

if (import.meta.main) {
  try {
    const { positionals, values } = parseArgs({ allowPositionals: true, options: {
      movement: { type: "string" }, multiplier: { type: "string" }, scope: { type: "string" },
    } });
    requireValid(positionals.length === 2 && values.movement && values.multiplier && values.scope, usage);
    const [uniform, typed] = await Promise.all(positionals.map(loadCorridorScenario));
    const report = compareAmitTurnConflictStress(uniform, typed, { movementId: values.movement, multiplier: Number(values.multiplier), scope: values.scope });
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
