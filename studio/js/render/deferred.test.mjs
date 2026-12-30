import assert from "node:assert/strict";
import test from "node:test";
import { Job, NEXT_FRAME, drain, frameBudget } from "./deferred.js";

test("a job does its budget's worth each frame and hands the result over once", () => {
  let clock = 0, result = [], got = [];
  function* work() { for (let i = 0; i < 10; i++) { clock += 4; result.push(i); yield; } return "whole"; }
  const job = new Job(work(), value => got.push(value), () => clock);
  assert.equal(job.step(10), false);
  assert.equal(result.length, 3);
  while (!job.step(10));
  assert.deepEqual(got, ["whole"]);
  assert.equal(job.frames, 4);
  assert.equal(job.longestMs, 12);
  assert.equal(drain(work()), "whole");
});

test("where the drawing is slow the work does not take one slow frame a piece", () => {
  assert.deepEqual([undefined, 10, 32, 200, 5000].map(frameBudget), [16, 16, 16, 100, 250]);
  const frames = budget => {
    let clock = 0;
    function* uploads() { for (let i = 0; i < 100; i++) { clock += 2; yield NEXT_FRAME; } }
    const job = new Job(uploads(), () => {}, () => clock);
    while (!job.step(budget));
    return job.frames;
  };
  assert.equal(frames(frameBudget(16)), 101, "quick frames: one upload each");
  assert.equal(frames(frameBudget(1000)), 1, "slow frames: as many as fit");
});
