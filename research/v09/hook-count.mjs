// v0.9 T0: the hook-size guard. v0.9 may edit the C++ core (unlike v0.8), but only through small guarded hooks in world.cpp and scenario.cpp, and only one task
// per wave touches world.cpp (plan "C++ first"). This tool reports the net line change of those files against the merge-base so a task can state it.
//
//   node research/v09/hook-count.mjs [--base v09] [--repo <dir>] [--max-world <n>] [--max-scenario <n>]
//
// Counts committed changes (merge-base..HEAD) plus uncommitted tracked changes. Prints one line per file: added, removed, net. With --max-world / --max-scenario the
// exit code is 1 when the net added lines of that file exceed the bound (0 otherwise; 2 on usage or git error). Without a bound it only reports (exit 0).
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const WATCHED = Object.freeze(["native/core/world/world.cpp", "native/core/world/scenario.cpp"]);

function git(repo, args) {
  const run = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (run.status !== 0) throw new Error(`git ${args.join(" ")} failed (${run.status}): ${run.stderr.trim()}`);
  return run.stdout;
}

/** Returns `{ mergeBase, files: { path: { added, removed, net } } }` for the watched files, committed plus uncommitted tracked changes since the merge-base. */
export function hookCount({ repo = ".", base = "v09" } = {}) {
  const mergeBase = git(repo, ["merge-base", "HEAD", base]).trim();
  const files = Object.fromEntries(WATCHED.map(path => [path, { added: 0, removed: 0, net: 0 }]));
  // One diff of the work tree against the merge-base covers committed and uncommitted tracked changes together.
  for (const line of git(repo, ["diff", "--numstat", "--no-renames", mergeBase, "--", ...WATCHED]).split("\n").filter(Boolean)) {
    const [added, removed, path] = line.split("\t");
    if (files[path]) files[path] = { added: Number(added), removed: Number(removed), net: Number(added) - Number(removed) };
  }
  return { mergeBase, files };
}

function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({ args: argv, options: { base: { type: "string" }, repo: { type: "string" }, "max-world": { type: "string" }, "max-scenario": { type: "string" } } });
  const repo = values.repo ?? join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  let result;
  try { result = hookCount({ repo, base: values.base ?? "v09" }); } catch (error) { console.error(`hook-count: ${error.message}`); return 2; }
  console.log(`hook-count: merge-base ${result.mergeBase.slice(0, 12)} with ${values.base ?? "v09"}`);
  for (const [path, row] of Object.entries(result.files)) console.log(`  ${path}: +${row.added} -${row.removed} net ${row.net}`);
  const bounds = [["max-world", WATCHED[0]], ["max-scenario", WATCHED[1]]];
  let failed = false;
  for (const [flag, path] of bounds) {
    if (values[flag] === undefined) continue;
    const bound = Number(values[flag]);
    if (!Number.isFinite(bound)) { console.error(`hook-count: --${flag} needs a number`); return 2; }
    if (result.files[path].net > bound) { console.error(`hook-count: ${path} net ${result.files[path].net} exceeds ${bound}`); failed = true; }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) process.exitCode = main();
