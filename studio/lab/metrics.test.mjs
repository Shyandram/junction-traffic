import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { IDENTITY_KEYS, MAX_METRICS, flattenNumeric, lastJson, readResultMetrics, replayMetrics, tagMetrics } from "./metrics.mjs";

const names = (value) => flattenNumeric(value).metrics.map((m) => m.name).sort();

test("exports the documented constants", () => {
  assert.deepEqual(IDENTITY_KEYS, ["condition", "variant", "capacity", "mode", "case", "id", "name"]);
  assert.equal(MAX_METRICS, 5000);
});

test("flattens objects, labels arrays by identity keys and skips strings", () => {
  const { metrics } = flattenNumeric({ ok: true, runs: [
    { capacity: 1, by_type: { car: { completed: 79 } }, trace_sha256: "ab" },
    { capacity: 2, by_type: { car: { completed: 80 } } }], xs: [3, 4] });
  const map = Object.fromEntries(metrics.map(m => [m.name, m.value]));
  assert.equal(map["runs.capacity=1.by_type.car.completed"], 79);
  assert.equal(map["runs.capacity=2.by_type.car.completed"], 80);
  assert.equal(map.ok, 1);
  assert.equal(map["xs[0]"], 3);
  assert.ok(!("runs.capacity=1.capacity" in map));   // the identity field itself is a label, not a metric
  assert.ok(!Object.keys(map).some(name => name.includes("sha")));
});

test("duplicate identity values fall back to indices", () => {
  const { metrics } = flattenNumeric({ runs: [{ mode: "a", v: 1 }, { mode: "a", v: 2 }] });
  assert.deepEqual(metrics.map(m => m.name).sort(), ["runs[0].v", "runs[1].v"]);
});

test("caps metric count", () => {
  const r = flattenNumeric({ big: Array.from({ length: 6000 }, (_, i) => i) });
  assert.equal(r.metrics.length, 5000); assert.equal(r.truncated, true);
});

test("exactly MAX_METRICS metrics is not truncated", () => {
  const r = flattenNumeric({ big: Array.from({ length: 5000 }, (_, i) => i) });
  assert.equal(r.metrics.length, 5000); assert.equal(r.truncated, false);
});

test("identity key is the first qualifying key in IDENTITY_KEYS order", () => {
  // condition repeats so it does not qualify; variant is present everywhere and distinct
  assert.deepEqual(names({ r: [{ condition: "a", variant: "x", v: 1 }, { condition: "a", variant: "y", v: 2 }] }),
    ["r.variant=x.v", "r.variant=y.v"]);
  // mode is missing from one element so it does not qualify; id does
  assert.deepEqual(names({ r: [{ mode: "a", id: 1, v: 1 }, { id: 2, v: 2 }] }), ["r.id=1.v", "r.id=2.v"]);
});

test("non-finite numbers, null, strings and non-scalar identity values are dropped or indexed", () => {
  assert.deepEqual(names({ a: null, b: "x", c: Number.NaN, d: false, e: [] }), ["d"]);
  assert.deepEqual(names({ r: [{ id: { x: 1 }, v: 1 }, { id: { x: 2 }, v: 2 }] }),
    ["r[0].id.x", "r[0].v", "r[1].id.x", "r[1].v"]);
  assert.deepEqual(names({ r: [{ id: 1, v: 1 }, 7] }), ["r[0].id", "r[0].v", "r[1]"]);
});

test("top-level arrays and nested arrays flatten without a leading dot", () => {
  assert.deepEqual(names([{ name: "a", v: 1 }, { name: "b", v: 2 }]), ["name=a.v", "name=b.v"]);
  assert.deepEqual(names({ m: [[1, 2], [3]] }), ["m[0][0]", "m[0][1]", "m[1][0]"]);
});

