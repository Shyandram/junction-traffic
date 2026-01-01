import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { driverProfile } from "../../studio/sandbox/profiles.js";
import { DATA } from "../data/index.js";
import { realise } from "./compose.js";
import { compileParameterSet } from "./parameter-set.js";
import { BEHAVIOUR_FIELDS } from "../schema.js";
import { QUANTITIES, dimensionsOf } from "./quantities.js";
import { V0_PARAMETER_SET } from "./v0.js";

const repo = new URL("../../", import.meta.url);
const read = path => readFileSync(new URL(path, repo), "utf8");
const inventory = read("docs/superpowers/research/2026-11-26-g27-rule-inventory.md");
const v0 = compileParameterSet(V0_PARAMETER_SET);
const TAGS = ["[選擇]", "[cited]", "[假設]"];
const SIX = ["car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle"];

test("v0 compiles and has exactly the 32 point masses", () => {
  assert.equal(v0.entries.length, 32); // D14/D15: 6 x (acceleration, max_decel, comfort_decel, gap) + sandbox 4 x (max_decel, comfort_decel)
  assert.equal(v0.modelVersion, "g27-behaviour-v0");
  assert.equal(V0_PARAMETER_SET.existing.length, 17);
  for (const q of ["acceleration", "max_decel_mps2", "comfort_decel_mps2", "gap"]) for (const c of SIX) assert.equal(v0.lookup("corridor", q, c).sourceLevel, "class", `${q} ${c}`);
  for (const q of ["max_decel_mps2", "comfort_decel_mps2"]) for (const c of ["car", "motorcycle", "heavy_vehicle", "articulated_vehicle"]) assert.equal(v0.lookup("sandbox", q, c).sourceLevel, "class", `${q} ${c}`);
});

test("every entry and record has a valid tag and real inventory IDs", () => {
  const exists = id => {
    const implicit = /^隱含第 (\d+) 條$/.exec(id);
    if (implicit) return new RegExp(`^${implicit[1]}\\. 「隱含規則」`, "m").test(inventory);
    assert.match(id, /^[SC]-\d{2}[a-z]?$/, id);
    return inventory.includes(`| ${id} |`);
  };
  for (const row of [...V0_PARAMETER_SET.entries, ...V0_PARAMETER_SET.existing]) {
    assert.ok(TAGS.includes(row.tag), JSON.stringify(row.tag));
    assert.equal(row.tag, "[選擇]");
    assert.ok(row.inventory.length > 0);
    for (const id of row.inventory) assert.ok(exists(id), `inventory ID ${id}`);
  }
});

test("legacy-pointed values equal the snapshot and literals appear in the code", () => {
  for (const raw of V0_PARAMETER_SET.entries) {
    const compiled = v0.lookup(raw.engine, raw.quantity, raw.key);
    if (raw.legacy) {
      assert.ok(Object.is(compiled.median, DATA.legacy[raw.legacy.engine].types[raw.legacy.type].values[raw.legacy.key]), `${raw.quantity} ${raw.key}`);
      assert.equal(raw.legacy.type, raw.key);
    } else {
      assert.ok(raw.codeRef && read(raw.codeRef.file).includes(raw.codeRef.needle), `${raw.quantity} ${raw.key} needle`);
      // the needle carries the number: the engine's bMax is 7.0, 8.0 or 6.0 in the source text
      assert.ok(raw.codeRef.needle.includes(String(raw.median)), `${raw.quantity} ${raw.key} value in needle`);
    }
  }
  for (const record of V0_PARAMETER_SET.existing) {
    assert.ok(record.codeRefs.length > 0, record.id);
    for (const ref of record.codeRefs) assert.ok(read(ref.file).includes(ref.needle), `${record.id}: ${ref.file}: ${ref.needle}`);
    for (const [name, value] of Object.entries(record.values ?? {})) {
      assert.ok(record.codeRefs.some(ref => ref.needle.includes(String(value))), `${record.id}.${name} = ${value} appears in a needle`);
    }
    if (record.base) for (const key of record.base.keys) assert.ok(Number.isFinite(DATA.legacy[record.base.engine].types[record.base.type].values[key]), record.id);
  }
});

test("every v0 point mass realises to its code value with Object.is", () => {
  for (const p of v0.entries) {
    const all = { z1: 3, z2: -2, z3: 1, z4: -1 }; // test fixtures
    const z = Object.fromEntries(dimensionsOf(p.sourceKey).map(k => [k, all[k]]));
    for (const u of [1e-9, 1 - 1e-9, 0.5]) assert.ok(Object.is(realise(p, { z, u }), p.median), `${p.engine}.${p.quantity} ${p.sourceKey} u=${u}`);
  }
});

