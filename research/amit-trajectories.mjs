import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

import { isRecord, requireValid } from "./road-map.mjs";
import { stripBom } from "./scene-input.mjs";

const STEP_NS = Math.round(3e9 / 29.97);
const STAMP_UNIT_NS = 10_000_000;
const HALF_STAMP_NS = STAMP_UNIT_NS / 2;
const HEADER = ["Timestep", "Frame", "Vehicle ID", "Front X", "Front Y", "Rear X", "Rear Y", "Length", "Width",
  "Speed", "Acceleration", "intersection in", "intersection out", "class"];
const AGENT_TYPE = new Map([["c", "car"], ["m", "motorcycle"], ["p", "pedestrian"],
  ["b", "other"], ["t", "other"], ["h", "other"], ["u", "other"], ["g", "other"]]);
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function splitLine(line) {
  if (!line.includes('"')) return line.split(",").map(field => field.trim());
  const fields = [];
  const fieldPattern = /(?:"((?:[^"]|"")*)"|([^",]*))(,|$)/gy;
  for (;;) {
    const field = fieldPattern.exec(line);
    requireValid(field, "Invalid AMIT CSV quoting");
    fields.push(field[1] === undefined ? field[2].trim() : field[1].replaceAll('""', '"'));
    if (field[3] !== ",") return fields;
  }
}

function numeric(raw, field) {
  const value = Number(raw);
  requireValid(DECIMAL.test(raw) && Number.isFinite(value), `Invalid AMIT ${field}`);
  return value;
}

function rowFrom(fields) {
  requireValid(fields.length === HEADER.length, `Expected ${HEADER.length} AMIT CSV fields`);
  const [time, frame, id, fx, fy, rx, ry, length, width, speed, acceleration, entry, exit, kind] = fields;
  const source_frame = Number(frame);
  requireValid(/^\d+$/.test(frame) && Number.isSafeInteger(source_frame * STEP_NS), "Invalid AMIT Frame");
  const seconds = numeric(time, "Timestep");
  const hundredths = Math.round(seconds * 100);
  const stamp = hundredths * STAMP_UNIT_NS;
  requireValid(seconds >= 0 && Number.isSafeInteger(stamp) && Math.abs(hundredths - seconds * 100) <= 1e-6,
    "Invalid AMIT Timestep precision");
  requireValid(id.trim() !== "", "Missing AMIT Vehicle ID");
  const source_front_xy_m = [numeric(fx, "Front X"), numeric(fy, "Front Y")];
  const source_rear_xy_m = [numeric(rx, "Rear X"), numeric(ry, "Rear Y")];
  const source_speed_mps = numeric(speed, "Speed");
  const source_acceleration_mps2 = numeric(acceleration, "Acceleration");
  const length_m = numeric(length, "Length");
  const width_m = numeric(width, "Width");
  requireValid(length_m > 0 && width_m > 0, "Nonpositive AMIT Length or Width");
  requireValid(source_speed_mps >= 0, "Negative AMIT Speed");
  return { stamp, actor: {
    type: AGENT_TYPE.get(kind) ?? "unknown", source_class: kind, source_track_id: id, source_frame,
    source_time_s: hundredths / 100, source_entry_label: entry, source_exit_label: exit,
    source_front_xy_m, source_rear_xy_m, length_m, width_m, source_speed_mps, source_acceleration_mps2,
  } };
}

function addPose(actor) {
  const [frontX, frontY] = actor.source_front_xy_m;
  const [rearX, rearY] = actor.source_rear_xy_m;
  const east = frontX - rearX;
  const north = rearY - frontY;
  const length = Math.hypot(east, north);
  requireValid(Number.isFinite(length), "Invalid AMIT body axis length");
  if (length === 0) return { ...actor, valid: false, observation_quality: "coincident_front_rear" };
  const x = frontX / 2 + rearX / 2;
  const y = frontY / 2 + rearY / 2;
  const speed = actor.source_speed_mps;
  return {
    ...actor, valid: true, position_m: [x, y === 0 ? 0 : -y, 0], yaw_rad: Math.atan2(north, east),
    velocity_mps: speed === 0 ? [0, 0, 0] : [east / length * speed, north / length * speed, 0],
  };
}

async function* trackGroups(path) {
  const input = createReadStream(path, { encoding: "utf8" });
  const lines = createInterface({ input, crlfDelay: Infinity });
  let lineNumber = 0;
  let group;
  try {
    for await (const line of lines) {
      lineNumber++;
      try {
        if (lineNumber === 1) {
          const actual = splitLine(stripBom(line));
          requireValid(actual.length === HEADER.length && HEADER.every((name, index) => actual[index] === name),
            "Unexpected AMIT trajectory CSV header");
          continue;
        }
        if (!line.trim()) continue;
        const { stamp, actor } = rowFrom(splitLine(line));
        const { source_frame: frame, source_track_id: id } = actor;
        if (!group || group.frame !== frame) {
          requireValid(!group || frame > group.frame, "AMIT source Frame out of order");
          if (group) yield group;
          group = { frame, stamp, actors: new Map() };
        }
        requireValid(stamp === group.stamp, "Conflicting AMIT timestamps for the same source Frame");
        requireValid(!group.actors.has(id), "Duplicate AMIT Vehicle ID in the same source Frame");
        group.actors.set(id, addPose(actor));
      } catch (error) {
        throw new Error(`${error.message} at AMIT CSV row ${lineNumber}`, { cause: error });
      }
    }
    requireValid(lineNumber > 0, "Missing AMIT trajectory CSV header");
    requireValid(group, "No AMIT trajectory observations");
    yield group;
  } finally {
    lines.close();
    input.destroy();
  }
}

