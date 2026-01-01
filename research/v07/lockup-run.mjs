// v0.7 T2: one lockup run per invocation (the heavy jobs are started one at a time under flock and thermal-run).
//
//   node research/v07/lockup-run.mjs sweep   --setting default|heavy30|ped2 --seed N [--out <dir>] [--cli <junction_core_cli>] [--duration-s 1800]
//   node research/v07/lockup-run.mjs control --name pcA|pcB [--out <dir>] [--cli ...]
//   node research/v07/lockup-run.mjs age     [--out <dir>] [--cli ...]          K-238: multilane-heavy30-s1-bare, 600 s
//
// Writes `<out>/<name>.json` (metrics, package and stream hashes, the core binary hash). `--out` defaults to `.verification/v07/lockup`.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { packageSha256, baselinePackages } from "./baseline-packages.mjs";
import { LOCKUP_DURATION_S, lockupPackage, positiveControl, runLockup } from "./lockup-scene.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const sha256File = path => createHash("sha256").update(readFileSync(path)).digest("hex");

async function main(argv) {
  const [command, ...rest] = argv;
  const { values } = parseArgs({ args: rest, options: { setting: { type: "string" }, seed: { type: "string" }, name: { type: "string" },
    out: { type: "string" }, cli: { type: "string" }, "duration-s": { type: "string" } } });
  const cli = values.cli ?? process.env.JUNCTION_CORE_CLI;
  if (!cli) throw new Error("JUNCTION_CORE_CLI is not set (or pass --cli)");
  const out = values.out ?? join(ROOT, ".verification", "v07", "lockup");
  mkdirSync(out, { recursive: true });
  const common = { cli_sha256: sha256File(cli) };
  let name;
  let result;
  if (command === "sweep") {
    const seed = Number(values.seed);
    const durationS = Number(values["duration-s"] ?? LOCKUP_DURATION_S);
    name = `${values.setting}-s${seed}`;
    const { dir } = lockupPackage({ seed, setting: values.setting, durationS, dir: join(out, "pkg", name) });
    const run = await runLockup({ cli, dir });
    result = { kind: "sweep", setting: values.setting, seed, duration_s: durationS, package_sha256: packageSha256(dir), ...run };
  } else if (command === "control") {
    name = values.name;
    const dir = join(out, "pkg", name);
    const control = await positiveControl({ cli, name, dir });
    const run = await runLockup({ cli, dir, actionsPath: control.actionsPath });
    result = { kind: "control", name, blockers: control.blockers, package_sha256: packageSha256(dir), ...run };
  } else if (command === "age") {
    name = "age-multilane-heavy30-s1-bare";
    const [pkg] = await baselinePackages({ root: join(out, "pkg"), only: ["multilane-heavy30-s1-bare"], supplementary: true });
    const run = await runLockup({ cli, dir: pkg.dir });
    result = { kind: "age-control", package: pkg.name, package_sha256: packageSha256(pkg.dir), ...run };
  } else {
    throw new Error(`unknown command ${command}`);
  }
  writeFileSync(join(out, `${name}.json`), `${JSON.stringify({ ...common, ...result }, null, 1)}\n`);
  const m = result.metrics;
  console.log(`${name}\tcompleted ${m.vehicles_completed}\tlongest_gap ${m.longest_no_completion_s}\tmax_age ${m.max_pending_age_s}\tstalls ${m.stalls.length}\tmutual ${m.mutual_wait_pairs}\t${result.stream_sha256.slice(0, 12)}`);
}

await main(process.argv.slice(2));
