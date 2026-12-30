import assert from "node:assert/strict";
import { test } from "node:test";
import { ReplaySource } from "./replay.js";

test("a demand run opens, and resets, after its warm-up; other runs at their first frame", async () => {
  for (const [generation, opening] of [[{ demand: { warmup_s: 180 } }, 180], [{}, 1]]) {
    const lines = [{ type: "scene", protocol_version: 1, map: { lanes: [] }, manifest: { step_ns: 100_000_000, generation } },
      ...[10, 1790, 1800, 1900].map(tick => ({ type: "frame", observation: { tick, time_ns: tick * 100_000_000, agents: [] } }))];
    const replay = new ReplaySource("warmup");
    await replay.loadStream(new Blob([lines.map(line => JSON.stringify(line)).join("\n")]).stream());
    assert.equal(replay.time, opening);
    replay.seek(190);
    replay.reset();
    assert.equal(replay.time, opening);
    assert.equal(replay.duration.start, 1);
  }
});
