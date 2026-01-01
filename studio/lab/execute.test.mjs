import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { findEntry } from "../catalog.mjs";
import { buildArgs } from "../core-args.mjs";
import { executeCore, killTree, runNode, streamReplay, waitExit } from "./execute.mjs";
import { lastJson } from "./metrics.mjs";

test("executeCore returns report stdout", { timeout: 120_000 }, async () => {
  const r = await executeCore({ entry: findEntry("report-weather"), args: await buildArgs(findEntry("report-weather"), {}),
    replayPath: () => assert.fail("no replay for reports") });
  assert.equal(lastJson(r.stdout).experiment, "crosswalk-weather");
  assert.deepEqual(r.replays, []);
});

test("executeCore streams package manifests into the given replay paths", { timeout: 180_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "exec-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const entry = findEntry("package-boundary");
  const logs = [];
  const r = await executeCore({ entry, args: await buildArgs(entry, {}), exportDir: join(dir, "export"), engine: "js",
    replayPath: part => join(dir, `${part}.jsonl`), onLog: text => logs.push(String(text)) });
  assert.ok(r.replays.length >= 1);
  for (const replay of r.replays) {
    assert.ok((await readFile(replay.path, "utf8")).startsWith("{"));
    assert.ok(replay.part.startsWith(`${entry.id}`));
    // The export command is what reproduces a package replay; the stream argv only replays the export.
    assert.deepEqual(replay.exportArgs, [entry.script, "--export", join(dir, "export")]);
    assert.equal(replay.args[0], "research/corridor-cli.mjs");
  }
  assert.ok(lastJson(r.stdout)); // package-boundary prints numeric JSON
  assert.equal(r.exportDir, join(dir, "export"));
  assert.ok(logs.some(line => line.startsWith("串流 ") && line.endsWith("manifest.json")));
});

test("streamReplay publishes the draft on success", async t => {
  const dir = await mkdtemp(join(tmpdir(), "stream-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, "ok.jsonl");
  const { bytes } = await streamReplay(["-e", "process.stdout.write('{}\\n')"], target);
  assert.equal(bytes, 3);
  assert.equal(await readFile(target, "utf8"), "{}\n");
  assert.equal(existsSync(`${target}.part`), false);
});

test("streamReplay removes the draft on failure", async t => {
  const dir = await mkdtemp(join(tmpdir(), "stream-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, "fail.jsonl");
  await assert.rejects(streamReplay(["-e", "process.stdout.write('x'); console.error('first\\nboom'); process.exit(3)"], target),
    { message: "boom" });
  assert.equal(existsSync(target), false); assert.equal(existsSync(`${target}.part`), false);
  await assert.rejects(streamReplay(["-e", "process.exit(4)"], target), { message: "程序結束代碼 4" });
});

const alive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
};
async function waitFor(check, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await delay(10);
  }
}

test("killTree ends a runNode child's whole process group; its pipes still work", { timeout: 30_000, skip: process.platform === "win32" }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "tree-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pidFile = join(dir, "grandchild.pid");
  const code = `const { spawn } = require("node:child_process");
const g = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)"], { stdio: "ignore" });
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(g.pid));
console.log("ready"); console.error("note");
setInterval(() => {}, 1e9);`;
  let out = "";
  let err = "";
  const child = runNode(["-e", code], { onStdout: chunk => { out += chunk; }, onStderr: chunk => { err += chunk; } });
  const exit = waitExit(child);
  let pid = 0;
  t.after(() => { if (pid && alive(pid)) process.kill(pid, "SIGKILL"); });
  await waitFor(async () => {
    pid = Number(await readFile(pidFile, "utf8").catch(() => "")) || 0;
    return pid > 0 && out.includes("ready") && err.includes("note");
  }, 10_000);
  killTree(child);
  await exit;
  assert.equal(child.signalCode, "SIGKILL");
  await waitFor(() => !alive(pid));
  // A group that is already gone is not an error.
  assert.doesNotThrow(() => killTree(child));
  assert.doesNotThrow(() => killTree({ pid: undefined, kill() { return false; } }));
});

test("runNode puts the wrapper command and its arguments before the executable", { skip: process.platform === "win32" }, async () => {
  const lines = [];
  const child = runNode(["a", "b"], { executable: "/bin/echo", wrapper: ["/bin/echo", "wrapped", "--"], onStdout: chunk => lines.push(String(chunk)) });
  assert.equal((await waitExit(child)).code, 0);
  assert.equal(lines.join("").trim(), "wrapped -- /bin/echo a b");
});

test("streamReplay under a wrapper carries the exit code, so a wrapper abort can be told from a failure", { skip: process.platform === "win32" }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "stream-wrap-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const wrapper = ["/bin/sh", "-c", "echo overheated >&2; exit 4", "wrap"];
  await assert.rejects(streamReplay(["-e", "process.stdout.write('{}\\n')"], join(dir, "x.jsonl"), { wrapper }),
    error => error.exitCode === 4 && /overheated/.test(error.message));
  assert.equal(existsSync(join(dir, "x.jsonl")), false);
});

test("executeCore does not fall back to JS when the wrapper aborted the C++ core", { skip: process.platform === "win32" }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "exec-wrap-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const entry = { id: "stream-corridor-manifest", kind: "stream", script: "research/corridor-cli.mjs" };
  const saved = process.env.JUNCTION_CORE_CLI;
  process.env.JUNCTION_CORE_CLI = "/bin/false";
  t.after(() => { if (saved === undefined) delete process.env.JUNCTION_CORE_CLI; else process.env.JUNCTION_CORE_CLI = saved; });
  const engines = [];
  await assert.rejects(executeCore({ entry, args: ["nonexistent"], replayPath: part => join(dir, `${part}.jsonl`), onEngine: e => engines.push(e),
    wrapper: ["/bin/sh", "-c", "echo overheated >&2; exit 4", "wrap"], wrapperAbortCode: 4 }), error => error.exitCode === 4);
  assert.deepEqual(engines, ["cpp"]);
});

test("a C++ fallback to JS is reported through onFallback, not only logged", { skip: process.platform === "win32" }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "exec-fb-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const entry = { id: "stream-corridor-manifest", kind: "stream", script: "-e" };
  const saved = process.env.JUNCTION_CORE_CLI;
  process.env.JUNCTION_CORE_CLI = "/bin/false";
  t.after(() => { if (saved === undefined) delete process.env.JUNCTION_CORE_CLI; else process.env.JUNCTION_CORE_CLI = saved; });
  const reasons = [];
  await executeCore({ entry, args: ["process.stdout.write('{}\\n')"], replayPath: part => join(dir, `${part}.jsonl`), onFallback: reason => reasons.push(reason) });
  assert.equal(reasons.length, 1);
  assert.match(reasons[0], /程序結束代碼 1|exit/i);
});
