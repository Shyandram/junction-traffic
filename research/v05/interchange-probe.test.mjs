// v0.5 T2b: probeInterchange. The loader tests need a core build and are skipped without JUNCTION_CORE_CLI (pattern of research/corridor-native-interaction.test.mjs:9).
import assert from "node:assert/strict";
import test from "node:test";

import { PROBE_TYPES, mechanismsOf, probeInterchange } from "./interchange-probe.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const options = { skip: cli ? false : "JUNCTION_CORE_CLI is not set" };

test("v05 the probe set is the eight ungated types", () => {
  assert.deepEqual([...PROBE_TYPES], ["ddi", "spui", "double_c", "basketweave", "cloverleaf_cd", "stack", "turbine", "directional_y"]);
});

test("v05 mechanismsOf names one row per failing gate and none for a clean run", () => {
  const clean = { A1: { pass: true }, A2: { pass: true }, A3: { pass: true }, A4: { pass: true }, A5: { pass: true }, A6: { pass: true } };
  assert.deepEqual(mechanismsOf(clean), []);
  const bad = { ...clean, A4: { pass: false, stalls: [{ wait_reason: "required_lane_change", lane_id: "L1" }, { wait_reason: "none", lane_id: "L1" }] } };
  const rows = mechanismsOf(bad);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].gate, "A4");
  assert.deepEqual(rows[0].by.wait_reason, { required_lane_change: 1, none: 1 });
  assert.deepEqual(rows[0].by.lane_id, { L1: 2 });
});

test("v05 probeInterchange reports an unknown type as a build error, not a throw", { ...options }, async () => {
  const row = await probeInterchange("not_a_type", { cli });
  assert.equal(row.accepted, false);
  assert.equal(row.error.stage, "build");
  assert.match(row.error.message, /not_a_type/);
});

test("v05 probeInterchange names the rejecting message for an unsupported closed_loop key", options, async () => {
  const row = await probeInterchange("diamond", { cli, switches: { version: "g12-v1", v05_unsupported_key: true } });
  assert.equal(row.accepted, false);
  assert.equal(row.error.stage, "loader");
  assert.equal(row.error.message, "closed_loop.freeway: unsupported v05_unsupported_key");
  assert.equal(row.error.exit_code, 1);
  assert.match(row.error.source, /^native\/core\/world\/freeway\.cpp:\d+$/);
});
