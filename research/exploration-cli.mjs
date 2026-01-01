import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, link, open, readFile, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { generateCorridorChunk } from "./corridor-chunks.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createExplorationTrial, HybridCorridorWorld, MAX_EXTENSION_CHUNKS, runExplorationComparison } from "./exploration-corridor.mjs";
import { isRecord } from "./road-map.mjs";
import { streamWorld } from "./world-stream.mjs";
import { resultJsonOption, streamCollector, writeResultJson } from "./result-json.mjs";

const usage = `Usage: node research/exploration-cli.mjs [--seed 47] --chunk INDEX
       node research/exploration-cli.mjs [SCENARIO_OPTIONS] [--stream | --export-full NEW_DIRECTORY]
       node research/exploration-cli.mjs [SCENARIO_OPTIONS] --checkpoint NEW_PATH --at TICK [--actions PATH]
       node research/exploration-cli.mjs --resume PATH [--actions PATH] [--checkpoint NEW_PATH --at TICK | --stream]

Scenario options: --seed N --from INDEX --chunks N --micro-from INDEX --micro-chunks N
                  --merge INDEX --extend TICK:COUNT --move TICK:INDEX --open --allow-extension
                  --meso fifo|ltm (default fifo: the FIFO meso stays the default until M2)
Actions use decision ticks. A checkpoint at TICK includes actions at earlier ticks.`;
const unavailableLink = new Set(["EACCES", "ENOSYS", "ENOTSUP", "EOPNOTSUPP", "EPERM", "EXDEV"]);

function index(value, name, fallback) {
  if (value === undefined) return fallback;
  if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(`Expected an integer for --${name}`);
  return Number(value);
}

function windowMove(value) {
  const match = /^(\d+):(-?\d+)$/.exec(value);
  if (!match) throw new Error("Expected --move TICK:INDEX");
  return { tick: index(match[1], "move tick"), micro_from: index(match[2], "move index") };
}

function corridorExtension(value) {
  const match = /^(\d+):(\d+)$/.exec(value);
  if (!match) throw new Error("Expected --extend TICK:COUNT");
  return { tick: index(match[1], "extension tick"), chunks: index(match[2], "extension count") };
}

function validateMode(values, tokens) {
  const names = tokens.filter(token => token.kind === "option").map(token => token.name);
  const single = names.filter(name => name !== "move" && name !== "extend");
  if (values.help || new Set(single).size !== single.length ||
      (values.chunk !== undefined && names.some(name => name !== "chunk" && name !== "seed"))) throw new Error(usage);

  const capturing = values.checkpoint !== undefined;
  const resuming = values.resume !== undefined;
  if (capturing !== (values.at !== undefined)) throw new Error("Use --checkpoint NEW_PATH and --at TICK together");
  if (resuming && names.some(name => !["resume", "checkpoint", "at", "actions", "stream"].includes(name))) {
    throw new Error("--resume uses the scenario from the checkpoint");
  }
  if (capturing && (values.stream || values["export-full"] !== undefined)) {
    throw new Error("Choose one of --checkpoint, --stream and --export-full");
  }
  if (values.actions !== undefined && !capturing && !resuming) {
    throw new Error("--actions requires --checkpoint or --resume");
  }
  if (values["export-full"] !== undefined && (values.stream || values.move || values.extend || values["allow-extension"])) {
    throw new Error(usage);
  }
}

async function readJson(path, kind) {
  const data = await readFile(path, "utf8");
  try {
    return JSON.parse(data.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`Invalid ${kind} JSON in ${path}`, { cause: error });
  }
}

async function loadActions(path, startTick, durationTicks) {
  const entries = await readJson(path, "actions");
  if (!Array.isArray(entries)) throw new Error("Expected an array of actions in --actions");

  const actions = new Map();
  let previousTick = -1;
  for (const [position, entry] of entries.entries()) {
    if (!isRecord(entry)) throw new Error(`Expected an action object at row ${position + 1}`);
    const { tick, ...action } = entry;
    if (!Number.isSafeInteger(tick) || tick < 0 || tick >= durationTicks) {
      throw new Error(`Invalid action tick ${JSON.stringify(tick)} at row ${position + 1}`);
    }
    if (tick < startTick) throw new Error(`Action tick ${tick} is before the starting tick ${startTick}`);
    if (tick <= previousTick) throw new Error("Action ticks must be strictly increasing");
    const keys = Object.keys(action);
    if (!keys.length || keys.some(key => key !== "window_index" && key !== "extend_chunks")) {
      throw new Error(`Expected window_index or extend_chunks for the action at tick ${tick}`);
    }
    if (Object.hasOwn(action, "window_index") && !Number.isSafeInteger(action.window_index)) {
      throw new Error(`Expected an integer window_index for the action at tick ${tick}`);
    }
    if (Object.hasOwn(action, "extend_chunks") && (!Number.isSafeInteger(action.extend_chunks) ||
        action.extend_chunks < 1 || action.extend_chunks > MAX_EXTENSION_CHUNKS)) {
      throw new Error(`Expected extend_chunks from 1 to ${MAX_EXTENSION_CHUNKS} for the action at tick ${tick}`);
    }
    actions.set(tick, action);
    previousTick = tick;
  }
  return actions;
}

