import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { missingPlaces } from "../research/private-places.mjs";
import { packagerFiles, writeDrivePackage, writeMany } from "./drive-package.mjs";
import { describePlaces } from "./place.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const scratch = t => {
  const directory = mkdtempSync(join(tmpdir(), "junction-prepared-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};
const contents = directory => Object.fromEntries(readdirSync(directory).sort().map(name => [name, readFileSync(join(directory, name), "utf8")]));
const places = describePlaces().places.map(({ id }) => id).filter(id => !missingPlaces([id === "hsinchu" ? "place-hsinchu-station" : id]).length);

test("many at once are the ones made one by one, and say what they hold; one that fails stops no other", t => {
  const [one, many] = [scratch(t), scratch(t)], said = [], rest = { traffic: "quiet", entry_time_s: 30, duration_s: 60 };
  const failed = writeMany({ id: ["place-chicago-pilsen", "nowhere"], seed: [1, 2], ...rest }, many, line => said.push(line));
  assert.equal(failed, 2);
  assert.equal(said.filter(line => line.startsWith("failed ") && line.includes("unknown place nowhere")).length, 2);
  for (const seed of [1, 2]) {
    const spec = { id: "place-chicago-pilsen", ...rest, seed }, directory = join(many, spec.id, `seed-${seed}`);
    const { "prepared.json": prepared, ...files } = contents(directory);
    const hash = writeDrivePackage(spec, join(one, String(seed)));
    assert.deepEqual(files, contents(join(one, String(seed))));
    assert.ok(said.includes(`${hash} ${directory}`));
    const { place, files: hashes } = JSON.parse(prepared);
    assert.deepEqual(place, spec);
    assert.deepEqual(hashes, Object.fromEntries(Object.entries(files).map(([name, text]) => [name, createHash("sha256").update(text).digest("hex")])));
  }
});

test("every file of the project that is loaded or read to make a place is in its prepared.json", t => {
  const directory = scratch(t);
  const used = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", `
    import fs from "node:fs";
    import { registerHooks, syncBuiltinESMExports } from "node:module";
    let used = new Set();
    const note = path => used.add(String(path).replace(/^file:\\/\\//, ""));
    registerHooks({ load(url, context, next) { note(url); return next(url, context); } });
    const real = fs.readFileSync;
    fs.readFileSync = (path, ...rest) => { note(path); return real(path, ...rest); };
    syncBuiltinESMExports();
    const { writeDrivePackage } = await import("./port/drive-package.mjs");
    const program = [...used], out = {};
    for (const id of ${JSON.stringify(places)}) {
      used = new Set();
      writeDrivePackage({ id, traffic: "quiet", visibility: true, pedestrians: "some" }, ${JSON.stringify(directory)} + "/" + id, { program: {} });
      out[id] = [...used];
    }
    console.log(JSON.stringify({ program, out }));`], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 }));
  const own = paths => paths.filter(path => path.startsWith(root)).map(path => path.slice(root.length));
  const program = new Set(packagerFiles());
  assert.ok(own(used.program).length > 100);
  assert.deepEqual(own(used.program).filter(path => !program.has(path)), []);
  for (const id of places) {
    const held = JSON.parse(readFileSync(join(directory, id, "prepared.json"), "utf8")).program;
    assert.deepEqual(own(used.out[id]).filter(path => !program.has(path) && !held[path]), [], id);
  }
});
