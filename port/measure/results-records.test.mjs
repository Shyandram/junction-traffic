// AV port P2, Task 8: the records committed beside results.md. The M2 copies are compact re-serialisations of the measured
// records (ruling P2-T2f); the verdicts are what judge() gives on the committed M4 and T2 records.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { validateResult } from "../../studio/lab/result.mjs";
import { judge } from "./judge.mjs";

const ROOT = new URL("../../", import.meta.url).pathname;
const RECORDS = join(ROOT, "docs/superpowers/research/2026-11-27-av-port-p2-results/records");
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const readJson = file => JSON.parse(readFileSync(file, "utf8"));
const jsonIn = dir => readdirSync(join(RECORDS, dir)).filter(name => name.endsWith(".json") && name !== "MANIFEST.json").sort()
  .map(name => join(RECORDS, dir, name));

test("every committed P2 record is under 200 KiB and a valid junction-result-v1 record", () => {
  for (const dir of ["m1", "m2", "m3", "m4", "t2"]) {
    for (const file of jsonIn(dir)) {
      assert.ok(statSync(file).size < 200 * 1024, `${file} is ${statSync(file).size} bytes`);
      for (const record of [readJson(file)].flat()) assert.deepEqual(validateResult(record), [], file);
    }
  }
});

test("P2-T2f: each M2 copy matches its manifest hash and deep-equals its measured source", t => {
  const manifest = readJson(join(RECORDS, "m2", "MANIFEST.json"));
  assert.equal(manifest.entries.length, 2);
  for (const entry of manifest.entries) {
    const copy = readFileSync(join(RECORDS, "m2", entry.copy));
    assert.equal(sha256(copy), entry.copy_sha256, entry.copy);
    const source = join(ROOT, entry.source);
    if (!existsSync(source)) {
      t.diagnostic(`${entry.source} is not on this host (.verification/ is not committed); deep-equal not checked`);
      continue;
    }
    const sourceBytes = readFileSync(source);
    assert.equal(sha256(sourceBytes), entry.source_sha256, entry.source);
    assert.deepEqual(JSON.parse(copy.toString("utf8")), JSON.parse(sourceBytes.toString("utf8")), entry.copy);
  }
});

test("the committed verdicts are judge() over the committed M4 and T2 records", () => {
  const { files, verdicts } = readJson(join(RECORDS, "verdicts.json"));
  const inputs = [...jsonIn("m4"), join(RECORDS, "t2", "t2-runs.json")];
  assert.deepEqual(files.map(file => join(ROOT, file)).sort(), inputs.sort());
  assert.deepEqual(judge(inputs.flatMap(file => [readJson(file)].flat())), verdicts);
});
