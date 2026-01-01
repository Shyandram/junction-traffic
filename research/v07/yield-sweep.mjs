// v0.7 T4: the V7-02 sweeps (register K-277, K-278, K-283). One invocation runs a list of (mode, setting, seed) one after the other
// and writes `<out>/<mode>-<setting>-s<seed>.json`; `report` collects them into docs/superpowers/research/2026-12-10-v07-g16-yield-sweep.json.
//
//   node research/v07/yield-sweep.mjs run --mode off|yield|crowd|crowd+yield --setting default|heavy30|ped2 --seeds 1,2,...,12 [--out dir] [--duration-s 1800]
//   node research/v07/yield-sweep.mjs report [--in dir] [--out json] [--write]
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { summariseRun } from "./lockup-report.mjs";
import { LOCKUP_SEEDS, LOCKUP_SETTINGS } from "./lockup-scene.mjs";
import { runMode } from "./yield-scene.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const SWEEP_PATH = join(ROOT, "docs", "superpowers", "research", "2026-12-10-v07-g16-yield-sweep.json");

async function main(argv) {
  const [command, ...rest] = argv;
  const { values } = parseArgs({ args: rest, options: { mode: { type: "string" }, setting: { type: "string" }, seeds: { type: "string" }, out: { type: "string" },
    in: { type: "string" }, write: { type: "boolean" }, "duration-s": { type: "string" } } });
  if (command === "run") {
    const cli = process.env.JUNCTION_CORE_CLI;
    if (!cli) throw new Error("JUNCTION_CORE_CLI is not set");
    const out = values.out ?? join(ROOT, ".verification", "v07", "yield");
    mkdirSync(out, { recursive: true });
    const durationS = Number(values["duration-s"] ?? 1800);
    for (const seed of values.seeds.split(",").map(Number)) {
      const dir = mkdtempSync(join(tmpdir(), "v07-yield-run-"));
      const started = Date.now();
      const run = await runMode({ cli, seed, setting: values.setting, mode: values.mode, dir, durationS });
      rmSync(dir, { recursive: true, force: true });
      const row = { mode: values.mode, duration_s: durationS, wall_s: (Date.now() - started) / 1000, counts: run.counts,
        ...summariseRun({ setting: values.setting, seed, metrics: run.metrics, stream_sha256: run.stream_sha256, package_sha256: null }) };
      writeFileSync(join(out, `${values.mode}-${values.setting}-s${seed}.json`), `${JSON.stringify(row)}\n`);
      console.log(`${values.mode}\t${values.setting}-s${seed}\tcompleted ${row.vehicles_completed}\tmax_age ${row.max_pending_age_s}\tped_contacts ${row.pedestrian_contacts}\tvv ${run.counts.contact_vehicle_vehicle}\tstalls ${row.stalls.length}\tmutual ${row.mutual_wait_pairs}\t${row.wall_s.toFixed(1)}s`);
    }
  } else if (command === "report") {
    const dir = values.in ?? join(ROOT, ".verification", "v07", "yield");
    const runs = readdirSync(dir).filter(name => /\.json$/.test(name)).sort().map(name => JSON.parse(readFileSync(join(dir, name), "utf8")));
    const record = { schema: "v07-yield-sweep-1", plan_task: "T4", rule: "register K-270..K-286", core: "closed_loop.pedestrian_yield gap-v1 (K-270) and pedestrian_crowd social-force-v1 (K-278) over the T2 junction package (K-230)",
      modes: [...new Set(runs.map(run => run.mode))], settings: Object.keys(LOCKUP_SETTINGS), seeds: LOCKUP_SEEDS, runs };
    console.log(`${runs.length} runs`);
    if (values.write) writeFileSync(values.out ?? SWEEP_PATH, `${JSON.stringify(record)}\n`);
  } else throw new Error(`unknown command ${command}`);
}
await main(process.argv.slice(2));