test("lastJson finds the final JSON document after log lines", () => {
  assert.deepEqual(lastJson("log line\n{\n  \"a\": 1\n}\n"), { a: 1 });
  assert.deepEqual(lastJson("progress\n{\"a\":1}\n{\"b\":2}\n"), { b: 2 });
  assert.equal(lastJson("no json here"), null);
  assert.equal(lastJson("{\"a\": 1"), null);  // truncated
});

test("lastJson parses whole text, arrays and ignores bare scalars", () => {
  assert.deepEqual(lastJson("{\"a\": 1}"), { a: 1 });
  assert.deepEqual(lastJson("note\n[1, 2]\n"), [1, 2]);
  assert.equal(lastJson("42"), null);
  assert.equal(lastJson(""), null);
  assert.equal(lastJson(null), null);
});

test("lastJson tolerates trailing text after the document", () => {
  assert.deepEqual(lastJson("{\"a\":1}\ndone\n"), { a: 1 });
  assert.deepEqual(lastJson("start\n{\n  \"a\": [1, 2],\n  \"b\": { \"c\": 3 }\n}\nfinished in 3s\n"),
    { a: [1, 2], b: { c: 3 } });
});

test("lastJson ignores braces and escaped quotes inside strings", () => {
  assert.deepEqual(lastJson("x\n{\"s\":\"}{\"}\nbye"), { s: "}{" });
  assert.deepEqual(lastJson("x\n{\"s\":\"a\\\"}\"}\nbye"), { s: "a\"}" });
});

test("lastJson stays fast on large stdout with a truncated tail", () => {
  const lines = Array.from({ length: 20000 }, (_, i) => `{"i":${i}}`);
  const text = `${lines.join("\n")}\n{"trunc":`;
  const t0 = performance.now();
  assert.deepEqual(lastJson(text), { i: 19999 });
  assert.ok(performance.now() - t0 < 500);
});

test("lastJson gives up after 200 candidates", () => {
  const text = `{"ok":1}\n${Array.from({ length: 300 }, () => "{\"bad\":").join("\n")}`;
  assert.equal(lastJson(text), null);
});

test("tagMetrics adds a null unit and the source", () => {
  assert.deepEqual(tagMetrics([{ name: "a", value: 1 }], "stdout-json"),
    [{ name: "a", value: 1, unit: null, source: "stdout-json" }]);
});

const tmp = () => mkdtemp(join(tmpdir(), "junction-metrics-"));

test("replay metrics count events, agents and duration", async () => {
  const dir = await tmp();
  const fixturePath = join(dir, "run.jsonl");
  const frame = (tick, agents, events) => JSON.stringify({ type: "frame",
    observation: { tick, time_ns: tick * 1e9, agents }, ...(events ? { events } : {}) });
  await writeFile(fixturePath, [
    JSON.stringify({ type: "scene", map: {} }),
    frame(0, [{ id: "c1", type: "car" }, { id: "m1", type: "motorcycle" }]),
    "",
    frame(1, [{ id: "c1", type: "car" }], [{ type: "contact" }, { type: "contact" }]),
    JSON.stringify({ type: "note" }),
    "not json",
    frame(2, [{ id: "c1", type: "car" }], [{ type: "lane_enter" }]),
  ].join("\n") + "\n");
  const skipped = [];
  const m = Object.fromEntries((await replayMetrics(fixturePath, { onSkipped: n => skipped.push(n) })).map(x => [x.name, x]));
  assert.deepEqual(skipped, [1]); // "not json"; blank lines and non-frame rows are not errors
  assert.equal(m["events.contact"].value, 2); assert.equal(m["events.contact"].unit, "count");
  assert.equal(m["events.lane_enter"].value, 1);
  assert.equal(m["agents.seen"].value, 2); assert.equal(m["agents.seen.motorcycle"].value, 1);
  assert.equal(m["agents.seen.car"].value, 1);
  assert.equal(m["agents.final"].value, 1);
  assert.equal(m.duration_s.value, 2); assert.equal(m.duration_s.unit, "s");
  assert.ok(Object.values(m).every(x => x.source === "replay"));
});

