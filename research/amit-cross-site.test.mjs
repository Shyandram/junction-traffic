import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { summarizeAmitPhaseDiagnostics } from "./amit-cross-site-metrics.mjs";

const cliPath = fileURLToPath(new URL("./amit-cross-site-cli.mjs", import.meta.url));

function run(...args) {
  const result = spawnSync(process.execPath, [cliPath, ...args], { encoding: "utf8" });
  assert.ifError(result.error);
  return result;
}

async function writeClip(prefix, { approach, exit, stop, end, speed, firstRedSeconds = 0 }) {
  const rows = ["Timestep,Frame,Vehicle ID,Front X,Front Y,Rear X,Rear Y,Length,Width,Speed,Acceleration,intersection in,intersection out,class"];
  for (let frame = 1; frame <= 150; frame++) {
    const time = (frame * 0.1001001).toFixed(2);
    for (const [id, start, length, width, type] of [[1, 1, 4.5, 1.8, "c"], [2, 45, 1.9, 0.7, "m"]]) {
      if (frame < start) continue;
      const x = (frame - start) * 0.1001001 * speed;
      rows.push(`${time},${frame},${id},${x.toFixed(3)},1,${(x - length).toFixed(3)},1,${length},${width},${speed},0,${approach}I,${exit}O,${type}`);
    }
  }
  await Promise.all([
    writeFile(`${prefix}_TRJ.csv`, rows.join("\n") + "\n"),
    writeFile(`${prefix}_linemarking.csv`, `stopline,,,,\nDirection,X1,Y1,X2,Y2\n${approach},${stop},-2,${stop},4\n,,,,\nexitline,,,,\nDirection,X1,Y1,X2,Y2\n${exit},${end},-2,${end},4\n`),
    writeFile(`${prefix}_signal.csv`, `Timestep,Duration,${approach}T\n${firstRedSeconds ? `0,${firstRedSeconds},r\n` : ""}${firstRedSeconds},${15 - firstRedSeconds},g\n`),
  ]);
}

