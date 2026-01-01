// Command-line entry for the Studio sandbox: one deterministic run -> a junction-result-v1 metrics file.
// The experiment runner spawns this once per run. It never prints to stdout; messages go to stderr.
//   node studio/lab/sandbox-run.mjs --scenario <id> --settings <json> --duration <s> --result-json <path> [--replay <path>]
// Exit codes: 0 ok, 2 usage error, 1 unexpected runtime error.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { DT, SandboxWorld } from "../sandbox/engine.js";
import { RIDER_OUTCOMES } from "../sandbox/rider.js";
import { SCENARIOS, settingsFor } from "../sandbox/scenarios.js";
import { flattenNumeric } from "./metrics.mjs";
import { RESULT_SCHEMA } from "./result.mjs";

export const MIN_DURATION_S = 10;
export const MAX_DURATION_S = 3600;

export const RIDER_OTHER = "other";

const UNITS = { averageSpeed: "m/s", meanTravel: "s", duration_s: "s" };

export class UsageError extends Error {
  exitCode = 2;
}

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const metric = (name, value) => ({ name, value, unit: UNITS[name] ?? "count", source: "sandbox" });

// Count events by type and rider outcomes by outcome id. Every known outcome is present (0 when absent) and an
// outcome outside RIDER_OUTCOMES lands in `other`, so sum(rider) always equals events.rider_outcome.
export function tallyEvents(events) {
  const counts = {};
  const rider = Object.fromEntries([...RIDER_OUTCOMES, RIDER_OTHER].map((id) => [id, 0]));
  for (const event of events) {
    counts[event.type] = (Object.hasOwn(counts, event.type) ? counts[event.type] : 0) + 1;
    if (event.type === "rider_outcome") rider[RIDER_OUTCOMES.includes(event.outcome) ? event.outcome : RIDER_OTHER]++;
  }
  return { events: counts, rider };
}

// scenario is an id from SCENARIOS; replay (truthy) also returns the recorded run as `jsonl`.
export function runSandbox({ scenario: scenarioId, settings = {}, durationS, replay = false }) {
  const scenario = SCENARIOS.find((s) => s.id === scenarioId);
  if (!scenario) throw new UsageError(`unknown scenario "${scenarioId}" (expected one of ${SCENARIOS.map((s) => s.id).join(", ")})`);
  if (!isPlainObject(settings)) throw new UsageError("settings must be a JSON object");
  if (typeof durationS !== "number" || !Number.isFinite(durationS) || durationS < MIN_DURATION_S || durationS > MAX_DURATION_S) {
    throw new UsageError(`duration must be a number between ${MIN_DURATION_S} and ${MAX_DURATION_S} seconds`);
  }

  // The epsilon keeps 60 / 0.05 style float noise from adding a step.
  const steps = Math.ceil(durationS / DT - 1e-9);
  // Frames are only recorded with a replay: without one, skip building observations altogether.
  // With one, keep every frame (the constructor records frame 0, then one per step).
  // Records written before vehicleDetail existed have no such key: they ran class bodies, so a missing key means "class"
  // here (settingsFor would otherwise fill in Studio's "variant" default and the record would no longer reproduce).
  // useEnvLegacy false (G27 1b R1, R6): a record depends on its settings only (behaviourLegacy, else "off"), never on the
  // JUNCTION_BEHAVIOUR_LEGACY test switch.
  const world = new SandboxWorld(scenario, settingsFor(scenario, { vehicleDetail: "class", ...settings, maxFrames: replay ? steps + 1 : 0 }),
    { useEnvLegacy: false });

  const seen = [];
  for (let i = 0; i < steps; i++) {
    const { events } = replay ? world.step() : world.step({ observe: false });
    if (events?.length) seen.push(...events);
  }
  const tally = tallyEvents(seen);

  const metrics = flattenNumeric(world.metrics()).metrics.map(({ name, value }) => metric(name, value));
  // Only event types that occurred; absent ones are zero-filled at aggregation. The rider vocabulary is fixed, so it is always complete.
  for (const type of Object.keys(tally.events).sort()) metrics.push(metric(`events.${type}`, tally.events[type]));
  for (const id of Object.keys(tally.rider)) metrics.push(metric(`rider.${id}`, tally.rider[id]));
  // Simulated time actually reached; rounded so steps * DT float noise does not leak into the record.
  metrics.push(metric("duration_s", Math.round(steps * DT * 1e6) / 1e6));
  return replay ? { metrics, jsonl: world.toJsonl() } : { metrics };
}

// Write next to the target and rename, so a reader never sees a half-written file.
function writeAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const draft = `${path}.tmp`;
  writeFileSync(draft, text);
  renameSync(draft, path);
}

function parseCli(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        scenario: { type: "string" }, settings: { type: "string" }, duration: { type: "string" },
        "result-json": { type: "string" }, replay: { type: "string" },
      },
      allowPositionals: false,
    }));
  } catch (error) {
    throw new UsageError(error.message);
  }
  if (!values.scenario) throw new UsageError("--scenario is required");
  if (!values["result-json"]) throw new UsageError("--result-json is required");
  if (values.duration === undefined || values.duration.trim() === "") throw new UsageError("--duration is required");
  let settings = {};
  if (values.settings !== undefined) {
    try { settings = JSON.parse(values.settings); } catch { throw new UsageError("--settings is not valid JSON"); }
  }
  return {
    scenario: values.scenario, settings, durationS: Number(values.duration),
    resultPath: values["result-json"], replayPath: values.replay,
  };
}

export function main(argv) {
  try {
    const { scenario, settings, durationS, resultPath, replayPath } = parseCli(argv);
    const { metrics, jsonl } = runSandbox({ scenario, settings, durationS, replay: replayPath !== undefined });
    if (replayPath !== undefined) writeAtomic(replayPath, jsonl);
    writeAtomic(resultPath, `${JSON.stringify({ schema: RESULT_SCHEMA, metrics })}\n`);
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`sandbox-run: ${error.message}\n`);
      return error.exitCode;
    }
    process.stderr.write(`sandbox-run: ${error?.stack ?? error}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
