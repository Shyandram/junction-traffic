// Pinned external comparison code for the meso work (G17, spec §3.5, §8.6).
// LIFT and SUMO_MESO_CASES carry no licence file, so they are fetched into the
// git-ignored .junction-env/ext/ at the commits below and never copied into the repo.
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const REFERENCES = {
  lift: { name: "LIFT", url: "https://github.com/YCNi/LIFT.git", commit: "da089ebebe77fe8f9e0988c90c59f2e0d280fc2c", dir: ".junction-env/ext/LIFT" },
  sumo_meso_cases: { name: "SUMO_MESO_CASES", url: "https://github.com/YCNi/SUMO_MESO_CASES.git", commit: "96a9a2a28ead848ac96955174a9cc80137aabff8", dir: ".junction-env/ext/SUMO_MESO_CASES" },
};

// Plan ruling F1: .junction-env is git-ignored and lives only in the main checkout, so a
// worktree resolves it through the git common dir. JUNCTION_ENV_ROOT overrides.
function defaultEnvRoot() {
  if (process.env.JUNCTION_ENV_ROOT) return resolve(process.env.JUNCTION_ENV_ROOT);
  const common = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: REPO_ROOT, encoding: "utf8" });
  const dir = common.status === 0 ? common.stdout.trim() : "";
  return join(dir ? dirname(dir) : REPO_ROOT, ".junction-env");
}
export const ENV_ROOT = defaultEnvRoot();

// Maps a repo-relative ".junction-env/..." path to ENV_ROOT, or under an explicit root (tests).
export function envPath(relative, { root } = {}) {
  const base = root === undefined ? ENV_ROOT : join(resolve(root), ".junction-env");
  return join(base, relative.replace(/^\.junction-env\//, ""));
}

export function missingMessage(key) {
  return `${REFERENCES[key].name} checkout missing: run research/meso-fetch-references.sh`;
}

function git(dir, ...args) {
  const result = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

export function locateReference(key, { root } = {}) {
  const reference = REFERENCES[key];
  if (!reference) throw new Error(`Unknown reference ${key}`);
  const dir = envPath(reference.dir, { root });
  if (!existsSync(dir)) return { missing: missingMessage(key) };
  // A plain directory inside another repository would report that repository's HEAD.
  const top = git(dir, "rev-parse", "--show-toplevel");
  if (top !== null && realpathSync(top) !== realpathSync(dir)) {
    return { missing: `${reference.name} directory ${dir} is not a git checkout root: remove it and run research/meso-fetch-references.sh` };
  }
  const commit = top === null ? null : git(dir, "rev-parse", "HEAD");
  if (commit === null) return { missing: missingMessage(key) };
  if (commit !== reference.commit) return { missing: `${reference.name} checkout at ${commit}, expected ${reference.commit}: run research/meso-fetch-references.sh` };
  return { dir, commit };
}

export function locateSumo({ root } = {}) {
  const bin = envPath(".junction-env/sumo/bin/sumo", { root });
  return existsSync(bin) ? { bin } : { missing: "SUMO missing: expected .junction-env/sumo/bin/sumo" };
}

// The LIFT harness needs numpy. JUNCTION_PYTHON picks the interpreter (default python3 on PATH); nothing here names a
// path. The probe runs `<python> -I -B -c "import numpy"` and returns one line naming JUNCTION_PYTHON when it fails.
export function locatePython({ python = process.env.JUNCTION_PYTHON ?? "python3" } = {}) {
  const probe = spawnSync(python, ["-I", "-B", "-c", "import numpy"], { encoding: "utf8" });
  if (probe.status === 0) return { python };
  const why = probe.error ? `${python} could not be run (${probe.error.code ?? probe.error.message})` : `${python} cannot import numpy`;
  return { missing: `${why}; the LIFT harness needs numpy: set JUNCTION_PYTHON to an interpreter that has it` };
}
