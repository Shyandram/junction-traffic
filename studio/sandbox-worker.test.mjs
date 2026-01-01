// The sandbox worker's packed frames (studio/js/sources/sandbox-worker.js) keep the wait reasons of drivers held by a
// flagger ("single_lane_control") or a police officer ("police") through the recording and the JSONL export. The worker
// runs here in node with `self` and `postMessage` stubbed; its loop is driven with "step" messages only.
import assert from "node:assert/strict";
import test from "node:test";

const posted = [];
globalThis.self = globalThis;
globalThis.postMessage = message => posted.push(message);
// The worker's loop channel (only used by play/run) would keep node's event loop alive: a do-nothing stand-in.
globalThis.MessageChannel = class { constructor() { this.port1 = {}; this.port2 = { postMessage() {} }; } };
const { internal } = await import("./js/sources/sandbox-worker.js");
const send = data => self.onmessage({ data });
const exported = () => {
  posted.length = 0;
  send({ type: "export" });
  const message = posted.find(item => item.type === "export");
  assert.ok(message, posted.find(item => item.type === "error")?.message);
  return message.text.trim().split("\n").slice(1).map(line => JSON.parse(line));
};
const waitsIn = frames => new Set(frames.flatMap(frame => frame.observation.agents.map(agent => agent.wait_reason)).filter(Boolean));

// On 臨停閃車 the automatic flagger's stop position sits 1 m short of the parked truck and the cones, so the held head's
// binding constraint is usually the obstruction itself ("queue"). A user flagger with its lines 20 m further out holds
// the head clear of it, so the head waits on the flagger.
test("a flagger's held drivers keep wait_reason single_lane_control in the export", () => {
  send({ type: "create", scenarioId: "obstacle", settings: { seed: 7 } });
  send({ type: "rules", patch: { directors: { "user-1": { role: "flagger", kind: "segment", lane_id: "east", s_m: 170, entry_shift_m: -20,
    exit_shift_m: 20 } } } });
  send({ type: "step", count: 1200 });
  const frames = exported();
  assert.ok(waitsIn(frames).has("single_lane_control"), [...waitsIn(frames)].join());
  assert.ok(frames.some(frame => frame.observation.directors?.length), "director observations are exported");
});

// Police is built but not released (Task 12 ruling): the worker builds worlds without allowPolice, so a police entry
// sent by message is rejected, whether in a "rules" patch or in the settings of "create".
test("the worker rejects a police officer at a junction (police not released)", () => {
  const status = () => posted.filter(item => item.type === "rules").at(-1)?.info.directors.find(d => d.id === "user-1");
  const officer = { "user-1": { role: "police", kind: "junction", junction_id: "J1" } };
  posted.length = 0;
  send({ type: "create", scenarioId: "junction", settings: { seed: 7 } });
  send({ type: "rules", patch: { directors: officer } });
  assert.deepEqual([status()?.status, status()?.reason], ["rejected", "police_disabled"]);
  send({ type: "step", count: 400 });
  assert.ok(!waitsIn(exported()).has("police"));
  posted.length = 0;
  send({ type: "create", scenarioId: "junction", settings: { seed: 7, rules: { directors: officer } } });
  send({ type: "rules", patch: {} });
  assert.deepEqual([status()?.status, status()?.reason], ["rejected", "police_disabled"]);
  assert.equal(internal.allowPolice, false);
});

test("an officer's held drivers keep wait_reason police in the export; live frames carry it too", t => {
  internal.allowPolice = true; // the engine-internal opt-in (no message reaches it)
  t.after(() => { internal.allowPolice = false; });
  send({ type: "create", scenarioId: "junction", settings: { seed: 7 } });
  send({ type: "rules", patch: { directors: { "user-1": { role: "police", kind: "junction", junction_id: "J1" } } } });
  send({ type: "step", count: 1200 });
  const frames = exported();
  assert.ok(waitsIn(frames).has("police"), [...waitsIn(frames)].join());
  posted.length = 0;
  send({ type: "step", count: 1 });
  const live = posted.find(item => item.type === "frame");
  assert.ok(live.directors?.length, "the live frame carries observation.directors");
});

test("without directors the export carries no directors key", () => {
  send({ type: "create", scenarioId: "junction", settings: { seed: 7 } });
  send({ type: "step", count: 200 });
  const frames = exported();
  assert.ok(frames.length > 10);
  assert.ok(frames.every(frame => !("directors" in frame.observation)));
});
