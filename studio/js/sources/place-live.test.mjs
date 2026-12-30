import assert from "node:assert/strict";
import test from "node:test";

import { incidentTracker } from "../accident-accounting.js";
import { PlaceLiveSource } from "./place-live.js";

test("place live source: a change made while paused shows at once, past the frames computed ahead", async () => {
  let tick = 100, closed = [], pending = null;
  const frame = () => ({ observation: { tick, time_ns: tick * 1e8, agents: [], signals: {}, closed_lane_ids: [...closed] }, events: [] });
  const fetchFn = async (path, options) => {
    const body = options?.body ? JSON.parse(options.body) : null;
    if (path.endsWith("/closures")) { pending = body; return new Response("{}"); }
    if (path.endsWith("/step")) {
      const frames = [];
      for (let i = 0; i < body.ticks; i++) {
        tick += 1;
        if (pending) { closed = pending.close ? [pending.close] : []; pending = null; }
        frames.push(frame());
      }
      return new Response(JSON.stringify({ frames }));
    }
    return new Response("{}");
  };
  const source = new PlaceLiveSource({ id: "s", scene: { map: {}, manifest: { step_ns: 1e8 } }, frame: frame() }, { run: "a.jsonl", osm: null }, { fetchFn });
  await source.request(5); // frames ahead of the playhead, as after playing
  assert.equal(await source.setLane("lane", true), true);
  assert.deepEqual(source.frames.findLast(item => item.time <= source.time).observation.closed_lane_ids, ["lane"]);
  assert.equal(await source.setLane("lane", false), true);
  assert.deepEqual(source.frames.findLast(item => item.time <= source.time).observation.closed_lane_ids, []);
  source.dispose();
});

test("place live source: the events up to the moment carried on from come along, once", () => {
  const contact = (time, ...agent_ids) => ({ time, raw: { type: "contact", agent_ids }, incident: {}, incidentRepeat: true });
  const replay = [contact(2, "a", "b"), contact(5, "c", "d"), contact(10, "e", "f"), contact(30, "g", "h")];
  const opened = { id: "s", scene: { map: {}, manifest: { step_ns: 1e8 } },
    frame: { observation: { tick: 100, time_ns: 1e10, agents: [], signals: {} }, events: [{ type: "contact", agent_ids: ["e", "f"] }] } };
  const source = new PlaceLiveSource(opened, { run: "a.jsonl", osm: null }, { fetchFn: async () => new Response("{}") });
  source.seed(replay);
  const tracker = incidentTracker(source.events);
  assert.deepEqual([tracker.count(source.time), tracker.touches(source.time)], [3, 3]);
  assert.equal(replay[0].incidentRepeat, true, "the replay's own rows are not touched");
  source.dispose();
});
