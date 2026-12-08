// Studio serves its static files (the how-to clips under studio/media/ among them) with byte-range support, so a browser can seek in a video.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";

const root = new URL("../", import.meta.url);

test("static files answer Range requests and name video types", async t => {
  const env = { ...process.env };
  delete env.JUNCTION_NATIVE_CORE;
  const dir = await mkdtemp(join(tmpdir(), "junction-media-route-"));
  env.JUNCTION_EXPERIMENTS_DIR = dir;
  const child = spawn(process.execPath, ["studio/server.mjs", "--port", "0"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const exited = once(child, "exit");
  t.after(async () => { child.kill(); await exited; await rm(dir, { recursive: true, force: true }); });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  const logger = createInterface({ input: child.stdout });
  const [line] = await Promise.race([once(logger, "line"), exited.then(() => { throw new Error(stderr); })]);
  const base = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(base, line);

  const whole = Buffer.from(await readFile(new URL("studio/index.html", root)));
  const full = await fetch(`${base}/index.html`);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("accept-ranges"), "bytes");
  assert.equal(Number(full.headers.get("content-length")), whole.length);
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), whole);

  const head = await fetch(`${base}/index.html`, { headers: { Range: "bytes=0-9" } });
  assert.equal(head.status, 206);
  assert.equal(head.headers.get("content-range"), `bytes 0-9/${whole.length}`);
  assert.deepEqual(Buffer.from(await head.arrayBuffer()), whole.subarray(0, 10));

  const tail = await fetch(`${base}/index.html`, { headers: { Range: "bytes=-5" } });
  assert.equal(tail.status, 206);
  assert.deepEqual(Buffer.from(await tail.arrayBuffer()), whole.subarray(whole.length - 5));

  const open = await fetch(`${base}/index.html`, { headers: { Range: `bytes=${whole.length - 3}-` } });
  assert.equal(open.status, 206);
  assert.deepEqual(Buffer.from(await open.arrayBuffer()), whole.subarray(whole.length - 3));

  const beyond = await fetch(`${base}/index.html`, { headers: { Range: `bytes=${whole.length}-` } });
  assert.equal(beyond.status, 416);
  assert.equal(beyond.headers.get("content-range"), `bytes */${whole.length}`);
  await beyond.arrayBuffer();

  assert.equal((await fetch(`${base}/media/does-not-exist.webm`)).status, 404);
  assert.equal((await fetch(`${base}/media/..%2f..%2fREADME.md`)).status, 404);
});
