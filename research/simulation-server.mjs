import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { ClosedLoopWorld, createCapacityScenario } from "./closed-loop.mjs";
import { InvalidBoundaryAction, SYNCHRONOUS_ACTION_FIELDS, SYNCHRONOUS_BOUNDARY } from "./corridor-boundary.mjs";
import { CHUNK_INDEX_LIMIT } from "./corridor-chunks.mjs";
import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";
import { createExplorationTrial, EXTENSION_CHUNK_LIMIT, HybridCorridorWorld, InvalidExplorationAction,
  MAX_EXTENSION_CHUNKS } from "./exploration-corridor.mjs";
import { readJson } from "./scene-input.mjs";
import { frameMessage, initialFrame, sceneMessage } from "./world-stream.mjs";

const viewerFiles = new Map([
  ["/", ["./viewer/index.html", "text/html; charset=utf-8"]],
  ["/viewer.css", ["./viewer/viewer.css", "text/css; charset=utf-8"]],
  ["/viewer.js", ["./viewer/viewer.js", "text/javascript; charset=utf-8"]],
]);
const actions = new Set(["play", "pause", "step", "reset"]);
const maxBodyBytes = 4096;
const boundaryBodyBytes = 64 * 1024;
const boundaryPhysicsBodyBytes = 256 * 1024;
const eventHistoryTicks = 512;

class CommandError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readEventTick(value, name) {
  const tick = Number(value);
  if (!/^\d+$/.test(value ?? "") || !Number.isSafeInteger(tick)) {
    throw new CommandError(400, `${name} must be a nonnegative safe integer.`);
  }
  return tick;
}

function send(response, status, content, type = "application/json; charset=utf-8") {
  const body = type.startsWith("application/json") ? JSON.stringify(content) : content;
  response.writeHead(status, {
    "Content-Type": type, "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  });
  response.end(body);
}

async function readCommand(request, mode, boundary) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new CommandError(415, "Commands require application/json.");
  }
  const limit = boundary ? boundaryPhysicsBodyBytes : maxBodyBytes;
  if (Number(request.headers["content-length"]) > limit) {
    request.resume();
    throw new CommandError(413, `Command exceeds ${limit} bytes.`);
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length <= limit) chunks.push(chunk);
  }
  if (length > limit) throw new CommandError(413, `Command exceeds ${limit} bytes.`);
  let command;
  try {
    command = JSON.parse(Buffer.concat(chunks));
  } catch {
    throw new CommandError(400, "Malformed JSON command.");
  }
  if (boundary && length > boundaryBodyBytes &&
    !(command?.action === "step" && command.physics !== null && typeof command.physics === "object" && !Array.isArray(command.physics))) {
    throw new CommandError(413, `Command exceeds ${boundaryBodyBytes} bytes.`);
  }
  if (!command || !actions.has(command.action) || !Number.isSafeInteger(command.revision) ||
      command.revision < 0 || typeof command.session_id !== "string" || command.session_id.length === 0) {
    throw new CommandError(400, "Expected a session ID, action and nonnegative revision.");
  }
  const keys = ["action", "revision", "session_id"];
  const capacityReset = command.action === "reset" && mode === "capacity";
  if (capacityReset) keys.push("capacity", "seed");
  if (command.action === "step" && boundary) keys.push(...SYNCHRONOUS_ACTION_FIELDS);
  if (command.action === "step" && mode === "exploration") {
    keys.push("window_index", "extend_chunks");
    if (Object.hasOwn(command, "window_index") && Object.hasOwn(command, "extend_chunks")) {
      throw new CommandError(400, "Choose either a window shift or an extension.");
    }
    if (Object.hasOwn(command, "extend_chunks") && (!Number.isSafeInteger(command.extend_chunks) ||
        command.extend_chunks < 1 || command.extend_chunks > MAX_EXTENSION_CHUNKS)) {
      throw new CommandError(400, `Extension must append 1 to ${MAX_EXTENSION_CHUNKS} chunks.`);
    }
  }
  if (Object.keys(command).some(key => !keys.includes(key))) throw new CommandError(400, "Unexpected command field.");
  if (capacityReset && (!Object.hasOwn(command, "capacity") || !Object.hasOwn(command, "seed"))) {
    throw new CommandError(400, "Reset requires capacity and seed.");
  }
  return command;
}

