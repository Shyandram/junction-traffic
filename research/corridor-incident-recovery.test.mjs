import assert from "node:assert/strict";
import test from "node:test";

import { compareRecoveryTimeline } from "./incident-recovery-observer.mjs";
import { compareIncidentRecovery, createIncidentRecoveryReplay } from "./corridor-incident-recovery-demo.mjs";

const stepNs = 100_000_000;
const row = (tick, status = "open", queue = 0, passed = 0, exited = 0) => ({
  tick, status, queue: queue === null ? null : { vehicles: queue, length_m: queue * 6 }, passed, exited,
});

test("measures service, queue recovery and reopened episodes at distinct times", () => {
  const actual = [row(0), row(1, "closed", 1), row(2, "restricted", 1), row(3, "restricted", 1, 1),
    row(4, "closed", 1, 1), row(5, "open", 1, 1), row(6, "open", 0, 2), row(7, "open", 0, 2, 1),
    row(8, "open", 0, 2, 2), row(9, "open", 0, 2, 2)];
  const reference = actual.map(({ tick }) => row(tick, "open", 0, tick >= 2 ? 2 : 0, tick >= 3 ? 2 : 0));
  const result = compareRecoveryTimeline(reference, actual, { step_ns: stepNs, confirmation_ticks: 2 });
  assert.deepEqual(result.episodes.map(episode => [episode.close_tick, episode.reopen_tick, episode.first_passage_tick,
    episode.full_release_tick, episode.queue_clear_tick, episode.recovery_tick, episode.status]), [
    [1, 2, 3, null, null, null, "reclosed"], [4, 5, 6, 5, 6, 8, "recovered"],
  ]);
  assert.equal(result.episodes[1].recovery_confirmed_tick, 9);
  assert.equal(result.peak_exit_deficit, 2);
  assert.equal(result.excess_queue_vehicle_seconds, 0.5);
});

test("measures a lane-only restriction without counting traffic on unaffected lanes as reopening", () => {
  const actual = [row(0), row(1, "restricted", 2), row(2, "restricted", 1, 1, 1),
    row(3, "open", 1, 1, 1), row(4, "open", 0, 2, 2), row(5, "open", 0, 2, 2)];
  const reference = actual.map(({ tick }) => row(tick, "open", 0, tick >= 2 ? 2 : 0, tick >= 2 ? 2 : 0));
  const result = compareRecoveryTimeline(reference, actual, { step_ns: stepNs, confirmation_ticks: 2 });
  assert.deepEqual(result.episodes, [{
    close_tick: 1, left_censored: false, reopen_tick: 3, full_release_tick: 3, first_passage_tick: 4,
    queue_clear_tick: 4, recovery_tick: 4, recovery_confirmed_tick: 5, status: "recovered",
  }]);
  assert.equal(result.peak_exit_deficit, 1);
  assert.equal(result.excess_queue_vehicle_seconds, 0.4);
});

test("escalating an observed restriction to a full closure preserves the episode onset", () => {
  const actual = [row(7, "restricted", 2), row(8, "closed", 3), row(9, "restricted", 1, 1),
    row(10, "open", 0, 2, 2)];
  const reference = actual.map(({ tick }) => row(tick));
  const { episodes } = compareRecoveryTimeline(reference, actual, { step_ns: stepNs, confirmation_ticks: 1 });
  assert.equal(episodes.length, 1);
  assert.equal(episodes[0].close_tick, 7);
  assert.equal(episodes[0].left_censored, true);
  assert.equal(episodes[0].reopen_tick, 9);
  assert.equal(episodes[0].first_passage_tick, 9);
  assert.equal(episodes[0].full_release_tick, 10);
  assert.equal(episodes[0].status, "recovered");
});

test("unknown queue coverage breaks confirmation and a short report does not imply recovery", () => {
  const actual = [row(0), row(1, "closed", 1), row(2), row(3, "open", null), row(4), row(5)];
  const reference = actual.map(({ tick }) => row(tick));
  const censored = compareRecoveryTimeline(reference, actual, { step_ns: stepNs, confirmation_ticks: 3 });
  assert.equal(censored.episodes[0].status, "right_censored");
  assert.equal(censored.episodes[0].recovery_tick, null);
  assert.equal(censored.unknown_queue_ticks, 1);
  const result = compareRecoveryTimeline([...reference, row(6)], [...actual, row(6)], { step_ns: stepNs, confirmation_ticks: 3 });
  assert.equal(result.episodes[0].recovery_tick, 4);
  assert.equal(result.episodes[0].recovery_confirmed_tick, 6);
  assert.throws(() => compareRecoveryTimeline(reference, actual.slice(1), { step_ns: stepNs }), /shared clock/i);
});

test("a recording that starts and ends with an occupied closure is censored at both ends", () => {
  const actual = [row(4, "closed", 2, 4, 4), row(5, "closed", 2, 4, 4)];
  const reference = [row(4, "open", 0, 4, 4), row(5, "open", 0, 5, 4)];
  const { episodes } = compareRecoveryTimeline(reference, actual, { step_ns: stepNs });
  assert.equal(episodes[0].left_censored, true);
  assert.equal(episodes[0].status, "right_censored");
  assert.equal(episodes[0].reopen_tick, null);
  assert.equal(episodes[0].first_passage_tick, null);
});

test("bridge reopening policies preserve demand and the road below while queuing response changes", () => {
  const { immediate, staged, reclosure } = compareIncidentRecovery();
  assert.equal(immediate.completed, staged.completed);
  assert.equal(staged.completed, reclosure.completed);
  assert.deepEqual(immediate.lower_exits, staged.lower_exits);
  assert.deepEqual(staged.lower_exits, reclosure.lower_exits);
  assert.equal(immediate.episodes[0].reopen_tick, staged.episodes[0].reopen_tick);
  assert(staged.episodes[0].first_passage_tick < staged.episodes[0].full_release_tick);
  assert(staged.episodes[0].recovery_tick > immediate.episodes[0].recovery_tick);
  assert.deepEqual(reclosure.episodes.map(row => row.status), ["reclosed", "recovered"]);
  assert.deepEqual(createIncidentRecoveryReplay("staged").actions.map(row => row.arrivals),
    createIncidentRecoveryReplay("immediate").actions.map(row => row.arrivals));
});
