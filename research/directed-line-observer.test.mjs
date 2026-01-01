import assert from "node:assert/strict";
import test from "node:test";

import { createDirectedLineObserver } from "./directed-line-observer.mjs";

const stop = { id: "stop", line_m: [[0, -1, 0], [0, 1, 0]], direction_xy: [1, 0], signal_group_id: "AT" };

function agent(id, x, y = 0, options = {}) {
  return { id, type: "car", valid: true, position_m: [x, y, 0], yaw_rad: 0, length_m: 4, velocity_mps: [4, 0, 0], ...options };
}

function frame(tick, agents, indication = "green") {
  return { tick, time_ns: tick * 100_000_000, agents, signals: { AT: { state: indication } } };
}

test("interpolates the oriented bumper, speed and stable signal on a finite line", () => {
  const observer = createDirectedLineObserver([stop]);
  observer.observe(frame(1, [agent("car-1", -2.25, 0, { source_track_id: "measured", velocity_mps: [3, 4, 0] })]));
  observer.observe(frame(2, [agent("car-1", -1.25, 0, { source_track_id: "measured", velocity_mps: [9, 0, 0] })]));
  assert.deepEqual(observer.result(), [{ line_id: "stop", agent_id: "car-1", source_track_id: "measured", type: "car",
    tick: 1.25, time_ns: 125_000_000, speed_mps: 6, length_m: 4, signal_state: "green" }]);
});

test("can retain the interpolated fraction along the supplied marking endpoints", () => {
  const observer = createDirectedLineObserver([stop], { captureLineFraction: true });
  observer.observe(frame(0, [agent("diagonal", -3, -0.5)]));
  observer.observe(frame(1, [agent("diagonal", 1, 0.5)]));
  assert.equal(observer.result()[0].line_fraction, 0.375);
});

test("counts departure from exactly on the line, breaks gaps, and rejects reverse and exterior crossings", () => {
  const observer = createDirectedLineObserver([stop]);
  observer.observe(frame(1, [agent("missing", -3), agent("arriving", -3), agent("reverse", -1), agent("outside", -3, 1.1)]));
  observer.observe(frame(2, [agent("missing", -2, 0, { valid: false }), agent("arriving", -2), agent("reverse", -3), agent("outside", -1, 1.1)]));
  observer.observe(frame(3, [agent("missing", -1), agent("arriving", -1), agent("skipped", -3)], "red"));
  observer.observe(frame(5, [agent("skipped", -1)]));
  const result = observer.result();
  assert.equal(result.length, 1);
  assert.equal(result[0].agent_id, "arriving");
  assert.equal(result[0].tick, 2);
  assert.equal(result[0].signal_state, null);
});

test("uses custom source bumpers, requires continuity by agent ID, and deduplicates independently per line", () => {
  const observer = createDirectedLineObserver([stop, { id: "exit", line_m: [[4, -1, 0], [4, 1, 0]], direction_xy: [1, 0] }], {
    include: item => item.type === "car",
    identity: item => item.source_track_id,
    front: item => [item.source_front_xy_m[0], -item.source_front_xy_m[1]],
  });
  const track = (id, x, source, props = {}) => agent(id, -20, 0, { source_track_id: source, source_front_xy_m: [x, -1], ...props });
  observer.observe(frame(1, [track("part-one", -1, "fragment"), track("main", -1, "shared"), track("walker", -1, "walker", { type: "pedestrian" })]));
  observer.observe(frame(2, [track("part-two", 1, "fragment"), track("main", 1, "shared"), track("walker", 1, "walker", { type: "pedestrian" })]));
  observer.observe(frame(3, [track("new-main", -1, "shared")]));
  observer.observe(frame(4, [track("new-main", 5, "shared")]));
  assert.deepEqual(observer.result().map(({ line_id, agent_id }) => [line_id, agent_id]), [["stop", "main"], ["exit", "new-main"]]);
});

test("orders simultaneous crossings deterministically and distinguishes elevated traffic", () => {
  const observer = createDirectedLineObserver([stop]);
  const ramp = x => agent("elevated", x, 0, { position_m: [x, 0, 7] });
  observer.observe(frame(0, [agent("z", -4), ramp(-4), agent("a", -4)], "unknown"));
  observer.observe(frame(1, [agent("z", 0), ramp(0), agent("a", 0)], "unknown"));
  assert.deepEqual(observer.result().map(({ agent_id, signal_state }) => [agent_id, signal_state]), [["a", null], ["z", null]]);
});

test("deduplication selects the earliest crossing even when simultaneous identities are reordered", () => {
  const observer = createDirectedLineObserver([stop], { identity: item => item.source_track_id });
  const shared = { source_track_id: "shared" };
  observer.observe(frame(1, [agent("late", -3, 0, shared), agent("early", -2.25, 0, shared)]));
  observer.observe(frame(2, [agent("late", -1, 0, shared), agent("early", -1.25, 0, shared)]));
  assert.deepEqual(observer.result().map(({ agent_id, tick }) => [agent_id, tick]), [["early", 1.25]]);
});

test("validates the crossing configuration and observation ordering", () => {
  assert.throws(() => createDirectedLineObserver([stop, stop]), /duplicate/);
  assert.throws(() => createDirectedLineObserver([{ ...stop, direction_xy: [0, 1] }]), /direction/);
  assert.throws(() => createDirectedLineObserver([{ ...stop, line_m: [[0, 0, 0], [0, 0, 2]] }]), /line/i);
  const observer = createDirectedLineObserver([stop]);
  observer.observe(frame(1, []));
  assert.throws(() => observer.observe(frame(1, [])), /tick/);
});

test("an unbounded line counts crossings beside its segment; the default stays finite (G15 I3)", () => {
  const observe = lines => {
    const observer = createDirectedLineObserver(lines, { captureLineFraction: true });
    observer.observe(frame(1, [agent("beside", -3, 5)]));
    observer.observe(frame(2, [agent("beside", -1, 5)]));
    return observer.result();
  };
  assert.deepEqual(observe([stop]), []);
  const [row] = observe([{ ...stop, bounded: false }]);
  assert.equal(row.line_id, "stop");
  assert.equal(row.tick, 1.5);
  // The fraction is clamped to the segment's end, so downstream consumers still see a value in [0, 1].
  assert.equal(row.line_fraction, 1);
  assert.throws(() => createDirectedLineObserver([{ ...stop, bounded: "no" }]), /bounded/);
});