export function createSimulationServer({ scenario: corridor, exploration, checkpoint, ...settings } = {}) {
  const sessionId = randomUUID();
  if ([corridor, exploration, checkpoint].filter(source => source !== undefined).length > 1) {
    throw new TypeError("Choose one simulation scenario or checkpoint.");
  }
  const mode = exploration !== undefined || checkpoint !== undefined ? "exploration" : corridor !== undefined ? "corridor" : "capacity";
  const boundary = corridor?.manifest?.closed_loop?.boundary_exchange === SYNCHRONOUS_BOUNDARY;
  const World = mode === "exploration" ? HybridCorridorWorld : mode === "corridor" ? CorridorWorld : ClosedLoopWorld;
  const savedCheckpoint = structuredClone(checkpoint);
  let scenario = mode === "capacity" ? createCapacityScenario(settings) : structuredClone(exploration ?? corridor);
  let { world, scene, frame } = start(scenario);
  let status = frame.done ? "completed" : "paused";
  let revision = 0;
  let generation = 0;
  let eventStartTick = frame.observation.tick;
  const eventHistory = new Array(eventHistoryTicks);
  let timer;
  let fault;

  function start(scenario) {
    const world = new World();
    if (savedCheckpoint === undefined) {
      return { world, scene: sceneMessage(scenario), frame: initialFrame(world.reset(scenario)) };
    }
    const observation = world.restore(savedCheckpoint);
    return { world, scene: world.getScene(), frame: initialFrame(observation, { done: world.done }) };
  }

  function currentSettings() {
    if (mode === "capacity") return { capacity: scenario.capacity, seed: scenario.seed };
    if (mode === "corridor") return { mode, ...(boundary && { boundary_exchange: SYNCHRONOUS_BOUNDARY }) };
    const { indexes, micro_indexes } = scene.manifest.generation;
    const settings = { mode, window_min: indexes[0] + 1, window_max: indexes.at(-1) - micro_indexes.length };
    if (frame.observation.scene_revision !== undefined) {
      settings.extend_available = indexes.length < EXTENSION_CHUNK_LIMIT && indexes.at(-1) < CHUNK_INDEX_LIMIT;
    }
    return settings;
  }

  const state = () => ({
    protocol_version: 1, session_id: sessionId, revision, generation, status,
    settings: currentSettings(),
    ...(frame.observation.scene_revision === undefined ? {} : { scene_revision: frame.observation.scene_revision }),
    frame, ...(fault ? { fault } : {}),
  });

  function readEvents(query) {
    const since = readEventTick(query.get("since"), "since");
    const clientSession = query.get("session_id");
    const clientGeneration = query.has("generation") ? readEventTick(query.get("generation"), "generation") : generation;
    if (clientSession !== null && clientSession !== sessionId) throw new CommandError(409, "The simulation session changed.");
    if (clientGeneration !== generation) throw new CommandError(409, "The simulation was reset.");
    const lastTick = frame.observation.tick;
    if (since > lastTick) throw new CommandError(409, "The event cursor is ahead of the simulation.");
    const oldestSince = Math.max(eventStartTick, lastTick - eventHistoryTicks);
    const events = [];
    for (let tick = Math.max(since, oldestSince) + 1; tick <= lastTick; tick++) {
      for (const event of eventHistory[tick % eventHistoryTicks]) events.push(event);
    }
    return { session_id: sessionId, generation, oldest_since: oldestSince,
      last_tick: lastTick, truncated: since < oldestSince, events };
  }

  function stopTimer() {
    clearInterval(timer);
    timer = undefined;
  }

  function advance(actions) {
    try {
      const result = world.step(actions);
      frame = frameMessage(result);
      eventHistory[frame.observation.tick % eventHistoryTicks] = frame.events;
      if (result.scene_update) scene = result.scene_update;
      if (frame.done) {
        stopTimer();
        status = "completed";
      }
    } catch (error) {
      if (error instanceof InvalidBoundaryAction) throw new CommandError(400, error.message);
      if (actions && error instanceof InvalidExplorationAction) throw new CommandError(400, error.message);
      stopTimer();
      status = "faulted";
      fault = error.message;
    }
  }

  function apply(command) {
    if (command.session_id !== sessionId) throw new CommandError(409, "The simulation session changed.");
    if (command.revision !== revision) throw new CommandError(409, "Controls changed in another client.");
    if (command.action === "reset") {
      let replacement;
      try {
        replacement = mode === "capacity" ? createCapacityScenario({ capacity: command.capacity, seed: command.seed }) : scenario;
      } catch (error) {
        throw new CommandError(400, error.message);
      }
      const replacementState = start(replacement);
      stopTimer();
      scenario = replacement;
      ({ world, scene, frame } = replacementState);
      status = frame.done ? "completed" : "paused";
      generation++;
      eventStartTick = frame.observation.tick;
      eventHistory.fill(undefined);
      fault = undefined;
    } else if (command.action === "pause" && status === "running") {
      stopTimer();
      status = "paused";
    } else if (command.action === "play" && status === "paused" && !boundary) {
      status = "running";
      timer = setInterval(advance, scene.manifest.step_ns / 1e6);
    } else if (command.action === "step" && status === "paused") {
      if (boundary) {
        const { action, session_id, revision: commandRevision, ...input } = command;
        advance(input);
      } else if (Object.hasOwn(command, "window_index")) {
        const { window_min, window_max } = currentSettings();
        if (!Number.isSafeInteger(command.window_index) || command.window_index < window_min ||
            command.window_index > window_max) throw new CommandError(400, "Window index is outside the corridor.");
        advance({ window_index: command.window_index });
      } else if (Object.hasOwn(command, "extend_chunks")) {
        advance({ extend_chunks: command.extend_chunks });
      } else {
        advance();
      }
    } else {
      throw new CommandError(409, `Action ${command.action} is unavailable while ${status}.`);
    }
    revision++;
    return state();
  }

  async function handle(request, response) {
    const port = server.address()?.port;
    const host = request.headers.host;
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (port === 80) hosts.push("127.0.0.1", "localhost");
    if (!hosts.includes(host)) {
      throw new CommandError(403, "Use this service on the local loopback address.");
    }
    const path = request.url.split("?")[0];
    if (request.method === "GET") {
      if (path === "/api/session") return send(response, 200, { scene, state: state() });
      if (path === "/api/state") return send(response, 200, state());
      if (path === "/api/events") return send(response, 200, readEvents(new URLSearchParams(request.url.slice(path.length + 1))));
      const file = viewerFiles.get(path);
      if (file) return send(response, 200, await readFile(new URL(file[0], import.meta.url)), file[1]);
    } else if (request.method === "POST" && path === "/api/command") {
      if (request.headers.origin && request.headers.origin !== new URL(`http://${host}`).origin) {
        throw new CommandError(403, "Commands must come from this service's origin.");
      }
      return send(response, 200, apply(await readCommand(request, mode, boundary)));
    }
    return send(response, 404, { error: "Not found." });
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, (request, response) => {
    handle(request, response).catch(error => {
      if (!response.destroyed) {
        send(response, error.status ?? 500, {
          error: error.status ? error.message : "The simulation service could not handle the request.",
          ...(error.status === 409 ? { state: state() } : {}),
        });
      }
    });
  });
  server.on("close", stopTimer);
  return server;
}

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: { port: { type: "string", default: "4318" }, manifest: { type: "string" }, exploration: { type: "boolean" },
      merge: { type: "string" }, resume: { type: "string" }, help: { type: "boolean" } },
  });
  if (values.help) {
    console.log("Usage: node research/simulation-server.mjs [--manifest path | --exploration [--merge INDEX] | --resume path] [--port 4318]");
    return;
  }
  const port = /^\d+$/.test(values.port) ? Number(values.port) : NaN;
  if (!Number.isSafeInteger(port) || port > 65535) throw new RangeError("Port must be an integer from 0 to 65535.");
  if (values.resume !== undefined && (values.manifest !== undefined || values.exploration || values.merge !== undefined)) {
    throw new TypeError("--resume cannot be used with --manifest, --exploration or --merge.");
  }
  if (values.exploration && values.manifest !== undefined) throw new TypeError("Choose either --exploration or --manifest.");
  if (values.merge !== undefined && (!values.exploration || !/^-?\d+$/.test(values.merge))) {
    throw new TypeError("Expected --exploration --merge INDEX.");
  }
  const scenario = values.manifest === undefined ? undefined : await loadCorridorScenario(values.manifest);
  const mergeIndex = values.merge === undefined ? undefined : Number(values.merge);
  const exploration = values.exploration ? createExplorationTrial({ mergeIndex, allowExtension: true }) : undefined;
  const checkpoint = values.resume === undefined ? undefined : await readJson(values.resume);
  const server = createSimulationServer({ scenario, exploration, checkpoint });
  server.on("error", error => {
    console.error(error.message);
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`Junction running at http://127.0.0.1:${server.address().port}/`);
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
