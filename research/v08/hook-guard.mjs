// v0.8 T0: the hook guard. The meso and CTM tasks of v0.8 must not touch the existing C++ core (plan "Hook 紀律", D1, D22, review M1/M5).
//
//   node research/v08/hook-guard.mjs --check [--base v08] [--repo <dir>]
//
// Compares the work against `git merge-base HEAD <base>` (default base: `v08`), so only the changes of THIS branch count: when `v08` absorbs
// another branch (for example `v08-live`) the merge-base moves and that branch's hooks are not charged to this one. Rebase first, then check.
// Forbidden (any change at all, including adds, deletes and renames): everything under `native/core/world/` (this covers world.cpp, scenario.cpp,
// stream.cpp, live_controls.*), the old `native/core/world.cpp` and every other `native/core/*.cpp` or `*.h` directly in that directory
// (this covers node_binding.cpp), and `native/core/cli/main.cpp`. Allowed: `native/core/CMakeLists.txt`, `native/core/meso/`, `native/core/macro/`,
// `native/core/cli/meso_cli.cpp`, `native/core/cli/macro_cli.cpp`.
// Committed changes (merge-base..HEAD), uncommitted tracked changes and untracked files are all counted. Exit 0 = clean, 1 = violations, 2 = usage error.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ALLOWED_EXACT = new Set(["native/core/CMakeLists.txt", "native/core/cli/meso_cli.cpp", "native/core/cli/macro_cli.cpp"]);
const ALLOWED_PREFIX = ["native/core/meso/", "native/core/macro/"];

/** True when `path` (repo-relative, forward slashes) is a file this guard forbids changing. */
export function isForbidden(path) {
  if (ALLOWED_EXACT.has(path) || ALLOWED_PREFIX.some(prefix => path.startsWith(prefix))) return false;
  if (path.startsWith("native/core/world/")) return true;
  if (path === "native/core/cli/main.cpp") return true;
  return /^native\/core\/[^/]+\.(cpp|h)$/.test(path);
}

function git(repo, args) {
  const run = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (run.status !== 0) throw new Error(`git ${args.join(" ")} failed (${run.status}): ${run.stderr.trim()}`);
  return run.stdout;
}

const lines = text => text.split("\0").filter(Boolean);

/** Returns `{ base, mergeBase, violations: [{ path, source }] }`; throws when git fails (for example an unknown base ref). */
export function checkHooks({ repo = ".", base = "v08" } = {}) {
  const mergeBase = git(repo, ["merge-base", "HEAD", base]).trim();
  const found = new Map();
  const add = (paths, source) => { for (const path of paths) if (isForbidden(path) && !found.has(path)) found.set(path, source); };
  // Both sides of a rename are listed (--no-renames turns a rename into a delete plus an add).
  add(lines(git(repo, ["diff", "--name-only", "-z", "--no-renames", mergeBase, "HEAD", "--", "native/core"])), "committed");
  add(lines(git(repo, ["diff", "--name-only", "-z", "--no-renames", "HEAD", "--", "native/core"])), "uncommitted");
  add(lines(git(repo, ["ls-files", "-z", "--others", "--exclude-standard", "--", "native/core"])), "untracked");
  return { base, mergeBase, violations: [...found].map(([path, source]) => ({ path, source })).sort((a, b) => (a.path < b.path ? -1 : 1)) };
}

function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({ args: argv, options: { check: { type: "boolean" }, base: { type: "string" }, repo: { type: "string" } } });
  if (!values.check) { console.error("usage: node research/v08/hook-guard.mjs --check [--base v08] [--repo <dir>]"); return 2; }
  const repo = values.repo ?? join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  let result;
  try { result = checkHooks({ repo, base: values.base ?? "v08" }); } catch (error) { console.error(`hook-guard: ${error.message}`); return 2; }
  if (result.violations.length === 0) { console.log(`hook-guard: clean (merge-base ${result.mergeBase.slice(0, 12)} with ${result.base})`); return 0; }
  console.error(`hook-guard: ${result.violations.length} forbidden change(s) against merge-base ${result.mergeBase.slice(0, 12)} with ${result.base}:`);
  for (const { path, source } of result.violations) console.error(`  ${path} (${source})`);
  return 1;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) process.exitCode = main();
