import { createReadStream } from "node:fs";
import { dirname, resolve } from "node:path";

import { compileWeather } from "./corridor-weather.mjs";
import { compileRangeSensors } from "./range-sensors.mjs";
import { indexIds, isId, isRecord, isVector, requireValid, validateMap } from "./road-map.mjs";
import { readJson, scenarioFile, stripBom, validateManifest } from "./scene-input.mjs";
import { indexSignals } from "./signal-timeline.mjs";

const agentTypes = new Set(["car", "motorcycle", "pedestrian", "other", "unknown"]);

export async function* readJsonLines(path) {
  const file = createReadStream(path, { encoding: "utf8" });
  let remainder = "";
  let lineNumber = 0;
  function parse(line) {
    try {
      return JSON.parse(lineNumber === 1 ? stripBom(line) : line);
    } catch (error) {
      throw new Error(`${path}:${lineNumber}: invalid JSON`, { cause: error });
    }
  }
  for await (const chunk of file) {
    const lines = (remainder + chunk).split("\n");
    remainder = lines.pop();
    for (const line of lines) {
      lineNumber++;
      if (line.trim()) yield parse(line);
    }
  }
  lineNumber++;
  if (remainder.trim()) yield parse(remainder);
}

export async function loadReplayScenario(manifestPath) {
  const manifest = await readJson(manifestPath);
  validateManifest(manifest);
  const base = dirname(resolve(manifestPath));
  const mapPath = scenarioFile(base, manifest.map, "map");
  const signalPath = scenarioFile(base, manifest.recording?.signals, "signal recording");
  const statePath = scenarioFile(base, manifest.recording?.states, "state recording");
  const optional = (path, label) => path === undefined ? undefined : readJson(scenarioFile(base, path, label));
  const [map, range_sensors, weather] = await Promise.all([
    readJson(mapPath), optional(manifest.recording?.range_sensors, "range sensor configuration"),
    optional(manifest.recording?.weather, "weather configuration"),
  ]);
  const signalIntervals = [];
  for await (const row of readJsonLines(signalPath)) signalIntervals.push(row);
  const scenario = { manifest, map, signalIntervals, frames: () => readJsonLines(statePath),
    ...(range_sensors !== undefined && { range_sensors }), ...(weather !== undefined && { weather }) };
  indexSignals(signalIntervals, validateMap(map).signalIds);
  return scenario;
}

function validateFrame(frame, tick, laneIds) {
  requireValid(frame?.tick === tick, `Replay expected tick ${tick}, got ${frame?.tick ?? "end of recording"}`);
  const present = indexIds(frame.agents, "agent");
  for (const agent of frame.agents) {
    requireValid(isId(agent.source_track_id) && agentTypes.has(agent.type) &&
      Number.isFinite(agent.length_m) && agent.length_m > 0 &&
      Number.isFinite(agent.width_m) && agent.width_m > 0 && typeof agent.valid === "boolean",
    `Invalid agent metadata for ${agent.id} at tick ${tick}`);
    if (agent.valid) {
      requireValid(isVector(agent.position_m) && isVector(agent.velocity_mps) && Number.isFinite(agent.yaw_rad),
        `Invalid pose for ${agent.id} at tick ${tick}`);
      if (agent.lane_id != null) {
        requireValid(laneIds.has(agent.lane_id) && Number.isFinite(agent.s_m) && agent.s_m >= 0,
          `Invalid lane position for ${agent.id} at tick ${tick}`);
      }
    }
  }
  return present;
}

export class ReplayWorld {
  #reader;
  #scenario;
  #next;
  #tick;
  #laneIds;
  #signals;
  #active;
  #seen;
  #weather;
  #sensors;
  #busy = false;

  async #exclusive(operation) {
    requireValid(!this.#busy, "Wait for the current replay operation");
    this.#busy = true;
    try {
      return await operation();
    } finally {
      this.#busy = false;
    }
  }