async function writeCheckpoint(path, checkpoint) {
  const destination = resolve(path);
  const draft = join(dirname(destination), `.exploration-${randomUUID()}.tmp`);
  const contents = `${JSON.stringify(checkpoint, null, 2)}\n`;
  const file = await open(draft, "wx");
  try {
    try {
      await file.writeFile(contents, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    try {
      await link(draft, destination).catch(error => {
        if (!unavailableLink.has(error.code)) throw error;
        return copyFile(draft, destination, constants.COPYFILE_EXCL);
      });
    } catch (error) {
      if (error.code === "EEXIST") throw new Error(`Checkpoint destination already exists at ${destination}`, { cause: error });
      throw error;
    }
  } finally {
    await unlink(draft).catch(() => {});
  }
  return destination;
}

async function runCheckpointMode(values, trial) {
  const world = new HybridCorridorWorld();
  const observation = values.resume === undefined ? world.reset(trial) : world.restore(await readJson(values.resume, "checkpoint"));
  const scene = world.getScene();
  const duration = scene.manifest.duration_ticks;
  const actions = values.actions === undefined ? undefined : await loadActions(values.actions, observation.tick, duration);
  if (values.checkpoint === undefined) {
    await streamWorld(world, undefined, { observation, scene, actions: actions && (tick => actions.get(tick)) });
    return;
  }

  const at = index(values.at, "at");
  if (at < observation.tick || at > duration) {
    throw new Error(`Expected --at between the starting tick ${observation.tick} and final tick ${duration}`);
  }
  for (let tick = observation.tick; tick < at; tick++) world.step(actions?.get(tick));
  console.log(await writeCheckpoint(values.checkpoint, world.checkpoint()));
}

try {
  const { values, tokens } = parseArgs({ tokens: true, options: {
    help: { type: "boolean" }, seed: { type: "string" }, chunk: { type: "string" }, from: { type: "string" },
    chunks: { type: "string" }, "micro-from": { type: "string" }, "micro-chunks": { type: "string" }, merge: { type: "string" },
    open: { type: "boolean" }, stream: { type: "boolean" }, "export-full": { type: "string" }, move: { type: "string", multiple: true },
    extend: { type: "string", multiple: true }, "allow-extension": { type: "boolean" }, meso: { type: "string" },
    checkpoint: { type: "string" }, at: { type: "string" }, resume: { type: "string" }, actions: { type: "string" }, ...resultJsonOption,
  } });
  if (values.help && tokens.length === 1) console.log(usage);
  else {
    validateMode(values, tokens);
    const seed = index(values.seed, "seed", 47);
    if (values.chunk !== undefined) console.log(JSON.stringify(generateCorridorChunk({ seed, index: index(values.chunk, "chunk") }), null, 2));
    else if (values.resume !== undefined) await runCheckpointMode(values);
    else {
      const trial = createExplorationTrial({ seed, from: index(values.from, "from", -5), chunks: index(values.chunks, "chunks", 11),
        microFrom: index(values["micro-from"], "micro-from"), microChunks: index(values["micro-chunks"], "micro-chunks", 4),
        closure: !values.open, windowMoves: (values.move ?? []).map(windowMove), mergeIndex: index(values.merge, "merge"),
        extensions: (values.extend ?? []).map(corridorExtension), allowExtension: values["allow-extension"],
        ...(values.meso === undefined ? {} : { mesoModel: values.meso }) });
      if (values.checkpoint !== undefined) await runCheckpointMode(values, trial);
      else if (values.stream) {
        const collector = streamCollector();
        await streamWorld(new HybridCorridorWorld(), trial, { onFrame: collector.onFrame });
        await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values, report: collector.report });
      }
      else if (values["export-full"] !== undefined) console.log(await writeCorridorPackage(trial.fullScenario, values["export-full"]));
      else {
        const report = runExplorationComparison(trial);
        console.log(JSON.stringify(report, null, 2));
        await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values, report: () => report, exclude: ["seed"] });
      }
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