export async function scanAmitTracks(path) {
  let firstFrame;
  let lastFrame;
  let observationFrames = 0;
  let rowCount = 0;
  let missingFrames = 0;
  let segments = 0;
  let unoriented = 0;
  let minResidual = Infinity;
  let maxResidual = -Infinity;
  let previousClasses = new Map();
  const byClass = new Map();
  for await (const { frame, stamp, actors } of trackGroups(path)) {
    firstFrame ??= frame;
    if (lastFrame !== undefined && frame > lastFrame + 1) {
      missingFrames += frame - lastFrame - 1;
      previousClasses.clear();
    }
    lastFrame = frame;
    observationFrames++;
    rowCount += actors.size;
    const residual = stamp - frame * STEP_NS;
    minResidual = Math.min(minResidual, residual);
    maxResidual = Math.max(maxResidual, residual);
    const classes = new Map();
    for (const [id, actor] of actors) {
      const kind = actor.source_class;
      if (previousClasses.get(id) !== kind) segments++;
      classes.set(id, kind);
      byClass.set(kind, (byClass.get(kind) ?? 0) + 1);
      if (!actor.valid) unoriented++;
    }
    previousClasses = classes;
  }

  // Each exported centisecond stamp constrains the fixed clock origin to a ±5 ms interval.
  const lower = maxResidual - HALF_STAMP_NS;
  const upper = minResidual + HALF_STAMP_NS;
  requireValid(lower <= upper, "AMIT source clock does not match a three-frame cadence at 29.97 fps");
  const inferredOrigin = lower <= 0 && upper >= 0 ? 0 : Math.round(lower / 2 + upper / 2);
  const frameZero = Math.max(0, firstFrame - 1);
  const baseTime = frameZero * STEP_NS;
  const offset = baseTime + inferredOrigin;
  const duration = lastFrame - frameZero;
  requireValid(duration > 0 && [offset, baseTime + lower, baseTime + upper].every(Number.isSafeInteger),
    "Invalid AMIT replay window or offset");
  return {
    first_frame: firstFrame, last_frame: lastFrame, frame_zero: frameZero, duration_ticks: duration, step_ns: STEP_NS,
    source_time_offset_ns: offset, source_time_offset_s: offset / 1e9,
    source_time_offset_bounds_ns: [baseTime + lower, baseTime + upper],
    max_source_time_residual_s: Math.max(inferredOrigin - minResidual, maxResidual - inferredOrigin) / 1e9,
    observation_frames: observationFrames, missing_frames: missingFrames, row_count: rowCount,
    track_segments: segments, unoriented_observations: unoriented, observations_by_source_class: Object.fromEntries(byClass),
  };
}

function lifecycle(type, id, sourceTrackId, reason) {
  return { type, agent_id: id, source_track_id: sourceTrackId, ...(reason ? { reason } : {}) };
}

export async function* readAmitFrames(path, profile) {
  requireValid(isRecord(profile) && profile.step_ns === STEP_NS &&
    Number.isSafeInteger(profile.first_frame) && profile.first_frame >= 0 &&
    Number.isSafeInteger(profile.last_frame) && profile.last_frame >= profile.first_frame &&
    Number.isSafeInteger(profile.last_frame * STEP_NS) && profile.frame_zero === Math.max(0, profile.first_frame - 1) &&
    profile.duration_ticks === profile.last_frame - profile.frame_zero && profile.duration_ticks > 0 &&
    Number.isSafeInteger(profile.source_time_offset_ns) && Number.isSafeInteger(profile.row_count) && profile.row_count > 0,
  "Expected a scanned AMIT trajectory profile");
  const { first_frame, last_frame, frame_zero, source_time_offset_ns, row_count } = profile;
  const rows = trackGroups(path);
  let sourceFrame;
  let active = new Map();
  let seenRows = 0;
  try {
    if (first_frame > frame_zero) yield { tick: 0, agents: [], events: [] };
    for await (const { frame, stamp, actors } of rows) {
      const tick = frame - frame_zero;
      requireValid((sourceFrame !== undefined || frame === first_frame) && frame <= last_frame &&
        Math.abs(stamp - (source_time_offset_ns + tick * STEP_NS)) <= HALF_STAMP_NS, "AMIT source no longer matches scanned frame profile");
      if (sourceFrame !== undefined && frame > sourceFrame + 1) {
        const events = [...active].map(([id, track]) => lifecycle("despawn", track.id, id, "not_observed"));
        active.clear();
        yield { tick: sourceFrame + 1 - frame_zero, agents: [], events };
        for (let empty = sourceFrame + 2 - frame_zero; empty < tick; empty++) yield { tick: empty, agents: [], events: [] };
      }
      sourceFrame = frame;
      const next = new Map();
      const nextAgents = [];
      const events = [];
      for (const [id, track] of active) {
        const actor = actors.get(id);
        if (!actor || actor.source_class !== track.kind) {
          events.push(lifecycle("despawn", track.id, id, actor ? "source_class_changed" : "not_observed"));
        }
      }
      for (const [sourceId, actor] of actors) {
        const kind = actor.source_class;
        const before = active.get(sourceId);
        const continuing = before?.kind === kind;
        const id = continuing ? before.id : `amit:${frame}:${sourceId}`;
        next.set(sourceId, { id, kind });
        nextAgents.push({ id, ...actor });
        if (!continuing && tick > 0) events.push(lifecycle("spawn", id, sourceId));
      }
      active = next;
      seenRows += nextAgents.length;
      if (frame === last_frame) requireValid(seenRows === row_count, "AMIT source row count changed after scan");
      yield { tick, agents: nextAgents, events };
    }
    requireValid(sourceFrame === last_frame, "AMIT source ended before scanned last frame");
  } finally {
    await rows.return();
  }
}
