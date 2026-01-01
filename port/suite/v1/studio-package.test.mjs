// The studio export of four v1 cells (G32 v0.3 Task 12): package shape, the interaction switch, and the ego's scripted command as rows.
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { CASES, buildStudioPackage, writeStudioPackage } from "./studio-package.mjs";

test("every case builds with the interaction switch on and off", () => {
  for (const name of Object.keys(CASES)) {
    const on = buildStudioPackage(name, "on"), off = buildStudioPackage(name, "off");
    assert.equal(on.manifest.closed_loop.interaction.version, "g32-v1", name);
    assert.ok(Object.values(on.manifest.closed_loop.interaction).filter(value => value === true).length >= 2, name);
    assert.equal(on.actions.length, on.manifest.duration_ticks);
    assert.deepEqual(on.actions.map(row => row.target_tick), Array.from({ length: on.actions.length }, (_, index) => index + 1));
    // OFF is the suite build unchanged: absent for the A cells, lateral-only for E2 and S1.
    assert.equal(off.manifest.closed_loop.interaction?.reaction ?? false, false, name);
  }
  assert.equal(buildStudioPackage("l3", "off").manifest.closed_loop.interaction, undefined);
  assert.deepEqual(buildStudioPackage("l3", "on").manifest.closed_loop.interaction.params, { max_decel_override_mps2: { lead: 6 } });
  assert.throws(() => buildStudioPackage("e9"), /Unknown case/u);
  assert.throws(() => buildStudioPackage("e2", "maybe"), /on or off/u);
});

test("E2 sends the ego's lateral target on ticks 5-54 only; L3 sends the lead's braking; P7 writes a pedestrians document", () => {
  const e2 = buildStudioPackage("e2").actions;
  const held = e2.filter(row => row.lateral_targets?.some(item => item.agent_id === "ego" && item.offset_m === 1)).map(row => row.target_tick);
  assert.deepEqual([held[0], held.at(-1), held.length], [5, 54, 50]);
  const l3 = buildStudioPackage("l3").actions.filter(row => row.accelerations);
  assert.deepEqual([l3[0].target_tick, l3.at(-1).target_tick, l3[0].accelerations[0]], [80, 139, { agent_id: "lead", acceleration_mps2: -6 }]);
  const p7 = buildStudioPackage("p7");
  assert.ok(p7.documents.some(([name]) => name === "pedestrians.json"));
  assert.equal(p7.manifest.closed_loop.pedestrians, "pedestrians.json");
});

test("writeStudioPackage writes the package files and refuses to overwrite", async () => {
  const dir = await mkdtemp(join(tmpdir(), "v1-studio-package-"));
  try {
    const target = join(dir, "pkg");
    await writeStudioPackage("s1", target);
    assert.deepEqual((await readdir(target)).sort(), ["actions.jsonl", "arrivals.json", "manifest.json", "map.json"]);
    const manifest = JSON.parse(await readFile(join(target, "manifest.json"), "utf8"));
    assert.equal(manifest.scenario_id, "v1/s1-side-cut-in");
    assert.equal(manifest.map, "map.json");
    await assert.rejects(writeStudioPackage("s1", target), /EEXIST/u);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
