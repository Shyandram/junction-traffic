import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { compileScenario, writePackage } from "./compile.mjs";
import { buildExport } from "./export.mjs";
import { readZip } from "./package-zip.mjs";
import { runCore } from "./run-core.mjs";

const haveCore = Boolean(process.env.JUNCTION_CORE_CLI && existsSync(process.env.JUNCTION_CORE_CLI));
const demo = change => {
  const scenario = JSON.parse(readFileSync(new URL("./fixtures/crossing.scenario.json", import.meta.url), "utf8"));
  scenario.run.duration_s = 40;
  change?.(scenario);
  return scenario;
};

test("the zip holds the very files the compiler produced, plus the scenario, hashes and a how-to", () => {
  const scenario = demo(s => { s.ego = { road: "rw", direction: "backward", lane_index: 0, s_m: 30, speed_mps: 8, destination: "e" }; });
  const compiled = compileScenario(scenario);
  const exported = buildExport(scenario);
  assert.equal(exported.ok, true);
  assert.equal(exported.filename, "crossing-demo-package.zip");
  const files = readZip(exported.zip);
  for (const [name, text] of Object.entries(compiled.files)) assert.equal(files.get(`crossing-demo/package/${name}`).toString("utf8"), text, name);
  assert.ok(files.has("crossing-demo/package/actions.jsonl"));
  assert.deepEqual(JSON.parse(files.get("crossing-demo/scenario.json")), scenario);
  assert.equal(JSON.parse(files.get("crossing-demo/hashes.json")).package_sha256, compiled.package_sha256);
  assert.match(files.get("crossing-demo/README.txt").toString("utf8"), /junction_core_cli crossing-demo\/package --actions crossing-demo\/package\/actions\.jsonl/);
  assert.deepEqual(buildExport(scenario).zip, exported.zip, "same scenario, same bytes");
});

test("a blocked scenario exports nothing and says why", () => {
  const exported = buildExport(demo(s => { s.roads = []; }));
  assert.equal(exported.ok, false);
  assert.ok(exported.report.issues.some(row => row.level === "block"));
});

test("the unpacked package run on junction_core_cli gives the same replay hash as the original package", { skip: !haveCore && "JUNCTION_CORE_CLI is not set" }, async () => {
  const scratch = mkdtempSync(join(tmpdir(), "ui4-export-"));
  try {
    const scenario = demo(s => { s.ego = { road: "rw", direction: "backward", lane_index: 0, s_m: 30, speed_mps: 8, destination: "e", script: [{ from_s: 5, until_s: 9, target_speed_mps: 3 }] }; });
    const compiled = compileScenario(scenario);
    writePackage(join(scratch, "original"), compiled.files);
    const first = await runCore({ packageDir: join(scratch, "original"), replayPath: join(scratch, "first.jsonl") });
    assert.equal(first.ok, true, first.error);
    // unpack the zip the way a user would
    const files = readZip(buildExport(scenario).zip);
    for (const [name, data] of files) { mkdirSync(dirname(join(scratch, "unzipped", name)), { recursive: true }); writeFileSync(join(scratch, "unzipped", name), data); }
    const second = await runCore({ packageDir: join(scratch, "unzipped", "crossing-demo", "package"), replayPath: join(scratch, "second.jsonl") });
    assert.equal(second.ok, true, second.error);
    assert.equal(second.replay_sha256, first.replay_sha256);
    assert.equal(readFileSync(join(scratch, "second.jsonl"), "utf8"), readFileSync(join(scratch, "first.jsonl"), "utf8"));
    // and unpacked by the system's own unzip, when there is one
    writeFileSync(join(scratch, "export.zip"), buildExport(scenario).zip);
    mkdirSync(join(scratch, "tool"));
    if (spawnSync("unzip", ["-q", join(scratch, "export.zip"), "-d", join(scratch, "tool")]).status === 0) {
      const third = await runCore({ packageDir: join(scratch, "tool", "crossing-demo", "package"), replayPath: join(scratch, "third.jsonl") });
      assert.equal(third.replay_sha256, first.replay_sha256);
    }
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});
