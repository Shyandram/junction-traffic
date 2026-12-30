import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { countryOfReplay } from "./replay-country.mjs";

test("an experiment's country is read from the map its replay begins with", async () => {
  const dir = await mkdtemp(join(tmpdir(), "country-"));
  try {
    const write = async (name, map) => { const path = join(dir, name); await writeFile(path, `${JSON.stringify({ type: "scene", map })}\n{"type":"frame"}\n`); return path; };
    const origin = (lat, lon, side) => ({ coordinate_frame: { origin: { lat, lon } }, import_metadata: { driving_side: side } });
    assert.equal(await countryOfReplay(await write("gb.jsonl", origin(51.52, -0.13, "left"))), "GB");
    assert.equal(await countryOfReplay(await write("us.jsonl", origin(41.88, -87.79, "right"))), "US");
    assert.equal(await countryOfReplay(await write("tw.jsonl", origin(25.05, 121.53, "right"))), "TW");
    assert.equal(await countryOfReplay(await write("none.jsonl", { lanes: [] })), null);
    assert.equal(await countryOfReplay(join(dir, "absent.jsonl")), null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
