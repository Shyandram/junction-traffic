// What opening real places gives, to compare two versions of the code: one line per place, traffic level, pedestrian level and seed with the
// hash of the plan as stored (every number by its bits, the order of keys and rows; "shared" also which parts are one object) and of the package.
// The stored bytes themselves are no measure: V8 writes one and the same number in two ways, by how it was come by.
//   [PEDESTRIANS=none,some] node open-hashes.mjs [PLACE ...] > FILE      every place when none is named; compare two files with diff
// All openings of one place are made in one process, so that what the importer keeps between them is in the comparison too.
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deserialize } from "node:v8";

import { PLACES } from "../../studio/js/places.js";
import { buildPlace, TRAFFIC_LEVELS } from "../place.mjs";

const names = process.argv.slice(2), plans = mkdtempSync(join(tmpdir(), "junction-hashes-"));
function hashes(plan) {
  const all = createHash("sha256"), shared = createHash("sha256"), seen = new Map();
  let parts = [];
  const put = text => { if (parts.push(text) > 50_000) { all.update(parts.join("\n")); parts = []; } };
  const walk = value => {
    if (typeof value === "number") return put(Object.is(value, -0) ? "n-0" : `n${value}`); // the text of a number names its bits
    if (typeof value === "string") return put(JSON.stringify(value));
    if (value === null || typeof value !== "object") return put(`${typeof value} ${value}`);
    if (seen.has(value)) shared.update(`${seen.size} is ${seen.get(value)}\n`);
    else seen.set(value, seen.size);
    if (Array.isArray(value)) { put(`[${value.length}`); value.forEach((item, i) => { put(`${i}`); walk(item); }); return put("]"); }
    if (value instanceof Map) { put(`map ${value.size}`); for (const [key, item] of value) { walk(key); walk(item); } return put("/map"); }
    if (value instanceof Set) { put(`set ${value.size}`); for (const item of value) walk(item); return put("/set"); }
    if (ArrayBuffer.isView(value)) return put(`${value.constructor.name} ${Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("base64")}`);
    if (Object.getPrototypeOf(value) !== Object.prototype) throw new Error(`a plan with a ${value.constructor?.name}`);
    put("{");
    for (const key of Object.keys(value)) { put(JSON.stringify(key)); walk(value[key]); }
    put("}");
  };
  walk(plan);
  return { plan: all.update(parts.join("\n")).digest("hex").slice(0, 32), shared: shared.digest("hex").slice(0, 32) };
}
try {
  for (const place of names.length ? names : PLACES.filter(row => row.snapshots.length).map(row => row.id)) {
    for (const pedestrians of (process.env.PEDESTRIANS ?? "none,some").split(",")) for (const traffic of TRAFFIC_LEVELS) for (const seed of traffic === "normal" ? [1, 2] : [1]) {
      const had = new Set(readdirSync(plans));
      let row;
      try {
        row = { package: buildPlace({ id: place, traffic, pedestrians, seed }, { planCache: plans }).scenarioSha256.slice(0, 32) };
      } catch (error) {
        row = { error: error.message };
      }
      const file = readdirSync(plans).find(name => !had.has(name));
      console.log(JSON.stringify({ place, pedestrians, traffic, seed, ...file ? hashes(deserialize(readFileSync(join(plans, file)).subarray(32))) : { plan: "as before" }, ...row }));
    }
  }
} finally {
  rmSync(plans, { recursive: true, force: true });
}
