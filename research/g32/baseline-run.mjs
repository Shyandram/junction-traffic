// G32 phase A baseline runner, guarded until G27 phase 1b is merged and recorded (Task 17 brief).
// Note: JSON.stringify and canonicalJson serialise min_ttc_s = Infinity as null (distinguish "no closing" by min_ttc.tick === null).
// CLI: node research/g32/baseline-run.mjs --g27-1b-commit <sha> --out <path>
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { longitudinalBackend } from "../corridor-longitudinal.mjs";
import { loadLocked, ROOT } from "./acceptance.mjs";
import { e1Cases, e2Cases, e3Cases, existingDemoBaselines, runE1, runE2, runE3 } from "./baseline-scenarios.mjs";
import { digestOf } from "./neutrality.mjs";

export { existingDemoBaselines };

const SHA_RE = /^[0-9a-f]{7,40}$/i;

/** Verify that g27_1b_commit is non-empty, an ancestor of HEAD, and recorded (by 7-char prefix) in registry. */
export function assertAfter1b({ g27_1b_commit, cwd = ROOT, registry = "docs/realism-goals.md" } = {}) {
  const sha = typeof g27_1b_commit === "string" ? g27_1b_commit.trim() : "";
  if (!sha) throw new Error("baseline refused: --g27-1b-commit is required");
  if (!SHA_RE.test(sha)) {
    throw new Error(`baseline refused: ${sha} is not an ancestor of HEAD (G27 phase 1b is not merged)`);
  }
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", `${sha}^{commit}`, "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    throw new Error(`baseline refused: ${sha} is not an ancestor of HEAD (G27 phase 1b is not merged)`);
  }
  // Read registry from the working tree (not git HEAD) so pre-commit registry updates are visible.
  const regPath = join(cwd, registry);
  const shortSha = sha.slice(0, 7).toLowerCase();
  if (!existsSync(regPath) || !readFileSync(regPath, "utf8").toLowerCase().includes(shortSha)) {
    throw new Error(`baseline refused: ${sha} is not recorded in ${registry}`);
  }
  return { ok: true, g27_1b_commit: sha, registry };
}

function headCommit(cwd) {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return null;
  }
}

const take = (arr, limit) => (limit === undefined ? arr : arr.slice(0, limit));
const runGrid = (cases, runner, limit) => take(cases, limit).map((c) => {
  const { outcome, metrics } = runner(c);
  return { id: c.id, case: c, outcome, metrics };
});
const countNoEvent = (rows) => rows.filter((r) => r.outcome === "no_event").length;

/** Run the G32 phase A current-state baseline after ancestor and lock C guards pass. */
export function runBaseline({
  g27_1b_commit,
  subset,
  ancestorCheck = assertAfter1b,
  lock = () => loadLocked("C"),
  cwd = ROOT,
} = {}) {
  ancestorCheck({ g27_1b_commit, cwd });
  const locked = lock();
  const grid = locked?.baseline_grid;
  if (!grid) throw new Error("baseline refused: lock C did not provide baseline_grid");

  const e1 = runGrid(e1Cases(grid), runE1, subset?.e1);
  const e2 = runGrid(e2Cases(grid), runE2, subset?.e2);
  const e3 = runGrid(e3Cases(grid), runE3, subset?.e3);
  const existing = subset?.existing === false ? null : existingDemoBaselines();
  const no_event_counts = { e1: countNoEvent(e1), e2: countNoEvent(e2), e3: countNoEvent(e3) };

  const payload = { e1, e2, e3, existing, no_event_counts };
  const digest = digestOf(payload);
  const meta = {
    commit: headCommit(cwd),
    g27_1b_commit,
    node: process.version,
    backend: longitudinalBackend,
    grid_sha256: digestOf(grid),
  };
  return { meta, ...payload, digest };
}

/** CLI entry point; exits 1 without writing any file when flags, guards, or lock C fail. */
export function main({ argv = process.argv.slice(2), deps = {}, out = process.stdout, err = process.stderr } = {}) {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        "g27-1b-commit": { type: "string" },
        out: { type: "string" },
      },
      strict: true,
    });
    if (!values["g27-1b-commit"]) throw new Error("baseline refused: --g27-1b-commit is required");
    if (!values.out) throw new Error("baseline refused: --out is required");
    const result = runBaseline({ g27_1b_commit: values["g27-1b-commit"], ...deps });
    mkdirSync(dirname(values.out), { recursive: true });
    writeFileSync(values.out, `${JSON.stringify(result, null, 2)}\n`);
    out.write(`${values.out}\n`);
    return 0;
  } catch (error) {
    err.write(`${error.message}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = main();
}
