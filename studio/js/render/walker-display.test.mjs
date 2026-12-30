import assert from "node:assert/strict";
import test from "node:test";

import { createWalkerDisplay } from "./walker-display.js";

const person = (id, x, y, extra = {}) => ({ id, type: "pedestrian", position_m: [x, y, 0], yaw_rad: 0, velocity_mps: [0, 0, 0], crosswalk_id: "c", ...extra });
const gap = (a, b) => Math.hypot(a.position_m[0] - b.position_m[0], a.position_m[1] - b.position_m[1]);

test("people waiting at one crossing stand apart, behind the entry, and keep their places", () => {
  const apply = createWalkerDisplay();
  const agents = [1, 2, 3, 4, 5].map(i => person(`w${i}`, 0, 0, { wait_reason: "crosswalk_entry" }));
  const first = apply(agents, 0);
  for (const [i, a] of first.entries()) {
    assert.ok(a.position_m[0] <= 0.1, "not beyond the entry, on the road side");
    for (const b of first.slice(i + 1)) assert.ok(gap(a, b) >= 0.55, `${a.id} ${b.id}`);
  }
  assert.deepEqual(apply(agents.slice(1), 1e8)[0].position_m, first[1].position_m);
});

test("polygon-only sandbox crossings keep the positions assigned by the engine, even alongside mapped paths", () => {
  const apply = createWalkerDisplay();
  const crosswalks = [
    { id: "cross-W", polygon_m: [[0, -1], [0, 1], [8, 1], [8, -1]] },
    { id: "c", path_m: [[10, 0], [18, 0]] },
  ];
  const wait = { wait_reason: "signal" };
  const agents = [person("a", 0, 0.4, { ...wait, crosswalk_id: "cross-W" }), person("b", 10, 0, wait), person("c", 10, 0, wait)];
  const empty = [];
  assert.equal(apply(empty, 0, crosswalks), empty);
  const [sandbox, b, c] = apply(agents, 1e8, crosswalks);
  assert.deepEqual(sandbox.position_m, [0, 0.4, 0]);
  assert.equal(sandbox.yaw_rad, agents[0].yaw_rad);
  assert.ok(gap(b, c) >= 0.55);
});

test("each end of a crossing has its own queue", () => {
  const apply = createWalkerDisplay();
  const out = apply([person("a", 0, 0, { wait_reason: "crosswalk_entry" }), person("b", 8, 0, { wait_reason: "crosswalk_entry", yaw_rad: Math.PI })], 0);
  assert.ok(out[0].position_m[0] > -0.2 && out[1].position_m[0] < 8.2 && Math.abs(out[1].position_m[1]) < 0.2);
});

test("on an island people stand in one line, not back onto the other carriageway", () => {
  const apply = createWalkerDisplay();
  const crosswalks = [{ id: "walk-crossing:7:0", path_m: [[0, 0, 0], [7, 0, 0]] }, { id: "walk-crossing:7:1", path_m: [[-7, 0, 0], [-1, 0, 0]] }];
  const agents = [1, 2, 3, 4, 5, 6].map(i => person(`w${i}`, 0, 0, { wait_reason: "crosswalk_entry", crosswalk_id: "walk-crossing:7:0" }));
  const out = apply(agents, 0, crosswalks);
  for (const [i, a] of out.entries()) {
    assert.ok(Math.abs(a.position_m[0]) <= 0.1, `${a.id} ${a.position_m}`);
    for (const b of out.slice(i + 1)) assert.ok(gap(a, b) >= 0.55);
  }
});

test("a figure turns and catches up at walking pace, and its drawn speed is the speed it moves at", () => {
  const apply = createWalkerDisplay(), walking = (x, y, yaw, v) => [person("w", x, y, { yaw_rad: yaw, velocity_mps: [...v, 0] })];
  apply(walking(0, 0, 0, [1.3, 0]), 0);
  const [turned] = apply(walking(0, 0.13, Math.PI / 2, [0, 1.3]), 1e8);
  assert.ok(turned.yaw_rad > 0 && turned.yaw_rad <= 0.5 + 1e-9, `${turned.yaw_rad}`);
  const [jumped] = apply(walking(0, 1.13, Math.PI / 2, [0, 1.3]), 2e8);
  assert.ok(gap(jumped, turned) <= 0.25 + 1e-9);
  assert.ok(Math.abs(jumped.speed - gap(jumped, turned) / 0.1) < 1e-6);
});

test("anything that is not a walker on the network is left as it was", () => {
  const apply = createWalkerDisplay(), agents = [{ id: "car", type: "car", position_m: [0, 0, 0] }, { id: "p", type: "pedestrian", position_m: [0, 0, 0] }];
  assert.equal(apply(agents, 0), agents);
});
