// A real Studio server (--port 0) serves the parameter library to the browser, and only that folder.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";

const root = new URL("../", import.meta.url);

test("/library/ is served as JavaScript and cannot escape its folder", async t => {
  const env = { ...process.env };
  delete env.JUNCTION_NATIVE_CORE;
  const dir = await mkdtemp(join(tmpdir(), "junction-library-route-"));
  env.JUNCTION_EXPERIMENTS_DIR = dir;
  const child = spawn(process.execPath, ["studio/server.mjs", "--port", "0"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const exited = once(child, "exit");
  t.after(async () => {
    child.kill();
    await exited;
    await rm(dir, { recursive: true, force: true });
  });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  const logger = createInterface({ input: child.stdout });
  const [line] = await Promise.race([once(logger, "line"), exited.then(() => { throw new Error(stderr); })]);
  const base = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(base, line);

  for (const file of ["index.js", "schema.js", "compile.js", "data/index.js", "data/models.js", "data/classes.js", "data/sources/models.js"]) {
    const response = await fetch(`${base}/library/${file}`);
    assert.equal(response.status, 200, file);
    assert.match(response.headers.get("content-type"), /^text\/javascript/, file);
    assert.match(await response.text(), /export /, file);
  }
  assert.equal((await fetch(`${base}/library/missing.js`)).status, 404);
  // Encoded separators survive URL normalisation and must still be refused.
  for (const path of ["/library/..%2fstudio%2fserver.mjs", "/library/..%2f..%2fREADME.md", "/library/%2e%2e%2fstudio%2fserver.mjs"]) {
    const response = await fetch(`${base}${path}`);
    assert.ok(response.status === 404 || response.status === 403, `${path} -> ${response.status}`);
    assert.doesNotMatch(await response.text(), /createServer/);
  }
});
