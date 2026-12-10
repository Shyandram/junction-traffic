// v10 T1: which named baseline packages the motorcycle-lateral derivation reaches (design section 6 item 2: "motorcycle demand, derived zones, filtering events, contacts").
//
//   node research/v10/moto-exposure.mjs [--only a,b] [--run] [--off]
//
// Exports the named synthetic baseline packages (research/v07/baseline-packages.mjs), loads each with the core's loader through
// junction_moto_lateral_test --counts (JUNCTION_MOTO_LATERAL_TEST) and prints one JSON row per package: the coverage counts of the derivation under the default
// switch. With --run the core (JUNCTION_CORE_CLI) also runs each package and the row gains the event counts of the filtering and contact events.
// --off sets closed_loop.motorcycle_lateral "off" in every exported manifest first (the before column: the derivation then reaches nothing).
// Synthetic packages only; nothing is written outside a temp directory.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { BASELINE_NAMES, SUPPLEMENTARY_NAMES, baselinePackages, runBaseline } from "../v07/baseline-packages.mjs";

const { values } = parseArgs({ options: { only: { type: "string" }, run: { type: "boolean" }, off: { type: "boolean" } } });
const exe = process.env.JUNCTION_MOTO_LATERAL_TEST;
if (!exe) { console.error("JUNCTION_MOTO_LATERAL_TEST is not set"); process.exit(2); }
const only = values.only ? values.only.split(",").map(item => item.trim()).filter(Boolean) : [...BASELINE_NAMES, ...SUPPLEMENTARY_NAMES];
const root = mkdtempSync(join(tmpdir(), "v10-exposure-"));
try {
  for (const entry of await baselinePackages({ root, only })) {
    if (values.off) {
      const file = join(entry.dir, "manifest.json");
      const manifest = JSON.parse(readFileSync(file, "utf8"));
      manifest.closed_loop = { ...manifest.closed_loop, motorcycle_lateral: "off" };
      writeFileSync(file, `${JSON.stringify(manifest)}\n`);
    }
    const report = JSON.parse(spawnSync(exe, ["--counts", entry.dir], { encoding: "utf8" }).stdout.trim().split("\n").pop());
    let events;
    if (values.run) {
      const row = runBaseline(process.env.JUNCTION_CORE_CLI, entry);
      const counts = row.event_counts ?? {};
      events = Object.fromEntries(Object.entries(counts).filter(([type]) => /filter|seam|touch|collision|crash|overrun|contact/.test(type)));
    }
    console.log(JSON.stringify({ name: entry.name, ...report, ...(events && { events }) }));
  }
} finally { rmSync(root, { recursive: true, force: true }); }
