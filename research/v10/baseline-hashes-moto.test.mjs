// v10 T3: the default-on table (research/v10/baseline-hashes-moto.json: the 15 named packages and 3 long runs with closed_loop.motorcycle_lateral absent, i.e. the default)
// against (1) the T2 table, which it may differ from only in the rows whose package carries motorcycle demand on lanes that allow them, and (2) a fresh run of the core.
//   node --test research/v10/baseline-hashes-moto.test.mjs        (the run needs JUNCTION_CORE_CLI of THIS worktree and Node 24; about 4 minutes; heavy)
// The proof that the switch off gives the v0.9 tables back is the CLI itself: `node research/v09/baseline-hashes.mjs --moto-off --check research/v09/baseline-hashes-t2.json`
// and `... --moto-off --legacy-keys --check research/v09/baseline-hashes.json` (18 of 18 identical each).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const read = name => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const MOTO = read("./baseline-hashes-moto.json");
const T2 = read("../v09/baseline-hashes-t2.json");
const cli = process.env.JUNCTION_CORE_CLI;

/** Why each changed row changed (the package has motorcycle demand and a lane that allows it, so the derivation reaches it); every other row must equal the T2 row. */
// v10 fix (2026-12-10): the same eight rows changed again (a rider at the end of an open zone goes on with its offset, no end gate; the box keep-clear room is asked for in the vehicle's own lateral band): the
// table was regenerated; the reason of each row is the one below plus that fix.
export const CHANGED = Object.freeze({
  signal: "28 motorcycle requests on 3 straight lanes: right-edge zones derived, 28 filter_start/filter_pass/filter_end",
  "junction-s1": "106 motorcycle requests, 8 straight approach lanes with edge zones",
  "junction-s2": "94 motorcycle requests, 8 edge zones",
  "junction-s3": "98 motorcycle requests, 8 edge zones",
  "multilane-heavy30-s1": "106 motorcycle requests, 16 lanes (8 edge zones, 8 seam pairs)",
  "multilane-heavy30-s2": "94 motorcycle requests, 16 lanes (8 edge zones, 8 seam pairs)",
  "multilane-heavy30-s1-bare": "same scenario as multilane-heavy30-s1 without the Studio extras",
  "multilane-heavy30-s2-bare": "same scenario as multilane-heavy30-s2 without the Studio extras",
});

test("v10 moto table: the same 15 packages and 3 long runs as the T2 table", () => {
  assert.deepEqual(MOTO.packages.map(row => row.name), T2.packages.map(row => row.name));
  assert.deepEqual(MOTO.long.map(row => row.name), T2.long.map(row => row.name));
  assert.equal(MOTO.packages.length, 15);
  assert.equal(MOTO.long.length, 3);
});

test("v10 moto table: only the rows of CHANGED differ from the T2 table", () => {
  const differing = [];
  for (const row of MOTO.packages) {
    const want = T2.packages.find(item => item.name === row.name);
    if (["stream_sha256", "raw_sha256", "frame_rows_sha256", "lines"].some(key => row[key] !== want[key])) differing.push(row.name);
  }
  assert.deepEqual(differing.sort(), Object.keys(CHANGED).sort());
  for (const row of MOTO.long) {
    const want = T2.long.find(item => item.name === row.name);
    for (const key of ["frames_sha256", "stream_sha256", "actions_sha256", "scenario_sha256", "end_reason", "episode_ticks"]) assert.equal(row[key], want[key], `${row.name} ${key}`);
  }
});

test("v10 moto table: a fresh run of the core reproduces it (default switch)", { skip: cli ? false : "JUNCTION_CORE_CLI is needed", timeout: 1_800_000 }, () => {
  const tool = fileURLToPath(new URL("../v09/baseline-hashes.mjs", import.meta.url));
  const file = fileURLToPath(new URL("./baseline-hashes-moto.json", import.meta.url));
  const run = spawnSync(process.execPath, [tool, "--check", file], { encoding: "utf8", maxBuffer: 1 << 26, env: process.env });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  const lines = run.stdout.split("\n").filter(line => /: (identical|DIFFERENT)/.test(line));
  assert.equal(lines.length, 18);
  assert.ok(lines.every(line => line.endsWith("identical")), lines.join("\n"));
});
