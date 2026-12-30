// Protocol-1 JSONL replay: a scene message followed by frames, possibly with later scene revisions.
// Frames are kept as raw text and parsed on demand so long corridor runs stay light in memory.
import { PoseTrack, SensorWatch, describeEvent, eventActor, interpolateObservation, resolveEventPosition } from "./common.js";
import { permanentDeformationEnabled, permanentShorteningTimes } from "../crush.js";

import { attachBodies } from "./core-frame-adapter.js";
import { replaySignals } from "./replay-signals.js";
import { signalVehicles } from "./vehicle-lights.js";

// Frames looked back through for a vehicle an event names (a sampled run records events up to a few frames late).
const LOOK_BACK = 20;

export class ReplaySource {
  constructor(name) {
    this.kind = "replay";
    this.name = name;
    this.scenes = [];
    this.latestSignals = undefined;
    this.frames = []; // { line, tick, time, sceneIndex }
    this.events = [];
    this.eventsRecorded = true;
    this.sensors = new SensorWatch();
    this.poses = new PoseTrack();
    this.effects = [];
    this.cache = new Map();
    this.time = 0;
    this.rate = 1;
    this.playing = false;
    this.status = "loading";
    this.capabilities = { seek: true, step: true, rate: true, reset: true, settings: false };
    this.sceneVersion = 0;
  }

