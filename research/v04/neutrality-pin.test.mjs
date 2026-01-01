// v0.4 Task 0: the neutrality pin file and the check's failure path. The first two tests need no native core; the failure-path
// test runs a fake CLI (a node script that prints the package files), so it does not need JUNCTION_CORE_CLI either.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PACKAGE_NAMES, buildPackageDirs, packageFilesHash } from "./neutrality-pin.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SCRIPT = join(HERE, "neutrality-pin.mjs");
const HEX = /^[0-9a-f]{64}$/;
const pin = JSON.parse(readFileSync(join(HERE, "neutrality-pin.json"), "utf8"));
const g32 = JSON.parse(readFileSync(join(HERE, "..", "g32", "v1-neutrality.json"), "utf8"));

test("v04 pin file lists every package with a package hash and a stream hash", () => {
  assert.deepEqual(Object.keys(pin.packages).sort(), [...PACKAGE_NAMES].sort());
  assert.ok(PACKAGE_NAMES.length > Object.keys(g32.packages).length, "the g32 seven plus at least one more");
  for (const [name, row] of Object.entries(pin.packages)) {
    assert.ok(Object.keys(row.package_files_sha256).length >= 3, `${name}: package files listed`);
    for (const h of Object.values(row.package_files_sha256)) assert.match(h, HEX, name);
    assert.match(row.stream_sha256, HEX, name);
    assert.ok(row.stream_bytes > 0, name);
  }
  // The seven g32 packages are the same package files the g32 pin holds.
  for (const [name, row] of Object.entries(g32.packages)) {
    assert.deepEqual(pin.packages[name].package_files_sha256, row.package_files_sha256, name);
  }
});

test("v04 the generated packages rebuild to the pinned package-file hashes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "v04-pin-test-"));
  try {
    const built = await buildPackageDirs(dir);
    assert.ok(built.size >= 4);
    for (const [name, path] of built) assert.deepEqual(packageFilesHash(path), pin.packages[name].package_files_sha256, name);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("v04 --check exits 1 and names the package when a stream byte changes", () => {
  const root = mkdtempSync(join(tmpdir(), "v04-pin-fixture-"));
  try {
    const sources = join(root, "sources");
    for (const name of ["alpha", "beta"]) {
      mkdirSync(join(sources, name), { recursive: true });
      for (const f of ["manifest.json", "map.json", "arrivals.json"]) writeFileSync(join(sources, name, f), `{"${name}":"${f}"}\n`);
    }
    const cli = join(root, "fake-cli.mjs");
    // Prints every package file in name order; FAKE_ALTER=<package> flips one byte of that package's stream.
    writeFileSync(cli, `#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
const dir = process.argv[2];
let out = ["manifest.json", "map.json", "arrivals.json"].map(f => readFileSync(join(dir, f), "utf8")).join("");
if (process.env.FAKE_ALTER === basename(dir)) out = out.replace("{", "[");
process.stdout.write(out);
`);
    chmodSync(cli, 0o755);
    const pinFile = join(root, "pin.json");
    const run = (flag, extra = {}) => spawnSync(process.execPath, [SCRIPT, flag, "--source-dir", sources, "--pin-file", pinFile],
      { env: { ...process.env, JUNCTION_CORE_CLI: cli, ...extra }, encoding: "utf8" });
    const pinned = run("--pin");
    assert.equal(pinned.status, 0, pinned.stderr);
    const ok = run("--check");
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /alpha: identical/);
    assert.match(ok.stdout, /beta: identical/);
    const bad = run("--check", { FAKE_ALTER: "beta" });
    assert.equal(bad.status, 1, bad.stdout + bad.stderr);
    assert.match(bad.stdout, /beta: STREAM CHANGED/);
    assert.match(bad.stdout, /alpha: identical/);
    // A changed package file is reported as such, before any stream comparison.
    writeFileSync(join(sources, "alpha", "map.json"), "{}\n");
    const drift = run("--check");
    assert.equal(drift.status, 1);
    assert.match(drift.stdout, /alpha: PACKAGE CHANGED/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