test("every point mass is sigma 0 with zero loadings and no gamma, gammaSigma or delta", () => {
  for (const raw of V0_PARAMETER_SET.entries) {
    assert.equal(raw.sigma, 0);
    assert.equal(raw.level, "class");
    for (const field of ["loadings", "gamma", "gammaSigma", "delta"]) assert.ok(raw[field] === undefined || Object.keys(raw[field]).length === 0, field);
  }
});

test("sandbox max_decel_mps2 equals what driverProfile returns (as bMax) for each class", () => {
  for (const c of ["car", "motorcycle", "heavy_vehicle", "articulated_vehicle"]) {
    assert.ok(Object.is(v0.lookup("sandbox", "max_decel_mps2", c).median, driverProfile(c, { fidelity: "minimal", aggressiveShare: 0 }, () => 0.5).bMax), c);
  }
  assert.deepEqual(["car", "motorcycle", "heavy_vehicle", "articulated_vehicle"].map(c => v0.lookup("sandbox", "max_decel_mps2", c).median), [8, 7, 6, 6]);
});

test("sandbox bicycle and bus have no v0 parameter", () => {
  for (const q of ["max_decel_mps2", "comfort_decel_mps2"]) for (const c of ["bicycle", "bus"]) {
    assert.throws(() => v0.lookup("sandbox", q, c), new RegExp(`no parameter for sandbox\\.${q}`), `${q} ${c}`);
  }
});

test("existing-code records cannot be sampled", () => {
  const ids = V0_PARAMETER_SET.existing.map(r => r.id);
  assert.equal(new Set(ids).size, 17);
  for (const id of ids) {
    assert.throws(() => v0.sampleExisting(id), /engine-owned in phase 1a/, id);
    assert.equal(v0.existing(id).id, id);
  }
  assert.equal(v0.existing("existing.corridor.comfort_decel_default").form, "formula");
});

test("the v0 set is deeply frozen", () => {
  const frozen = value => Object.isFrozen(value) && Object.values(value).every(v => v === null || typeof v !== "object" || frozen(v));
  assert.ok(frozen(V0_PARAMETER_SET));
});

// ---- G27 1b Task 4 (D14, D15): decelerations are named comfort_decel_mps2 (preferred, a trait) and max_decel_mps2 (capability). ----

test("D14 names: no v0 quantity or existing base key uses b, bMax or braking", () => {
  const old = new Set(["b", "bMax", "braking"]);
  for (const entry of QUANTITIES) assert.ok(!old.has(entry.quantity), `QUANTITIES ${entry.engine}.${entry.quantity}`);
  for (const raw of V0_PARAMETER_SET.entries) assert.ok(!old.has(raw.quantity), `entry ${raw.engine}.${raw.quantity}`);
  for (const record of V0_PARAMETER_SET.existing) for (const key of record.base?.keys ?? []) assert.ok(!old.has(key), `${record.id} base key ${key}`);
  for (const [engine, keys] of Object.entries(BEHAVIOUR_FIELDS)) for (const key of Object.keys(keys)) assert.ok(!old.has(key), `BEHAVIOUR_FIELDS.${engine}.${key}`);
  for (const [engine, table] of Object.entries({ sandbox: DATA.legacy.sandbox, corridor: DATA.legacy.corridor })) {
    for (const [type, row] of Object.entries(table.types)) for (const key of Object.keys(row.values)) assert.ok(!old.has(key), `legacy ${engine}.${type}.${key}`);
  }
  assert.deepEqual(QUANTITIES.map(entry => `${entry.engine}.${entry.quantity}:${entry.kind}`).sort(), [
    "corridor.acceleration:trait", "corridor.comfort_decel_mps2:trait", "corridor.gap:trait", "corridor.max_decel_mps2:physical",
    "sandbox.comfort_decel_mps2:trait", "sandbox.max_decel_mps2:physical"]);
});

test("corridor comfort point mass equals the legacy capability per class with Object.is", () => {
  for (const c of SIX) {
    const comfort = v0.lookup("corridor", "comfort_decel_mps2", c);
    const capability = DATA.legacy.corridor.types[c].values.max_decel_mps2;
    assert.ok(Object.is(comfort.median, capability), c);
    assert.ok(Object.is(v0.lookup("corridor", "max_decel_mps2", c).median, capability), c);
    assert.equal(comfort.kind, "trait");
    for (const u of [1e-9, 0.5, 1 - 1e-9]) assert.ok(Object.is(realise(comfort, { u }), capability), `${c} u=${u}`);
  }
  // the sandbox trait is the legacy comfortable b, the capability the literal bMax
  for (const c of ["car", "motorcycle", "heavy_vehicle", "articulated_vehicle"]) {
    assert.ok(Object.is(v0.lookup("sandbox", "comfort_decel_mps2", c).median, DATA.legacy.sandbox.types[c].values.comfort_decel_mps2), c);
  }
  assert.equal(v0.entries.length, 32);
});
