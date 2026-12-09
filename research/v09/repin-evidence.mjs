// v0.9 T2: evidence for the re-pin table (docs/superpowers/research/2026-12-09-v09-repin.md). For each named package it runs the core twice, with the default keys and
// with closed_loop.stream_keys "pre-g27", and reports what differs and why:
//   batch4-field  the default stream equals the pre-g27 stream once every `"light":"..."` is removed, and the number of light fields equals the red_overrun events
//   batch3-draw   the default stream differs by more than light; the lane_marking_decision events (the prohibited-crossing draw) that changed are listed
//   same          byte-identical
//
//   node research/v09/repin-evidence.mjs [--only a,b] [--root <dir>]      (needs JUNCTION_CORE_CLI; short: a few seconds per package)
// Besides the 15 baseline packages it covers the three packages of the v0.4 neutrality pin that the batch-3 draws change (pkg3 and pkg5, stored under
// research/g32/v1-neutrality, and the marking-compliance "mixed" scene): names pkg3, pkg5, marking-compliance-mixed.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { BASELINE_NAMES, SUPPLEMENTARY_NAMES, baselinePackages, streamSha256 } from "../v07/baseline-packages.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
if (!cli) { console.error("JUNCTION_CORE_CLI is not set"); process.exit(2); }
const { values } = parseArgs({ options: { only: { type: "string" }, root: { type: "string" } } });
const PIN_NAMES = ["pkg3", "pkg5", "marking-compliance-mixed"];
const names = [...BASELINE_NAMES, ...SUPPLEMENTARY_NAMES, ...PIN_NAMES].filter(name => !values.only || values.only.split(",").includes(name));
const run = dir => {
  const out = spawnSync(cli, [dir, ...(spawnSync("test", ["-f", join(dir, "actions.jsonl")]).status === 0 ? ["--actions", join(dir, "actions.jsonl")] : [])], { encoding: "utf8", maxBuffer: 1 << 30 });
  if (out.status !== 0) throw new Error(`core exit ${out.status}: ${out.stderr.slice(0, 200)}`);
  return out.stdout;
};
const events = stdout => stdout.split("\n").filter(Boolean).flatMap(line => { const row = JSON.parse(line); return row.type === "frame" ? row.events.map(event => ({ ...event, tick: row.observation.tick })) : []; });
const decisions = stdout => new Map(events(stdout).filter(event => event.type === "lane_marking_decision").map(event => [`${event.zone_id}/${event.agent_id}`, event.decision]));

const root = values.root ?? mkdtempSync(join(tmpdir(), "v09-repin-"));
const rows = [];
const HERE = dirname(fileURLToPath(import.meta.url));
const pinPackages = async () => {
  const out = [];
  for (const name of names.filter(item => PIN_NAMES.includes(item))) {
    const dir = join(root, name);
    if (name === "marking-compliance-mixed") {
      const { buildScenario } = await import("../v04/neutrality-pin.mjs");
      const { writeCorridorPackage } = await import("../corridor-package.mjs");
      await writeCorridorPackage(await buildScenario(name), dir);
    } else cpSync(join(HERE, "..", "g32", "v1-neutrality", name), dir, { recursive: true });
    out.push({ name, dir });
  }
  return out;
};
for (const entry of [...await baselinePackages({ root, only: names.filter(name => !PIN_NAMES.includes(name)) }), ...await pinPackages()]) {
  const now = run(entry.dir);
  const manifestFile = join(entry.dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
  writeFileSync(manifestFile, `${JSON.stringify({ ...manifest, closed_loop: { ...manifest.closed_loop, stream_keys: "pre-g27" } })}\n`);
  const old = run(entry.dir);
  const lights = now.match(/,"light":"[a-z_]+"/g) ?? [];
  const redOverruns = events(now).filter(event => event.type === "red_overrun").length;
  const stripped = now.replace(/,"light":"[a-z_]+"/g, "");
  const row = { name: entry.name, stream_old: streamSha256(old), stream_new: streamSha256(now), red_overrun_events: redOverruns, light_fields: lights.length,
    light_values: Object.fromEntries([...new Set(lights)].map(text => [text.slice(10, -1), lights.filter(item => item === text).length])) };
  if (row.stream_old === row.stream_new) row.class = "same";
  else if (streamSha256(stripped) === row.stream_old && lights.length === redOverruns && lights.length > 0) row.class = "batch4-field";
  else {
    row.class = "batch3-draw?";
    const before = decisions(old), after = decisions(now);
    row.decisions = { old: before.size, new: after.size, changed: [...after].filter(([key, value]) => before.get(key) !== value).length, only_in_one: [...after.keys()].filter(key => !before.has(key)).length + [...before.keys()].filter(key => !after.has(key)).length };
    const typeCounts = list => list.reduce((acc, event) => ({ ...acc, [event.type]: (acc[event.type] ?? 0) + 1 }), {});
    row.event_counts = { old: typeCounts(events(old)), new: typeCounts(events(now)) };
  }
  rows.push(row);
}
console.log(JSON.stringify(rows, null, 1));
