import { requireValid } from "./road-map.mjs";

const states = new Set(["open", "restricted", "closed"]);
const clock = value => Number.isSafeInteger(value) && value >= 0;
const validQueue = row => row === null || row && clock(row.vehicles) && Number.isFinite(row.length_m) && row.length_m >= 0;

export function compareRecoveryTimeline(reference, incident, { step_ns: stepNs, confirmation_ticks: confirmation = 5 } = {}) {
  requireValid(Array.isArray(reference) && Array.isArray(incident) && reference.length > 0 && reference.length === incident.length &&
    clock(stepNs) && stepNs > 0 && clock(confirmation) && confirmation > 0, "Expected recovery traces with a shared clock and confirmation window");
  const episodes = [];
  let episode, previous, previousReference, hasFullClosure = false, queueStreak = 0, recoveryStreak = 0;
  let peak_queue_vehicles = 0, peak_queue_length_m = 0, peak_exit_deficit = 0, excessQueueTicks = 0, unknown_queue_ticks = 0;
  for (const [index, current] of incident.entries()) {
    const control = reference[index];
    requireValid(clock(current?.tick) && current.tick === control?.tick && (!previous || current.tick === previous.tick + 1),
      "Recovery traces must use the same contiguous shared clock");
    requireValid(states.has(current.status) && control.status === "open" && validQueue(current.queue) && validQueue(control.queue),
      "Invalid recovery road state or queue observation");
    for (const [row, prior] of [[current, previous], [control, previousReference]]) {
      requireValid(clock(row.passed) && clock(row.exited) && (!prior || row.passed >= prior.passed && row.exited >= prior.exited),
        "Recovery passage and exit counts must be cumulative");
    }
    const { tick, status, queue } = current;
    const startsRestriction = status !== "open" && (!previous || previous.status === "open");
    const reclosesAfterPartialRelease = status === "closed" && previous?.status === "restricted" && episode.reopen_tick !== null;
    if (startsRestriction || reclosesAfterPartialRelease) {
      if (episode && episode.recovery_tick === null) episode.status = "reclosed";
      episode = { close_tick: tick, left_censored: previous === undefined, reopen_tick: null, full_release_tick: null, first_passage_tick: null,
        queue_clear_tick: null, recovery_tick: null, recovery_confirmed_tick: null, status: "right_censored" };
      episodes.push(episode);
      hasFullClosure = false;
      queueStreak = recoveryStreak = 0;
    }
    if (episode) {
      const deficit = control.exited - current.exited;
      peak_exit_deficit = Math.max(peak_exit_deficit, deficit);
      if (queue) {
        peak_queue_vehicles = Math.max(peak_queue_vehicles, queue.vehicles);
        peak_queue_length_m = Math.max(peak_queue_length_m, queue.length_m);
      }
      const covered = queue !== null && control.queue !== null;
      if (covered) excessQueueTicks += Math.max(0, queue.vehicles - control.queue.vehicles);
      else unknown_queue_ticks++;
      if (status === "closed") hasFullClosure = true;
      const released = status === "open" || (status === "restricted" && hasFullClosure);
      if (released) {
        episode.reopen_tick ??= tick;
        if (status === "open") episode.full_release_tick ??= tick;
        if (current.passed > previous.passed) episode.first_passage_tick ??= tick;
        const queueCleared = covered && queue.vehicles <= control.queue.vehicles && queue.length_m <= control.queue.length_m + 1e-6;
        queueStreak = queueCleared ? queueStreak + 1 : 0;
        if (queueStreak >= confirmation) episode.queue_clear_tick ??= tick - confirmation + 1;
        recoveryStreak = queueCleared && status === "open" && deficit <= 0 ? recoveryStreak + 1 : 0;
        if (recoveryStreak >= confirmation && episode.recovery_tick === null) {
          episode.recovery_tick = tick - confirmation + 1;
          episode.recovery_confirmed_tick = tick;
          episode.status = "recovered";
        }
      }
    }
    previous = current;
    previousReference = control;
  }
  return { episodes, peak_queue_vehicles, peak_queue_length_m, peak_exit_deficit, unknown_queue_ticks,
    excess_queue_vehicle_seconds: excessQueueTicks * stepNs / 1e9 };
}