  async #release() {
    const reader = this.#reader;
    this.#reader = undefined;
    this.#next = undefined;
    this.#scenario = undefined;
    this.#laneIds = undefined;
    this.#signals = undefined;
    this.#active = undefined;
    this.#seen = undefined;
    this.#weather = undefined;
    this.#sensors = undefined;
    await reader?.return?.();
  }

  close() {
    return this.#exclusive(() => this.#release());
  }

  reset(scenario, { mode = "replay" } = {}) {
    return this.#exclusive(async () => {
      requireValid(mode === "replay", "ReplayWorld supports replay mode");
      await this.#release();
      validateManifest(scenario.manifest);
      const { laneIds, signalIds } = validateMap(scenario.map);
      const signalGroups = indexSignals(scenario.signalIntervals, signalIds);
      const weather = scenario.weather === undefined ? undefined : compileWeather(scenario.weather);
      const sensors = scenario.range_sensors === undefined ? undefined : compileRangeSensors(scenario.range_sensors);
      this.#scenario = scenario;
      this.#laneIds = laneIds;
      this.#signals = [...signalGroups].map(([id, rows]) => ({ id, rows, cursor: 0 }));
      this.#active = new Set();
      this.#seen = new Set();
      this.#weather = weather;
      this.#sensors = sensors;
      this.#tick = 0;
      try {
        this.#reader = scenario.frames()[Symbol.asyncIterator]();
        const first = (await this.#reader.next()).value;
        const { observation } = this.#consume(first, 0);
        this.#next = await this.#reader.next();
        return observation;
      } catch (error) {
        await this.#release();
        throw error;
      }
    });
  }

  #consume(frame, tick) {
    const present = validateFrame(frame, tick, this.#laneIds);
    const events = frame.events ?? [];
    requireValid(Array.isArray(events), `Invalid lifecycle events at tick ${tick}`);
    const changed = new Set();
    for (const { type, agent_id: id } of events) {
      requireValid(!changed.has(id), `Duplicate lifecycle event for ${id} at tick ${tick}`);
      changed.add(id);
      if (type === "spawn") {
        requireValid(present.has(id) && !this.#seen.has(id), `Invalid spawn for ${id} at tick ${tick}`);
        this.#active.add(id);
        this.#seen.add(id);
      } else if (type === "despawn") {
        requireValid(this.#active.has(id) && !present.has(id), `Invalid despawn for ${id} at tick ${tick}`);
        this.#active.delete(id);
      } else {
        throw new Error(`Unknown lifecycle event ${type} at tick ${tick}`);
      }
    }
    for (const id of present) {
      requireValid(tick === 0 || this.#active.has(id), `Missing spawn for ${id} at tick ${tick}`);
      this.#active.add(id);
      this.#seen.add(id);
    }
    for (const id of this.#active) {
      requireValid(present.has(id), `Agent ${id} missing without a despawn or invalid sample at tick ${tick}`);
    }
    const signals = Object.fromEntries(this.#signals.map(group => {
      while (group.rows[group.cursor]?.until_tick <= tick) group.cursor++;
      const row = group.rows[group.cursor];
      return [group.id, row && row.tick <= tick ? { ...row } : { state: "unknown", source: null }];
    }));
    const observation = { tick, time_ns: tick * this.#scenario.manifest.step_ns, agents: frame.agents, signals };
    if (this.#weather) observation.weather = this.#weather.at(tick);
    if (this.#sensors) observation.range_measurements = this.#sensors.sample(observation, this.#weather);
    return { observation, events };
  }

  step(actions = {}) {
    return this.#exclusive(async () => {
      requireValid(this.#scenario, "Call reset before stepping a replay");
      requireValid(isRecord(actions) && Object.keys(actions).length === 0, "Replay requires empty actions");
      try {
        const nextTick = this.#tick + 1;
        const atDuration = nextTick === this.#scenario.manifest.duration_ticks;
        requireValid(!this.#next.done, "Recording contains only its initial observation");
        const result = this.#consume(this.#next.value, nextTick);
        this.#tick = nextTick;
        if (!atDuration) this.#next = await this.#reader.next();
        const endReason = atDuration ? "duration_reached" : this.#next.done ? "recording_ended" : null;
        if (endReason) await this.#release();
        return { ...result, applied_actions: {}, done: endReason !== null, end_reason: endReason };
      } catch (error) {
        await this.#release();
        throw error;
      }
    });
  }
}
