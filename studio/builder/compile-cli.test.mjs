import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const cli = new URL("./compile-cli.mjs", import.meta.url).pathname;
const demo = new URL("./fixtures/crossing.scenario.json", import.meta.url).pathname;
const haveCore = Boolean(process.env.JUNCTION_CORE_CLI && existsSync(process.env.JUNCTION_CORE_CLI));
const hashes = dir => Object.fromEntries(readdirSync(dir).sort().map(name => [name, createHash("sha256").update(readFileSync(join(dir, name))).digest("hex")]));
const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { ...process.env, JUNCTION_LAB_WRAPPER: "" } }));

test("compiling the same scenario twice writes byte-identical files", () => {
  const scratch = mkdtempSync(join(tmpdir(), "ui2-cli-"));
  try {
    const a = run(demo, "--out", join(scratch, "a")), b = run(demo, "--out", join(scratch, "b"));
    assert.equal(a.ok, true);
    assert.deepEqual(hashes(join(scratch, "a")), hashes(join(scratch, "b")));
    assert.deepEqual(a.hashes, hashes(join(scratch, "a")), "the printed hashes are the SHA-256 of the files on disk");
    assert.equal(a.package_sha256, b.package_sha256);
    assert.equal(a.scenario_sha256, b.scenario_sha256);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test("a blocked scenario prints its report, exits 1 and writes nothing", () => {
  const scratch = mkdtempSync(join(tmpdir(), "ui2-cli-"));
  try {
    const scenario = JSON.parse(readFileSync(demo, "utf8"));
    scenario.roads[0].to = "nowhere";
    writeFileSync(join(scratch, "bad.json"), JSON.stringify(scenario));
    let status = 0, output = "";
    try { execFileSync(process.execPath, [cli, join(scratch, "bad.json"), "--out", join(scratch, "out")], { encoding: "utf8" }); } catch (error) { status = error.status; output = error.stdout; }
    assert.equal(status, 1);
    assert.ok(JSON.parse(output).report.issues.some(row => row.code === "unknown_node"));
    assert.equal(existsSync(join(scratch, "out")), false);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test("with JUNCTION_CORE_CLI the package runs on the C++ core and yields a protocol-1 replay", { skip: !haveCore && "JUNCTION_CORE_CLI is not set" }, () => {
  const scratch = mkdtempSync(join(tmpdir(), "ui2-cli-"));
  try {
    const scenario = JSON.parse(readFileSync(demo, "utf8"));
    scenario.run.duration_s = 30;
    writeFileSync(join(scratch, "short.json"), JSON.stringify(scenario));
    const result = run(join(scratch, "short.json"), "--out", join(scratch, "pkg"), "--run", join(scratch, "replay.jsonl"));
    assert.equal(result.run.ok, true);
    assert.equal(result.run.engine, "cpp");
    const lines = readFileSync(join(scratch, "replay.jsonl"), "utf8").split("\n").filter(Boolean);
    const scene = JSON.parse(lines[0]);
    assert.equal(scene.type, "scene");
    assert.equal(scene.protocol_version, 1);
    assert.equal(lines.length, 302, "the scene plus the initial frame plus 300 ticks");
    assert.equal(result.run.replay_sha256, createHash("sha256").update(readFileSync(join(scratch, "replay.jsonl"))).digest("hex"));
    // the same package replays to the same bytes
    const again = run(join(scratch, "short.json"), "--out", join(scratch, "pkg2"), "--run", join(scratch, "replay2.jsonl"));
    assert.equal(again.run.replay_sha256, result.run.replay_sha256);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});
