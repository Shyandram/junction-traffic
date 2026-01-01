import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { crc32, createZip, readZip } from "./package-zip.mjs";

const entries = [{ name: "pkg/manifest.json", data: "{\"a\":1}\n" }, { name: "pkg/說明.txt", data: "中文檔名與內容\n" }, { name: "pkg/empty.bin", data: new Uint8Array(0) }, { name: "pkg/big.bin", data: Buffer.alloc(70_000, 7) }];

test("crc32 matches the standard check value", () => {
  assert.equal(crc32(Buffer.from("123456789")), 0xCBF43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test("round trip: every entry comes back byte for byte, and the bytes are reproducible", () => {
  const zip = createZip(entries);
  assert.deepEqual(createZip(entries), zip);
  const back = readZip(zip);
  assert.deepEqual([...back.keys()], entries.map(row => row.name));
  for (const { name, data } of entries) assert.deepEqual(back.get(name), Buffer.from(data));
});

test("a damaged entry, a bad name and a duplicate are refused", () => {
  const zip = Buffer.from(createZip(entries));
  zip[49] ^= 0xFF; // inside the first entry's data (30 header bytes + 17 name bytes come first)
  assert.throws(() => readZip(zip), /CRC mismatch/);
  assert.throws(() => readZip(Buffer.from("nope")), /not a zip/);
  assert.throws(() => createZip([{ name: "../x", data: "" }]), /bad zip entry name/);
  assert.throws(() => createZip([{ name: "/x", data: "" }]), /bad zip entry name/);
  assert.throws(() => createZip([{ name: "a", data: "" }, { name: "a", data: "" }]), /duplicate/);
});

// Independent readers, when they are installed: python3's zipfile and the unzip tool.
const have = command => spawnSync(command, ["--version"], { stdio: "ignore" }).error === undefined;
test("python's zipfile reads the archive and its checks pass", { skip: !have("python3") && "python3 not found" }, () => {
  const scratch = mkdtempSync(join(tmpdir(), "ui4-zip-"));
  try {
    writeFileSync(join(scratch, "a.zip"), createZip(entries));
    const script = "import sys, zipfile\nz = zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(sorted(z.namelist()))\nprint(z.read('pkg/manifest.json').decode())";
    const result = spawnSync("python3", ["-I", "-c", script, join(scratch, "a.zip")], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /pkg\/manifest\.json/);
    assert.match(result.stdout, /\{"a":1\}/);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test("unzip -t accepts the archive", { skip: spawnSync("unzip", ["-v"], { stdio: "ignore" }).error !== undefined && "unzip not found" }, () => {
  const scratch = mkdtempSync(join(tmpdir(), "ui4-zip-"));
  try {
    writeFileSync(join(scratch, "a.zip"), createZip(entries));
    const result = spawnSync("unzip", ["-tq", join(scratch, "a.zip")], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});
