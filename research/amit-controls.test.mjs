import assert from "node:assert/strict";
import test from "node:test";

import { importAmitControls } from "./amit-controls.mjs";
import { ReplayWorld } from "./replay.mjs";

const markings = [
  "stopline,,,,", "Direction,X1,Y1,X2,Y2", "A,3.1,1,3.1,5", "B,9,6,14,6", ",,,,",
  "exitline,,,,", "Direction,X1,Y1,X2,Y2", "A,5,0,7,2", "B,15,0,16,2",
].join("\r\n");
const clock = { step_ns: 100_000_000, duration_ticks: 6, source_time_offset_s: 0 };
const signal = ["Timestep,Duration,AL,AT,BR", "-0.04,0.18,g,r,-", "0.24,0.11,y,g,r"].join("\n");

test("preserves the explicit approach, turn and marking geometry and observes unknown timing gaps", async () => {
  const { map, signalIntervals, diagnostics } = importAmitControls(`\uFEFF${markings}`, signal, clock);
  assert.deepEqual(map.lanes, []);
  assert.deepEqual(map.movements, []);
  assert.deepEqual(map.stop_lines[0], { id: "stopline:A", line_m: [[3.1, -1, 0], [3.1, -5, 0]], source: { approach_id: "A" } });
  assert.deepEqual(map.exit_lines[1], { id: "exitline:B", line_m: [[15, 0, 0], [16, -2, 0]], source: { approach_id: "B" } });
  assert.equal(map.coordinate_frame.registration, "unregistered_local");
  assert.equal(map.import_metadata.controls_resolved, false);
  assert.deepEqual(map.signal_groups, [
    { id: "AL", movement_ids: [], stop_line_ids: ["stopline:A"], source: { approach_id: "A", turn: "left" } },
    { id: "AT", movement_ids: [], stop_line_ids: ["stopline:A"], source: { approach_id: "A", turn: "through" } },
    { id: "BR", movement_ids: [], stop_line_ids: ["stopline:B"], source: { approach_id: "B", turn: "right" } },
  ]);
  assert(diagnostics.some(item => item.code === "amit_uncovered_signal_ticks" && item.uncovered_ticks === 4));
  const intervals = signalIntervals.filter(row => row.signal_group_id === "AL").map(({ tick, until_tick, state }) => [tick, until_tick, state]);
  assert.deepEqual(intervals, [[0, 2, "green"], [3, 4, "yellow"]]);
  const replay = new ReplayWorld();
  const initial = await replay.reset({
    manifest: { coordinate_frame: map.coordinate_frame, schema_version: "0.1", scenario_id: "test-amit", site_id: "synthetic",
      step_ns: clock.step_ns, duration_ticks: clock.duration_ticks }, map, signalIntervals,
    frames: async function* () {
      for (let tick = 0; tick <= clock.duration_ticks; tick++) yield { tick, agents: [] };
    },
  });
  assert.equal(initial.signals.AL.state, "green");
  assert.equal(initial.signals.BR.state, "unknown");
  assert.equal((await replay.step()).observation.signals.AL.state, "green");
  assert.equal((await replay.step()).observation.signals.AL.state, "unknown");
  assert.equal((await replay.step()).observation.signals.AL.state, "yellow");
  await replay.close();
});

test("maps nanosecond-precision epoch strings exactly and clips coverage to the final observation", () => {
  const source = ["Timestep,Duration,AT", "1700000000.000000001,0.000000003,g", "1700000000.000000004,0.000000027,r"].join("\n");
  const report = importAmitControls(markings, source, { step_ns: 1, duration_ticks: 6, source_time_offset_s: "1700000000" });
  assert.deepEqual(report.signalIntervals.map(({ tick, until_tick, state }) => [tick, until_tick, state]), [[1, 4, "green"], [4, 7, "red"]]);
});

test("skips repeated zero-duration markers at the previous signal phase boundary", () => {
  const source = "Timestep,Duration,AT\n0,0.2,r\n0.2,0,r\n0.2,0,r\n0.2,0.3,g";
  const { diagnostics, signalIntervals } = importAmitControls(markings, source, clock);
  assert.deepEqual(signalIntervals.map(({ tick, until_tick, state, source_row }) => [tick, until_tick, state, source_row]),
    [[0, 2, "red", 2], [2, 5, "green", 5]]);
  assert.deepEqual(diagnostics.find(row => row.code === "amit_zero_duration_signal_markers").source_rows, [3, 4]);
  assert.throws(() => importAmitControls(markings, source.replace("0.2,0,r", "0.2,0,y"), clock), /positive.*duration/i);
  assert.throws(() => importAmitControls(markings, source.replace("0.2,0,r", "0.1,0,r"), clock), /positive.*duration/i);
});

test("keeps an unmatched turn signal without assigning it to an exit marker or inventing an approach", () => {
  const lines = `${markings}\r\n,,,,\r\noptional_area,,,,\r\nUnexpected,headers,0,1,2\r\nI,1,2,3,4`;
  const { map, diagnostics } = importAmitControls(lines, "Timestep,Duration,CT,PED-A\n0,1,g,r", clock);
  assert.deepEqual(map.signal_groups, [{ id: "CT", movement_ids: [], stop_line_ids: [], source: { approach_id: "C", turn: "through" } }]);
  for (const code of ["amit_unsupported_marking_block", "amit_unmatched_signal_approach", "amit_unsupported_signal_column"]) {
    assert(diagnostics.some(item => item.code === code));
  }
});

test("rejects conflicting source timing and malformed or duplicate geometry", () => {
  assert.throws(() => importAmitControls(markings, "Timestep,Duration,AL\n0,0.2,g\n0.19,0.2,r", clock), /overlap/i);
  assert.throws(() => importAmitControls(markings, "Timestep,Duration,AL\n0,0,g", clock), /positive.*duration/i);
  assert.throws(() => importAmitControls(markings, "Timestep,Duration,AL,AL\n0,0.1,g,r", clock), /duplicate.*column/i);
  assert.throws(() => importAmitControls(markings.replace("B,9,6,14,6", "A,1,3,7,9"), signal, clock), /duplicate.*stopline:A/i);
  assert.throws(() => importAmitControls(markings.replace("A,3.1,1,3.1,5", "A,3.1,1,3.1,1"), signal, clock), /zero.length/i);
});
