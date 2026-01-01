import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { CHUNK_VERSION } from "./corridor-chunks.mjs";
import { MesoLtmNetwork } from "./meso-ltm-network.mjs";
import { MesoNetwork } from "./meso-network.mjs";
import { isRecord, requireValid } from "./road-map.mjs";

const FORMAT = "junction-exploration-checkpoint";
const digest = payload => createHash("sha256").update(JSON.stringify(payload)).digest("hex");

export function sealExplorationCheckpoint(payload) {
  const saved = structuredClone({ generator_version: CHUNK_VERSION, ...payload });
  return { format: FORMAT, version: 1, sha256: digest(saved), payload: saved };
}

export function openExplorationCheckpoint(snapshot) {
  requireValid(isRecord(snapshot) && snapshot.format === FORMAT && snapshot.version === 1 && isRecord(snapshot.payload),
    "Invalid exploration checkpoint format or version");
  const { payload, sha256 } = snapshot;
  requireValid(typeof sha256 === "string" && sha256 === digest(payload), "Exploration checkpoint checksum mismatch");
  requireValid(payload.generator_version === CHUNK_VERSION && isRecord(payload.trial), "Unsupported exploration checkpoint generator or trial");
  return structuredClone(payload);
}

export function inspectSavedGrowth(history, tick, trial, validSize, fits) {
  requireValid(Array.isArray(history) && (trial.extensionEnabled || history.length === 0), "Invalid exploration checkpoint extension history");
  let previous = -1;
  let extensionCursor = 0;
  let added = 0;
  for (const row of history) {
    requireValid(isRecord(row) && Number.isSafeInteger(row.tick) && row.tick > previous && row.tick < tick && validSize(row.chunks),
      "Invalid exploration checkpoint extension entry");
    const scheduled = trial.extensions[extensionCursor];
    if (scheduled && scheduled.tick <= row.tick) {
      requireValid(scheduled.tick === row.tick && scheduled.chunks === row.chunks, "Exploration checkpoint disagrees with the extension schedule");
      extensionCursor++;
    }
    previous = row.tick;
    added += row.chunks;
  }
  const planned = trial.extensions[extensionCursor];
  requireValid(!planned || planned.tick >= tick, "Exploration checkpoint omits a scheduled extension");
  const reserved = trial.extensions.slice(extensionCursor).reduce((sum, row) => sum + row.chunks, 0);
  requireValid(fits(trial.chunks[0].index, trial.chunks.length + added + reserved), "Exploration checkpoint exceeds the corridor extent");
  return { added, extensionCursor };
}

// model is the trial's meso model; the snapshot version must match it, so a v2 snapshot is refused under FIFO
// descriptors even when it carries every FIFO key (ruling after the Tasks 11+12 review), and a v1 snapshot under LTM.
const SNAPSHOT_VERSION = { fifo: 1, ltm: 2 };

export function restoreMesoForWindow(saved, sections, tick, closedLane, model = "fifo") {
  requireValid(isRecord(saved) && saved.version === SNAPSHOT_VERSION[model], "Exploration checkpoint meso model differs from the trial");
  requireValid(saved.tick === tick && Array.isArray(saved.sections) && saved.sections.length === sections.length,
    "Invalid exploration checkpoint meso clock or topology");
  const closed = sections.some(section => section.id === closedLane) ? [closedLane] : [];
  requireValid(isDeepStrictEqual(saved.closed_sections, closed), "Invalid exploration checkpoint meso closure");
  for (const [index, section] of sections.entries()) {
    const actual = saved.sections[index];
    requireValid(isRecord(actual) && Object.keys(section).every(key => actual[key] === section[key]),
      "Exploration checkpoint meso topology differs from the corridor");
  }
  return restoreMeso(saved, { migrated: true });
}

// A fresh meso network of the trial's model (plan Task 13); FIFO stays the default until M2 (決定紀錄 Q7).
export function createMeso(model, sections) {
  if (model === "fifo") return new MesoNetwork(sections);
  if (model === "ltm") return new MesoLtmNetwork(sections);
  throw new Error("Unsupported meso model");
}

// Version dispatch (spec §6.5): v1 snapshots are FIFO MesoNetwork and are read as they are, never converted; v2 is the
// LTM model. The exploration envelope itself stays version 1 (plan R12).
export function restoreMeso(snapshot, { migrated = false } = {}) {
  if (snapshot?.version === 1) return MesoNetwork.fromCheckpoint(snapshot, { migrated });
  if (snapshot?.version === 2) return MesoLtmNetwork.fromCheckpoint(snapshot, { migrated });
  throw new Error("Unsupported meso checkpoint version");
}

export function verifySavedTrips(payload, requested) {
  const { micro, upstream, downstream, completed_ids, handoff_ids } = payload;
  requireValid(Array.isArray(completed_ids) && Array.isArray(handoff_ids) && handoff_ids.length <= 1,
    "Invalid exploration checkpoint completed or in-transfer trips");
  const remaining = new Map(requested.map(trip => [trip.id, trip]));
  const alreadyRequested = new Set(remaining.keys());
  const take = id => {
    const trip = remaining.get(id);
    requireValid(trip, `Unknown or duplicate trip in exploration checkpoint: ${id}`);
    remaining.delete(id);
    return trip;
  };
  for (const network of [upstream, downstream]) {
    for (const { queue } of network.sections) {
      for (const { trip } of queue) requireValid(isDeepStrictEqual(take(trip.id), trip), "Exploration checkpoint changes a meso trip");
    }
    for (const { entry_section_id, ...trip } of network.pending) {
      requireValid(isDeepStrictEqual(take(trip.id), trip), "Exploration checkpoint changes a waiting meso trip");
    }
  }
  for (const row of [...micro.active, ...micro.pending]) {
    const trip = take(row.id);
    requireValid(row.type === trip.type && row.desired_mps === trip.desired_mps && (row.original_request_tick ?? row.tick) === trip.request_tick,
      "Exploration checkpoint changes a microscopic trip");
  }
  for (const id of micro.reserved_ids) requireValid(alreadyRequested.has(id), "Exploration checkpoint contains an unrequested microscopic ID");
  const handoff = handoff_ids.map(take);
  for (const id of completed_ids) take(id);
  requireValid(remaining.size === 0, "Exploration checkpoint is missing requested trips");
  return { handoff, completed: new Set(completed_ids) };
}
