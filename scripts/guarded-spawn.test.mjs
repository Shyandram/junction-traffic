// A browser or server a script starts ends with the script, however the script ends (also by a signal it cannot handle).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { spawnGuarded, stopGuarded } from "./guarded-spawn.mjs";

const root = new URL("..", import.meta.url).pathname;
const skip = process.platform === "win32" && "process groups";
// Stands for a browser: a process with a helper of its own; says both ids.
const FAKE = 'sleep 60 & echo "$$ $!"; wait';
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const gone = async pids => {
  for (let i = 0; i < 100 && pids.some(alive); i++) await delay(50);
  return pids.filter(alive);
};
const said = async stream => String((await once(stream, "data"))[0]).trim().split(/\s+/).map(Number);

for (const signal of ["SIGKILL", "SIGTERM", "SIGHUP"]) {
  test(`a script stopped by ${signal} leaves no browser behind`, { skip, timeout: 20_000 }, async () => {
    const script = `import { spawnGuarded } from ${JSON.stringify(new URL("./guarded-spawn.mjs", import.meta.url).href)};
      spawnGuarded("sh", ["-c", ${JSON.stringify(FAKE)}], { stdio: ["ignore", "inherit", "inherit"] });`;
    const parent = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
    const pids = await said(parent.stdout);
    assert.deepEqual(pids.filter(alive), pids);
    parent.kill(signal);
    assert.deepEqual(await gone(pids), []);
  });
}

test("stopping it stops its helpers too", { skip, timeout: 20_000 }, async () => {
  const child = spawnGuarded("sh", ["-c", FAKE], { stdio: ["ignore", "pipe", "inherit"] });
  const pids = await said(child.stdout);
  stopGuarded(child);
  assert.deepEqual(await gone(pids), []);
});

test("what it says and how it ended come through", { skip, timeout: 20_000 }, async () => {
  const child = spawnGuarded("sh", ["-c", 'echo "$0 $1"; exit 7', "a b", "c"], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", chunk => { out += chunk; });
  const [code] = await once(child, "close");
  assert.equal(code, 7);
  assert.equal(out, "a b c\n");
});

test("every script that starts a browser starts it that way", () => {
  const files = ["scripts", "studio"].flatMap(folder => readdirSync(join(root, folder), { recursive: true })
    .filter(name => name.endsWith(".mjs") && !name.endsWith("guarded-spawn.test.mjs")).map(name => join(folder, name)));
  const launchers = files.filter(name => readFileSync(join(root, name), "utf8").includes("--remote-debugging-port"));
  assert.ok(launchers.length >= 3, launchers.join());
  assert.deepEqual(launchers.filter(name => !readFileSync(join(root, name), "utf8").includes("spawnGuarded")), []);
});

// The scratch folder a script made for its browser goes with the script, after the browser: exactly that path.
for (const end of ["SIGKILL", "SIGTERM", "return"]) {
  test(`a script ended by ${end} takes its scratch folder with it`, { skip, timeout: 20_000 }, async () => {
    const base = mkdtempSync(join(tmpdir(), "guarded-test-"));
    const given = join(base, "a b"), beside = join(base, "a b-keep");
    for (const folder of [given, beside]) mkdirSync(join(folder, "inner"), { recursive: true });
    const script = `import { removeAtEnd, spawnGuarded } from ${JSON.stringify(new URL("./guarded-spawn.mjs", import.meta.url).href)};
      const scratch = removeAtEnd([${JSON.stringify(given)}]);
      const child = spawnGuarded("sh", ["-c", ${JSON.stringify(FAKE)}], { stdio: ["ignore", "pipe", "inherit"] });
      scratch.alsoStop(child);
      child.stdout.pipe(process.stdout);
      ${end === "return" ? 'child.stdout.once("data", () => setTimeout(() => process.exit(0), 100));' : ""}`;
    const parent = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
    try {
      const pids = await said(parent.stdout);
      if (end !== "return") parent.kill(end);
      assert.deepEqual(await gone(pids), []);
      for (let i = 0; i < 100 && existsSync(given); i++) await delay(50);
      assert.equal(existsSync(given), false, "the given folder is gone");
      assert.equal(existsSync(beside), true, "nothing else is");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
}