test("replay with no frames gives no metrics", async () => {
  const path = join(await tmp(), "scene-only.jsonl");
  await writeFile(path, JSON.stringify({ type: "scene" }) + "\n");
  assert.deepEqual(await replayMetrics(path), []);
  // Unparsable lines are reported even when no frame was read.
  await writeFile(path, `${JSON.stringify({ type: "scene" })}\n{"type":"fr\n`);
  const skipped = [];
  assert.deepEqual(await replayMetrics(path, { onSkipped: n => skipped.push(n) }), []);
  assert.deepEqual(skipped, [1]);
});

test("result-json metrics are read and validated", async () => {
  const dir = await tmp();
  const write = async (name, body) => {
    const path = join(dir, name);
    await writeFile(path, typeof body === "string" ? body : JSON.stringify(body));
    return path;
  };
  const fileA = await write("a.json", { schema: "junction-result-v1", metrics: [{ name: "flow", value: 71.5, unit: "veh/min" }] });
  const fileB = await write("b.json", { metrics: [{ name: "flow", value: 71.5 }] });
  const fileC = await write("c.json", { schema: "junction-result-v1", metrics: [{ name: "flow", value: "x" }] });
  assert.deepEqual(await readResultMetrics(fileA), [{ name: "flow", value: 71.5, unit: "veh/min", source: "result-json" }]);
  await assert.rejects(readResultMetrics(fileB)); await assert.rejects(readResultMetrics(fileC));

  const noUnit = await write("d.json", { schema: "junction-result-v1", metrics: [{ name: "n", value: 3 }] });
  assert.deepEqual(await readResultMetrics(noUnit), [{ name: "n", value: 3, unit: null, source: "result-json" }]);
  const ok = { schema: "junction-result-v1" };
  for (const bad of [
    "not json",
    ok,
    { ...ok, metrics: [{ name: "", value: 1 }] },
    { ...ok, metrics: [{ name: "x", value: null }] },
    { ...ok, metrics: [{ name: "x", value: true }] },
    { ...ok, metrics: [{ name: "x", value: 1, unit: 5 }] },
    { ...ok, metrics: [{ name: "x", value: 1 }, { name: "x", value: 2 }] },
    { ...ok, metrics: [null] },
  ]) await assert.rejects(readResultMetrics(await write("bad.json", bad)));
  await assert.rejects(readResultMetrics(join(dir, "missing.json")));
});

test("a replay says what became of the vehicles: finished, never let in, stopped for over 3 minutes, accidents", async () => {
  const path = join(await tmp(), "flow.jsonl");
  const car = (id, speed = 5) => ({ id, type: "car", velocity_mps: [speed, 0, 0], position_m: [0, 0, 0] });
  const row = (tick, agents, events = []) => JSON.stringify({ type: "frame", events, observation: { tick, time_ns: tick * 1e8, agents } });
  await writeFile(path, [
    JSON.stringify({ type: "scene", manifest: { step_ns: 100_000_000 } }),
    row(1, [car("a"), car("stuck", 0), { id: "walker", type: "pedestrian" }], [
      ...["a", "stuck", "late"].map(agent_id => ({ type: "arrival_requested", agent_id })),
      ...["a", "stuck"].map(agent_id => ({ type: "spawn", agent_id }))]),
    row(2, [car("stuck", 0)], [{ type: "despawn", agent_id: "a", reason: "route_completed" },
      { type: "despawn", agent_id: "walker", reason: "route_completed" }, { type: "contact", agent_ids: ["stuck", "a"] }]),
    row(2000, [car("stuck", 0)]),
  ].join("\n") + "\n");
  const m = Object.fromEntries((await replayMetrics(path)).map(x => [x.name, x.value]));
  assert.equal(m["flow.finished"], 1); // the walker who crossed is not a vehicle
  assert.equal(m["flow.not_entered"], 1);
  assert.equal(m["flow.stuck_at_end"], 1);
  assert.equal(m["flow.incidents"], 1);
});
