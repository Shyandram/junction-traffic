// JUNCTION_CORE_CLI=<junction_core_cli> node --test port/measure/av-speed.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./av_speed.py", import.meta.url)), helper = fileURLToPath(new URL("./av-speed.mjs", import.meta.url));
const skip = process.env.JUNCTION_CORE_CLI && process.platform === "linux" ? false : "needs JUNCTION_CORE_CLI, on Linux";
const measure = (args, env = {}) => {
  const { status, stdout, stderr } = spawnSync(process.env.JUNCTION_PYTHON ?? "python3", [script, ...args], { encoding: "utf8",
    env: { ...process.env, JUNCTION_NODE: process.execPath, JUNCTION_PLAN_CACHE: "", PYTHONDONTWRITEBYTECODE: "1", ...env } });
  return { status, stderr, rows: stdout.split("\n").filter(Boolean).map(line => JSON.parse(line)) };
};

test("an opening and its steps are split into parts that add up", { skip }, t => {
  const plans = mkdtempSync(join(tmpdir(), "junction-speed-"));
  t.after(() => rmSync(plans, { recursive: true, force: true }));
  const { rows: [{ machine }, first, second], stderr } = measure(["places", "--repeat", "2", "--steps", "5", "place-chicago-pilsen"], { JUNCTION_PLAN_CACHE: plans });
  assert.ok(machine?.cpus > 0, stderr);
  assert.ok(first.open.plan_ms > 0 && first.open.stored_plan_ms === undefined);
  assert.ok(second.open.stored_plan_ms > 0 && second.open.plan_ms === undefined);
  for (const { open, open_ms, steps, step_ms, parts, vehicles, node_peak_mb, core_peak_mb } of [first, second]) {
    const opening = ["read", "plan", "stored_plan", "scenario", "package", "episode", "core_start", "warmup", "reply"]
      .reduce((sum, part) => sum + (open[`${part}_ms`] ?? 0), 0);
    assert.ok(opening <= open_ms && opening > open.node_ms * 0.9, `${opening} of ${open_ms} ms`);
    assert.equal(steps, 5);
    assert.ok(parts.core_ms > 0 && parts.hash_ms > 0 && parts.core_ms + parts.parse_ms + parts.hash_ms + parts.observe_ms + parts.reply_ms <= parts.node_ms);
    assert.ok(parts.node_ms < step_ms && vehicles >= 1 && node_peak_mb > 0 && core_peak_mb > 0);
  }
});

for (const via of ["node", "python"]) test(`two processes step at the same time, through ${via}`, { skip }, () => {
  const { rows: [, row], stderr } = measure(["scale", "place-chicago-pilsen", "--via", via, "--processes", "2", "--seconds", "1", "--repeat", "1"]);
  assert.ok(row, stderr);
  assert.equal(row.steps.length, 2);
  assert.ok(row.steps_per_s > 0 && row.window_s > 0);
});

test("a core that cannot be started is told as an error, not counted as steps", { skip }, () => {
  const env = { JUNCTION_CORE_CLI: "/nowhere/junction_core_cli" };
  assert.match(measure(["places", "--repeat", "1", "--steps", "5", "place-chicago-pilsen"], env).rows[1].error, /core/);
  const { status, rows } = measure(["scale", "place-chicago-pilsen", "--processes", "2", "--seconds", "1", "--repeat", "1"], env);
  assert.notEqual(status, 0);
  assert.equal(rows.length, 1);
  const place = JSON.stringify({ id: "place-chicago-pilsen", seed: 3, traffic: "normal" });
  const hashed = spawnSync(process.execPath, [helper, "--hash", place], { encoding: "utf8", env: { ...process.env, ...env } });
  assert.match(JSON.parse(hashed.stdout).error, /core/);
});