  // Lines are kept as UTF-8 byte slices (half the memory of JS strings) and decoded only when shown.
  async loadStream(stream, onProgress) {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let carry = null;
    let bytes = 0;
    let lastReport = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (value) {
        bytes += value.length;
        let start = 0;
        let index;
        while ((index = value.indexOf(10, start)) >= 0) {
          let line = value.subarray(start, index);
          if (carry) {
            const joined = new Uint8Array(carry.length + line.length);
            joined.set(carry);
            joined.set(line, carry.length);
            line = joined;
            carry = null;
          }
          this.ingestBytes(line, decoder);
          start = index + 1;
        }
        if (start < value.length) {
          const rest = value.subarray(start);
          if (carry) {
            const joined = new Uint8Array(carry.length + rest.length);
            joined.set(carry);
            joined.set(rest, carry.length);
            carry = joined;
          } else carry = rest.slice();
        }
        if (performance.now() - lastReport > 120) {
          lastReport = performance.now();
          onProgress?.(bytes, this.frames.length);
          await new Promise(resolve => setTimeout(resolve, 0));
        }
      }
      if (done) break;
    }
    if (carry?.length) this.ingestBytes(carry, decoder);
    if (!this.scenes.length) throw new Error("檔案中沒有協定 1 的 scene 訊息。");
    if (!this.frames.length) throw new Error("檔案中沒有 frame。");
    this.time = this.openingTime();
    this.status = "paused";
    onProgress?.(bytes, this.frames.length);
  }

  ingestBytes(bytes, decoder) {
    const text = decoder.decode(bytes);
    // Copy the slice so the large network chunk it came from can be released.
    this.ingest(text, bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice());
  }

  ingest(line, bytes = null) {
    const text = line.replace(/^﻿/, "").trim();
    if (!text) return;
    const message = JSON.parse(text);
    if (message.type === "scene") {
      if (message.protocol_version !== 1 || !message.map) throw new Error("不支援的場景協定。");
      this.scenes.push(message);
      this.latestSignals = undefined;
      return;
    }
    // Co-simulation context (cosim/): the outer simulator's roads and the vehicles it holds outside the core zone.
    if (message.type === "external_scene") {
      this.external = message;
      return;
    }
    // Physics sidecar (physics/impact-effects-package.mjs): body segments and visual emitters, keyed by time.
    if (message.type === "physics_poses") {
      this.poses.add(message);
      return;
    }
    if (message.type === "physics_effects") {
      if (Array.isArray(message.effects)) this.effects.push(...message.effects);
      return;
    }
    if (message.type === "external_frame") {
      const last = this.frames.at(-1);
      if (last) last.external = bytes ?? text;
      return;
    }
    if (message.type !== "frame" || !message.observation) return;
    if (!this.scenes.length) throw new Error("frame 出現在 scene 之前。");
    const { tick, time_ns: timeNs } = message.observation;
    const frameIndex = this.frames.length;
    const frame = { line: bytes ?? text, tick, time: timeNs / 1e9, sceneIndex: this.scenes.length - 1 };
    this.latestSignals = replaySignals(message.observation, this.latestSignals);
    if (message.observation.signals_delta === true) frame.signals = this.latestSignals;
    this.frames.push(frame);
    this.eventsRecorded &&= Array.isArray(message.events) || Array.isArray(message.observation.events);
    const events = [...(message.events ?? []), ...(message.observation.events ?? [])];
    const scene = this.scenes.at(-1);
    if (permanentDeformationEnabled(scene)) frame.shorteningTimes = permanentShorteningTimes(events) ?? null;
    const described = [...events.map(event => describeEvent({ tick, ...event }, scene)), ...this.sensors.update(message.observation, tick)];
    for (const item of described) {
      // A sampled replay may carry events from intervening ticks in its next observation.
      const stepNs = scene.manifest?.step_ns;
      item.time = Number.isFinite(item.tick) && Number.isFinite(stepNs) ? (timeNs - (tick - item.tick) * stepNs) / 1e9 : frame.time;
      item.frameIndex = frameIndex;
      item.position = resolveEventPosition(item, scene, message.observation);
      this.events.push(item);
    }
  }

  eventFrame(event, actorId) {
    let index = event.frameIndex;
    if (!this.frames[index]) return null;
    const frame = this.frames[index];
    // A vehicle that is gone by the event's own frame (cleared, towed, left) is shown as it last was, not as an empty road.
    if (actorId && !eventActor(this.frame(index), actorId)) {
      for (let back = index - 1; back >= Math.max(0, index - LOOK_BACK) && this.frames[back].sceneIndex === frame.sceneIndex; back--) {
        if (!eventActor(this.frame(back), actorId)) continue;
        index = back;
        break;
      }
    }
    // Asked for while the entry was full: shown where it did get in.
    if (actorId && event.raw?.type === "arrival_requested" && !eventActor(this.frame(index), actorId)) {
      index = this.events.find(item => item.raw?.type === "spawn" && item.ids?.[0] === actorId)?.frameIndex ?? index;
    }
    const sampled = this.frames[index];
    return { time: sampled.time, scene: this.scenes[sampled.sceneIndex], observation: this.frame(index) };
  }

  get scene() {
    return this.scenes[this.frames[this.indexAt(this.time)]?.sceneIndex ?? 0];
  }

  get duration() {
    return { start: this.frames[0]?.time ?? 0, end: this.frames.at(-1)?.time ?? 0 };
  }

  get stepSeconds() {
    const ns = this.scenes[0]?.manifest?.step_ns;
    return Number.isFinite(ns) ? ns / 1e9 : 0.1;
  }

  indexAt(time) {
    let low = 0;
    let high = this.frames.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (this.frames[mid].time <= time) low = mid;
      else high = mid - 1;
    }
    return low;
  }

  frame(index) {
    if (this.cache.has(index)) return this.cache.get(index);
    const { line, signals } = this.frames[index];
    const parsed = JSON.parse(typeof line === "string" ? line : (this.decoder ??= new TextDecoder()).decode(line)).observation;
    if (parsed.signals_delta === true) {
      delete parsed.signals_delta;
      parsed.signals = signals ?? {};
    }
    if (parsed.riders || parsed.ragdolls) parsed.agents = attachBodies(parsed.agents ?? [], parsed);
    this.cache.set(index, parsed);
    if (this.cache.size > 16) this.cache.delete(this.cache.keys().next().value);
    return parsed;
  }

  advance(realDt) {
    if (!this.playing) return;
    this.time += realDt * this.rate;
    const { end } = this.duration;
    if (this.time >= end) {
      this.time = end;
      this.playing = false;
      this.status = "done";
    }
  }

  sample() {
    if (!this.frames.length) return null;
    const index = this.indexAt(this.time);
    const current = this.frames[index];
    const next = this.frames[Math.min(index + 1, this.frames.length - 1)];
    const alpha = next === current ? 0 : Math.min(1, Math.max(0, (this.time - current.time) / (next.time - current.time)));
    const sameScene = next.sceneIndex === current.sceneIndex;
    const observation = interpolateObservation(this.frame(index), sameScene ? this.frame(index + (next === current ? 0 : 1)) : null,
      sameScene ? alpha : 0, this.stepSeconds, next.shorteningTimes);
    signalVehicles(observation, this.scenes[current.sceneIndex]?.map);
    this.poses.attach(observation.agents, this.time);
    if (current.external) {
      const outside = interpolateObservation(this.externalFrame(current), next.external ? this.externalFrame(next) : null,
        next.external ? alpha : 0, this.stepSeconds);
      if (outside) observation.agents = [...observation.agents, ...outside.agents.map(agent => ({ ...agent, external: true }))];
    }
    return { scene: this.scenes[current.sceneIndex], sceneKey: `replay:${this.name}:${current.sceneIndex}`, observation, tick: current.tick,
      external: this.external ?? null };
  }

  externalFrame(frame) {
    const key = `x${frame.tick}`;
    if (this.cache.has(key)) return this.cache.get(key);
    const line = frame.external;
    const parsed = JSON.parse(typeof line === "string" ? line : (this.decoder ??= new TextDecoder()).decode(line));
    const value = { agents: parsed.agents ?? [], time_ns: frame.time * 1e9, tick: frame.tick };
    this.cache.set(key, value);
    if (this.cache.size > 32) this.cache.delete(this.cache.keys().next().value);
    return value;
  }

  play() {
    if (this.time >= this.duration.end) this.time = this.duration.start;
    this.playing = true;
    this.status = "playing";
  }

  pause() {
    this.playing = false;
    this.status = "paused";
  }

  step(direction = 1) {
    this.pause();
    const index = Math.max(0, Math.min(this.frames.length - 1, this.indexAt(this.time + 1e-9) + direction));
    this.time = this.frames[index].time;
  }

  seek(time) {
    const { start, end } = this.duration;
    this.time = Math.max(start, Math.min(end, time));
    if (this.status === "done" && this.time < end) this.status = this.playing ? "playing" : "paused";
  }

  // A run with a demand model starts with an empty network: it opens after its warm-up (the earlier part stays on the scrubber).
  openingTime() {
    const warm = this.scenes[0]?.manifest?.generation?.demand?.warmup_s;
    return (warm && this.frames.find(frame => frame.time >= warm)?.time) || this.duration.start;
  }

  reset() {
    this.pause();
    this.time = this.openingTime();
  }

  setRate(rate) {
    this.rate = rate;
  }

  dispose() {
    this.cache.clear();
  }
}

export function positionFor(observation, ids) {
  for (const id of ids ?? []) {
    const agent = observation.agents?.find(item => item.id === id && Array.isArray(item.position_m));
    if (agent) return [...agent.position_m.slice(0, 2), agent.position_m[2] ?? 0];
  }
  return null;
}

export async function openReplayFile(file, onProgress) {
  const source = new ReplaySource(file.name);
  await source.loadStream(file.stream(), onProgress);
  return source;
}

export async function openReplayUrl(url, name, onProgress) {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`無法讀取 ${name}（${response.status}）`);
  const source = new ReplaySource(name);
  // The file's whole length, where the server says it, makes the share read a true one.
  const total = Number(response.headers?.get?.("content-length")) || null;
  await source.loadStream(response.body, onProgress && ((bytes, frames) => onProgress(bytes, frames, total)));
  return source;
}