test("cross-site CLI freezes the training profile and uses each site's declared geometry and control", async t => {
  const directory = await mkdtemp(join(tmpdir(), "junction-amit-sites-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const training = join(directory, "A03-01");
  const held = join(directory, "A04-01");
  await writeClip(training, { approach: "A", exit: "C", stop: 14, end: 27, speed: 8 });
  await writeClip(held, { approach: "B", exit: "D", stop: 19, end: 32, speed: 7, firstRedSeconds: 3.5 });
  const bindings = ["--training-movement", "A:C", "--holdout-movement", "B:D"];
  const original = run(training, held, ...bindings, "--release", "4.3");
  assert.equal(original.status, 0, original.stderr);
  const report = JSON.parse(original.stdout);
  assert.equal(report.scope, "cross-site-holdout-single-through");
  assert.equal(report.calibration.site_id, "A03");
  assert.equal(report.calibration.geometry.signal_group_id, "AT");
  assert.equal(report.holdouts[0].site_id, "A04");
  assert.equal(report.holdouts[0].geometry.signal_group_id, "BT");
  assert.deepEqual(report.holdouts[0].geometry.stop.line_m, [[19, 2, 0], [19, -4, 0]]);
  assert.deepEqual(report.holdouts[0].boundary_demand, { car: 1, motorcycle: 1 });
  assert.equal(report.holdouts[0].phase_diagnostics.field.by_arrival_phase.green.motorcycle.stop_to_exit.completed, 1);
  const exposure = report.holdouts[0].red_exposure;
  assert.equal(exposure.field.car.crossed_red, 1);
  assert.equal(exposure.field.car.clearance.crossed_red_with_sustained_clear, 1);
  assert.equal(exposure.simulation.car.crossed_red, 0);
  assert.equal(exposure.simulation.car.stayed_upstream, 1);
  assert.equal(exposure.simulation.car.clearance.sustained_clear, 1);

  await writeClip(held, { approach: "B", exit: "D", stop: 19, end: 32, speed: 12 });
  const changed = run(training, held, ...bindings);
  assert.equal(changed.status, 0, changed.stderr);
  const changedReport = JSON.parse(changed.stdout);
  assert.deepEqual(changedReport.candidate_scores, report.candidate_scores);
  assert.deepEqual(changedReport.selected_profile, report.selected_profile);
  assert.notEqual(changedReport.holdouts[0].field.by_type.motorcycle.entry_to_exit.p50_s,
    report.holdouts[0].field.by_type.motorcycle.entry_to_exit.p50_s);
});

test("cross-site CLI requires explicit bindings and an independent site", () => {
  const training = "A03-01";
  assert.match(run(training, "A04-01").stderr, /training-movement/i);
  const same = run(training, "A03-02", "--training-movement", "A:C", "--holdout-movement", "A:C");
  assert.equal(same.status, 1);
  assert.match(same.stderr, /different site/i);
  const turn = run(training, "A04-01", "--training-movement", "A:B", "--holdout-movement", "A:C");
  assert.equal(turn.status, 1);
  assert.match(turn.stderr, /opposite/i);
});

test("phase diagnostics retain missing endpoints and distinguish simultaneous green passages", () => {
  const passage = (agent_id, type, line_id, seconds, signal_state = null) =>
    ({ agent_id, type, line_id, time_ns: seconds * 1e9, signal_state });
  const records = [
    passage("a", "car", "entry", 1, "red"),
    passage("b", "motorcycle", "entry", 2, "red"),
    passage("c", "motorcycle", "entry", 3, "green"),
    passage("d", "car", "entry", 3),
    passage("a", "car", "stop", 4, "green"),
    passage("b", "motorcycle", "stop", 5, "green"),
    passage("c", "motorcycle", "stop", 7, "green"),
    passage("d", "car", "stop", 7, "green"),
    passage("a", "car", "exit", 8),
    passage("c", "motorcycle", "exit", 9),
    passage("e", "motorcycle", "entry", 11, "yellow"),
    passage("e", "motorcycle", "exit", 12),
  ];
  const signals = [{ tick: 3, until_tick: 5, state: "green" }, { tick: 5, until_tick: 10, state: "green" }];
  const result = summarizeAmitPhaseDiagnostics(records, signals, 1e9);
  const arrival = result.by_arrival_phase;
  assert.deepEqual(arrival.red.car.entry_to_stop, { completed: 1, unobserved_end: 0, p50_s: 3, p90_s: 3 });
  assert.deepEqual(arrival.red.motorcycle.stop_to_exit, { completed: 0, unobserved_end: 1, p50_s: null, p90_s: null });
  assert.equal(arrival.yellow.motorcycle.entry_to_stop.unobserved_end, 1);
  assert.equal(arrival.yellow.motorcycle.exit_without_ordered_stop, 1);
  assert.equal(arrival.unknown.car.entries, 1);
  assert.deepEqual(result.same_green_passages.headway_by_pair.car_to_motorcycle, { count: 1, p50_s: 1, p90_s: 1 });
  assert.equal(result.same_green_passages.simultaneous_groups, 1);
  assert.equal(result.same_green_passages.unassigned_adjacent_pairs, 1);

  const observedPhases = new Map([["a", "red"], ["b", "red"], ["c", "red"]]);
  const paired = summarizeAmitPhaseDiagnostics(records, signals, 1e9, observedPhases);
  assert.equal(paired.by_arrival_phase.green.motorcycle.entries, 0);
  assert.equal(paired.by_arrival_phase.red.motorcycle.entries, 2);
  assert.deepEqual(paired.by_arrival_phase.red.motorcycle.stop_to_exit,
    { completed: 1, unobserved_end: 1, p50_s: 2, p90_s: 2 });
});

test("red passage timing retains unknown phases and red windows with no observed onset", () => {
  const signals = [{ tick: 0, until_tick: 3, state: "red" }, { tick: 3, until_tick: 6, state: "green" },
    { tick: 6, until_tick: 7, state: "yellow" }, { tick: 7, until_tick: 9, state: "red" },
    { tick: 9, until_tick: 12, state: "red" }, { tick: 13, until_tick: 16, state: "red" }];
  const stop = (seconds, signal_state, type = "motorcycle") => ({ line_id: "stop", type, signal_state,
    agent_id: String(seconds), time_ns: Math.round(seconds * 1e9) });
  const records = [stop(1, "red"), stop(5, "green"), stop(6.99, null), stop(7.2, "red"), stop(8, "red"),
    stop(9.9, "red"), stop(10, "red"), stop(14, "red"), stop(15, "red", "car"),
    stop(17, "red", "car"), { ...stop(18, "red"), line_id: "exit" }];
  const { stop_signal_timing: timing } = summarizeAmitPhaseDiagnostics(records, signals, 1e9);
  assert.deepEqual(timing.motorcycle, { observed_stop_passages: 8, phases: { green: 1, yellow: 0, red: 6, unknown: 1 },
    red_after_onset: { under_1_s: 1, from_1_to_under_3_s: 2, at_least_3_s: 1, unobserved_onset: 2, interval_unmatched: 0 } });
  assert.deepEqual(timing.car, { observed_stop_passages: 2, phases: { green: 0, yellow: 0, red: 2, unknown: 0 },
    red_after_onset: { under_1_s: 0, from_1_to_under_3_s: 0, at_least_3_s: 0, unobserved_onset: 1, interval_unmatched: 1 } });
});
