import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";

const invalidDouble = -1073741824;
const hash = data => createHash("sha256").update(data).digest("hex");
const validId = value => typeof value === "string" && value.length > 0 && value.trim() === value;
const position = value => Number.isFinite(value) && value >= 0;
const positive = value => Number.isFinite(value) && value > 0;
const digestPattern = /^[a-f0-9]{64}$/;

function validatePlan(stages) {
  if (!Array.isArray(stages) || stages.length < 2 || stages[0]?.kind !== "walk" || !positive(stages[0].speed_mps)) return false;
  return stages.every((stage, index) => {
    if (!stage || !Array.isArray(stage.edges) || !stage.edges.length || !stage.edges.every(validId) || !position(stage.arrival_pos_m)) return false;
    const previous = stages[index - 1];
    if (previous && (stage.edges[0] !== previous.edges.at(-1) ||
      (stage.kind === "walk" ? stage.departure_pos_m : stage.arrival_pos_m) !== previous.arrival_pos_m)) return false;
    if (stage.kind === "wait") return Object.keys(stage).length === 5 && stage.edges.length === 1 && positive(stage.duration_s) && validId(stage.activity);
    return stage.kind === "walk" && position(stage.departure_pos_m) && Object.keys(stage).length === 5 &&
      (positive(stage.speed_mps) && stage.duration_s === undefined || positive(stage.duration_s) && stage.speed_mps === undefined);
  });
}

/** Read hidden stage settings from the authored manifest, then pin it to the actual launch's SUMO route file. */
export async function readPedestrianPlan({ manifestPath, sha256 }) {
  const bytes = await readFile(manifestPath);
  if (!digestPattern.test(sha256) || hash(bytes) !== sha256) throw new Error("Pedestrian plan manifest digest does not match its trusted reference");
  const manifest = JSON.parse(bytes);
  if (manifest?.schema !== "sumo-pedestrian-plan-v1" || !digestPattern.test(manifest.route_sha256) || !Array.isArray(manifest.persons)) {
    throw new Error("Invalid pedestrian continuation manifest");
  }
  const plans = new Map();
  for (const person of manifest.persons) {
    const { id, stages } = person ?? {};
    if (!validId(id) || plans.has(id) || !validatePlan(stages)) throw new Error(`Invalid pedestrian continuation plan for ${id}`);
    plans.set(id, stages);
  }
  return Object.freeze({ sha256,
    stagesFor(id) { return structuredClone(plans.get(id)); },
    async verifyLaunch(traci) {
      const config = traci.launchConfig;
      if (!config?.pinRoute || config.routeSha256 !== manifest.route_sha256) {
        throw new Error("Pedestrian continuation route file differs from the trusted plan at SUMO launch");
      }
      if (hash(await readFile(config.routePath)) !== config.routeSha256) {
        throw new Error("Pedestrian continuation route file differs from the trusted plan");
      }
    },
  });
}

export function matchesPedestrianStage(native, plan) {
  if (!isDeepStrictEqual(native.edges, plan.edges) || native.arrival_pos_m !== plan.arrival_pos_m || native.destination_stop_id !== "") return false;
  if (plan.kind === "wait") return native.type === 1 && native.departure_pos_m === invalidDouble &&
    native.travel_time_s === plan.duration_s && native.description === `waiting (${plan.activity})`;
  return native.type === 2 && native.departure_pos_m === plan.departure_pos_m && native.description === "walking";
}
