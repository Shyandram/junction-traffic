// Pure helpers for the hybrid corridor's ego mode (AV port P2, plan R3, R10, R11). No import from
// exploration-corridor.mjs, which imports this file.
import { generateCorridorChunk } from "./corridor-chunks.mjs";

export const WAVE_TICKS = 750;
const WAVE_TRIPS = 12;

// The synthetic exploration demand (exploration-corridor.mjs's former inline 8-wave block; docs/exploration-corridor.md:37):
// 12 trips per 750 ticks, 2 of 3 cars. The rate is the synthetic trial's, not a field rate. Waves fromWave .. toWave − 1.
export function createWaveDemand({ seed, fromWave, toWave }) {
  const trips = [];
  for (let wave = fromWave; wave < toWave; wave++) {
    for (let position = 0; position < WAVE_TRIPS; position++) {
      const type = (position + wave) % 3 ? "car" : "motorcycle";
      const variation = (seed % 33 + wave * 11 + position * 17) % 11;
      trips.push({ id: `trip-${wave}-${position}`, type, request_tick: 1 + wave * WAVE_TICKS + position * 19 + variation,
        desired_mps: (type === "car" ? 12 : 14) + variation / 10 });
    }
  }
  return trips;
}

// R11: waves 0 … ceil(duration / 750) − 1.
export function waveCount(durationTicks) {
  return Math.ceil(durationTicks / WAVE_TICKS);
}

// R11, R12: the waves to hold at tick t are the current one and the next (one wave ahead of the tick).
export function wavesThrough(tick, durationTicks) {
  return Math.min(waveCount(durationTicks), Math.floor(tick / WAVE_TICKS) + 2);
}

export function routeLaneLengths(seed, entryChunk, routeChunks) {
  return Array.from({ length: routeChunks }, (_, at) => generateCorridorChunk({ seed, index: entryChunk + at }).main.length_m);
}

export function routeLength(seed, entryChunk, routeChunks) {
  return routeLaneLengths(seed, entryChunk, routeChunks).reduce((sum, length) => sum + length, 0);
}

// C-151 (待簽核): where F10 wave trips enter in ego mode. With unloading off, today's fixed source, the first loaded
// section. With unloading on, the upstream meso section next to the window, because the first section is the next to be
// unloaded. A trip inserted there reaches micro only while the ego's mean speed is below the 13 m/s meso speed (R11).
export function demandSourceSection({ window, trial, unload }) {
  return unload ? window.upstream.at(-1).id : trial.sections[0].id;
}

// R5 (defensive): a target window must hold the ego's lane with the ego centre inside both of its ports. Under the
// forward-only follow to (ego chunk − behindChunks) it cannot refuse; it guards against future window sources.
export function egoWindowCheck({ windowLaneIds, egoLaneId, rearMarginM, frontMarginM }) {
  const ok = windowLaneIds.has(egoLaneId) && rearMarginM >= 0 && frontMarginM >= 0;
  return { ok, reason: ok ? null : "would_strand_ego" };
}

// C-152 (待簽核): the ego never drops to meso (spec §7.1). The micro core hands a vehicle off when its front reaches the
// route end (corridor-world.mjs boundaryExit), so the step that could carry the ego's front past the window exit must not
// run. Margin: two ticks of travel at max(cruise, current speed) (plan R6, assumed; a physics-fed ego can exceed cruise).
// True means the hybrid throws EgoWindowOverrun at step start and the episode ends; holding the ego at the exit through
// receiving_slots is the open alternative in the C-152 row, not built.
export function egoOverrunCheck({ exitMarginM, cruiseMps, speedMps, stepS }) {
  return exitMarginM < 2 * Math.max(cruiseMps, speedMps) * stepS;
}

// R6, R7: distances along the loaded main lanes from the ego centre to the window's west (rear) and east (front) ports,
// negative when the ego lies outside the window on that side; exit_margin_m is from the ego's front to the east port.
export function windowMargins({ trial, window, egoLaneId, egoS, egoLengthM }) {
  const { sections, sectionInfo } = trial;
  const at = id => sections.findIndex(section => section.id === id);
  const ego = at(egoLaneId);
  const west = at(window.sections[0].id);
  const east = at(window.sections.at(-1).id) + 1;
  if (ego < 0 || west < 0 || east < 1) throw new Error(`windowMargins: lane ${egoLaneId} or the window is not loaded`);
  const along = (from, to) => {
    let sum = 0;
    for (let index = Math.min(from, to); index < Math.max(from, to); index++) sum += sectionInfo.get(sections[index].id).length_m;
    return from <= to ? sum : -sum;
  };
  const rear_margin_m = along(west, ego) + egoS;
  const front_margin_m = along(ego, east) - egoS;
  return { rear_margin_m, front_margin_m, exit_margin_m: front_margin_m - egoLengthM / 2 };
}

// C-153 (待簽核): unloading behind the ego (plan R9, spec §7.2 item 5, Q3). After a successful window shift, keep
// upstreamChunks meso chunks behind the window and drop the older ones; their queued and pending trips leave the model
// and are counted in unloaded. unload: false (the T5 contrast run and T2) drops nothing.
export function unloadPolicy({ upstreamCount, upstreamChunks, unload }) {
  return unload ? Math.max(0, upstreamCount - upstreamChunks) : 0;
}

// C-154 (待簽核): while a follow request is deferred because a seam is occupied, the upstream meso hands no new trip to
// micro, so the rows pending at the window entry drain and the retry can succeed. Spec §7.1 keeps the window in place
// while vehicles cross a seam or are in handoff and retries later; under a continuous meso feed into a platoon the
// entry's pending rows (which repartitionWindow refuses to move) never clear, and the ego overruns the window (C-152).
// The hold applies to every seam_occupied deferral, not only to that refusal (repartitionWindow gives no reason); the
// hybrid counts the held ticks (ruling P2-T5c) so Task 8 can report them. The ego option inletHold: false (default true)
// turns the hold off for the C-154-off contrast record only (ruling P2-T5c, Task 8 Step 4a).
export function followInletHold({ deferralReason, inletHold = true }) {
  return inletHold && deferralReason === "seam_occupied";
}
