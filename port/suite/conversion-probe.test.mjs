import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { CONVERTERS, probeConversion, probeSourceReplay, SOURCE_ROWS, V0_SELECTION } from "./conversion-probe.mjs";

const AGENT_REFERENCE_KEYS = new Set(["agent_id", "agent_ids", "tow_vehicle_id", "cleared", "response_to"]);

function agentReferences(value, key, out = new Set()) {
  if (Array.isArray(value)) for (const item of value) agentReferences(item, key, out);
  else if (value && typeof value === "object") for (const [name, item] of Object.entries(value)) agentReferences(item, name, out);
  else if (typeof value === "string" && AGENT_REFERENCE_KEYS.has(key)) out.add(value);
  return out;
}

const probed = new Map();
function probe(sourceId) {
  if (!probed.has(sourceId)) probed.set(sourceId, probeConversion(sourceId));
  return probed.get(sourceId);
}

test("at least 10 sources convert", () => {
  const results = SOURCE_ROWS.map(row => probe(row.sourceId));
  for (const result of results) {
    assert.equal(typeof result.ok, "boolean", result.sourceId);
    if (!result.ok) {
      assert.equal(typeof result.reason, "string", result.sourceId);
      continue;
    }
    assert.equal(result.reason, null, result.sourceId);
    const { closed_loop } = result.scenario.manifest;
    assert.equal(closed_loop.external_flow, true, result.sourceId);
    assert.equal(closed_loop.boundary_exchange, "synchronous-v1", result.sourceId);
    assert.deepEqual(result.scenario.arrivals, [], `${result.sourceId} keeps no scheduled vehicle demand`);
    assert.ok(Number.isSafeInteger(result.spawn_tick) && result.spawn_tick >= 1 && result.spawn_tick <= 600, result.sourceId);
  }
  const converted = results.filter(result => result.ok).map(result => result.sourceId);
  assert.ok(converted.length >= 10, `only ${converted.length} sources convert: ${converted.join(", ")}`);
});

test("the v0 selection follows spec §6.1", () => {
  const families = {};
  for (const { family } of V0_SELECTION) families[family] = (families[family] ?? 0) + 1;
  assert.deepEqual(families, { F1: 2, F2: 1, F3: 2, F4: 1, F5: 1, F7: 1, F8: 1, F11: 1 });
  assert.equal(new Set(V0_SELECTION.map(row => row.id)).size, V0_SELECTION.length);
  const rows = new Map(SOURCE_ROWS.map(row => [row.sourceId, row]));
  for (const { id, family, sourceId } of V0_SELECTION) {
    assert.match(id, /^[a-z0-9-]+\/[a-z0-9-]+$/);
    assert.equal(rows.get(sourceId)?.family, family, `${id} comes from a ${family} source`);
    assert.equal(probe(sourceId).ok, true, `${id} converts`);
  }
});

test("a source without a converter reports why instead of throwing", () => {
  const unknown = probeConversion("no-such-source");
  assert.equal(unknown.ok, false);
  assert.match(unknown.reason, /Unknown conversion source/);
  for (const row of SOURCE_ROWS.filter(row => !CONVERTERS[row.sourceId])) {
    const result = probeConversion(row.sourceId);
    assert.equal(result.ok, false, row.sourceId);
    assert.equal(result.reason, row.blocked, row.sourceId);
  }
});

test("converters strip the source demand and keep it as provenance", () => {
  for (const [sourceId, convert] of Object.entries(CONVERTERS)) {
    const { scenario, script, ego, sourceDemand } = convert();
    assert.deepEqual(scenario.arrivals, [], sourceId);
    assert.equal(ego.id, "ego", sourceId);
    assert.equal(ego.type, "car", sourceId);
    assert.match(sourceDemand.origin, /^research\/[\w./-]+:\d+$/, sourceId);
    assert.equal(typeof sourceDemand.citation, "string", sourceId);
    const entranceTotal = Object.values(sourceDemand.entrances).reduce((sum, row) => sum + row.count, 0);
    assert.equal(entranceTotal, sourceDemand.rows.length, sourceId);
    for (const row of Object.values(sourceDemand.entrances)) {
      assert.equal(Object.values(row.types).reduce((sum, count) => sum + count, 0), row.count, sourceId);
    }
    const kept = new Set(sourceDemand.kept_actor_ids);
    const scripted = script.flatMap(action => action.arrivals ?? []).map(row => row.id);
    assert.deepEqual([...scripted].sort(), [...kept].sort(), `${sourceId} scripts exactly its kept actors`);
    assert.ok(!sourceDemand.rows.some(row => kept.has(row.id)), sourceId);
    const nonArrival = script.map(({ arrivals, target_tick, ...rest }) => rest);
    for (const id of agentReferences(nonArrival)) assert.ok(kept.has(id), `${sourceId} script refers to stripped agent ${id}`);
    for (const action of script) assert.ok(Number.isSafeInteger(action.target_tick) && action.target_tick >= 1, sourceId);
  }
});

test("replaying the original demand through the boundary records the core's rejection", () => {
  const roadside = probeSourceReplay("corridor-roadside-demo");
  assert.equal(roadside.ok, false);
  assert.match(roadside.reason, /supported fields/);
  const mixed = probeSourceReplay("corridor-mixed-junction");
  assert.deepEqual(mixed, { sourceId: "corridor-mixed-junction", ok: true, reason: null, tick: null });
});

test("CONVERSION.md has one row per source and names the chosen v0 ids", () => {
  const text = readFileSync(new URL("./CONVERSION.md", import.meta.url), "utf8");
  const chosen = new Map(V0_SELECTION.map(row => [row.sourceId, row.id]));
  for (const row of SOURCE_ROWS) {
    const line = text.split("\n").find(entry => entry.startsWith(`| ${row.family} | \`${row.file}\``));
    assert.ok(line, `missing row for ${row.sourceId}`);
    const cells = line.split("|").map(cell => cell.trim());
    assert.equal(cells[3], probe(row.sourceId).ok ? "yes" : "no", row.sourceId);
    assert.equal(cells.at(-2), chosen.has(row.sourceId) ? `\`${chosen.get(row.sourceId)}\`` : "—", row.sourceId);
  }
});
