// The road surfaces that signal posts keep out of are looked up by place: a town has thousands of lanes and a post asks of a few.
import assert from "node:assert/strict";
import test from "node:test";
import { nearestStation, poseAlong } from "./geometry.js";
import { carriageway } from "./signal-places.js";

// A path that counts how often one of its points is read.
const counted = (points, tally) => new Proxy(points, { get: (target, key) => { if (/^\d+$/.test(String(key))) tally.reads++; return target[key]; } });
const width = () => 3;

test("a question about one spot reads nothing of the roads far from it, long ones included", () => {
  const tally = { reads: 0 };
  const lanes = [{ id: "near", centerline_m: [[-10, 0, 0], [10, 0, 0]] },
    // A long bent road whose bounding box holds the spot, its own line far off.
    { id: "round", centerline_m: counted([[-500, -500, 0], [500, -500, 0], [500, 500, 0]], tally) },
    ...Array.from({ length: 200 }, (_, i) => ({ id: `f${i}`, centerline_m: counted([[1000 + i * 5, 0, 0], [1000 + i * 5, 50, 0]], tally) }))];
  const clear = carriageway({ lanes }, width);
  tally.reads = 0;
  assert.equal(clear([0, 5, 0], 1), true);
  assert.equal(clear([0, 1, 0], 1), false);
  assert.equal(clear.height([0, 8, 0], 0), 0);
  assert.equal(clear.edge([0, 3, 0]).distance, 1.5);
  assert.equal(tally.reads, 0);
});

test("a long road beside the spot is read near the spot only", () => {
  const tally = { reads: 0 };
  const long = Array.from({ length: 2000 }, (_, i) => [i * 5, 0, i * 0.001]);
  const clear = carriageway({ lanes: [{ id: "long", centerline_m: counted(long, tally) }] }, width);
  tally.reads = 0;
  assert.equal(clear([5002, 1, 1], 1), false);
  assert.equal(clear.edge([5002, 3, 1]).distance, 1.5);
  assert.ok(tally.reads < 300, `${tally.reads} points read`);
});

test("along bent roads the station and the height are those of walking the whole road", () => {
  let seed = 11;
  const next = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let k = 0; k < 40; k++) {
    let [x, y, z] = [0, 0, 0];
    const path = Array.from({ length: 30 }, (_, i) => [x += next() * 8 - (i % 7 ? 2 : 4), y += i % 9 ? next() * 8 - 4 : 0, z += next() - 0.5]);
    const clear = carriageway({ lanes: [{ id: "a", centerline_m: path }] }, width);
    for (let q = 0; q < 50; q++) {
      const at = path[q % path.length], p = [at[0] + next() * 6 - 3, at[1] + next() * 6 - 3, at[2]];
      const near = nearestStation(path, p), height = poseAlong(path, near.s).position[2];
      const expected = near.distance < 1.5 + 20 && Math.abs(height - 0.25) < 3 ? height : 0.25;
      assert.equal(clear.height(p, 0.25), expected);
    }
  }
});

test("the answers are those of looking at every road", () => {
  let seed = 7;
  const next = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const lanes = Array.from({ length: 120 }, (_, i) => {
    const x = next() * 400 - 200, y = next() * 400 - 200;
    return { id: `l${i}`, centerline_m: [[x, y, 0], [x + next() * 90 - 45, y + next() * 90 - 45, next() * 8], [x + next() * 90 - 45, y + next() * 90 - 45, 0]] };
  });
  const clear = carriageway({ lanes }, width);
  // The same roads one at a time, where there is nothing to look up.
  const each = lanes.map(lane => carriageway({ lanes: [lane] }, width));
  for (let k = 0; k < 2000; k++) {
    const p = [next() * 440 - 220, next() * 440 - 220, next() * 4];
    for (const margin of [0, 2.5]) assert.equal(clear(p, margin), each.every(one => one(p, margin)));
  }
});
