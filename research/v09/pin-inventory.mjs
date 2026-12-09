// v0.9 T0: inventory of hard-coded hash and count pins in the test files, as input to the T2 re-pin approval list (plan Task 0).
//
//   node research/v09/pin-inventory.mjs [--json] [--repo <dir>]
//
// Reads TEST SOURCE FILES ONLY, listed by `git ls-files` (so `research/fixtures/` is never read: the path filter drops it before any file is opened).
// For every test file under research/, port/, native/, parity/, physics/, studio/, scripts/, library/ it reports:
//   - hashes: the number of 64-hex literals and the nearest preceding `test("...")` title of each (or "module constant" before the first test);
//   - counts: lines that assert a length/count against a number literal (a rough proxy of event-count pins);
//   - runs_cpp: the file mentions the native core (JUNCTION_CORE_CLI, JUNCTION_NATIVE_CORE, NativeEpisode, native-backend);
//   - batch3: markers of the C++ draws that T2 re-keys (reaction traits, interaction draws, prohibited crossing, stop compliance);
//   - batch4: markers of the red_overrun event that T2 gives a `light` field.
// The batch markers are a static proxy: a file with no marker can still exercise a batch when a scenario builder switches the feature on, so T2 must
// confirm every runs_cpp file by running it under behaviour_legacy "pre-g27" (must be identical) and with the default (changes classified).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOTS = ["research/", "port/", "native/", "parity/", "physics/", "studio/", "scripts/", "library/"];
const TEST_FILE = /(\.test\.(mjs|js))$/;
const HEX64 = /[0-9a-f]{64}/g;
const RUNS_CPP = /JUNCTION_CORE_CLI|JUNCTION_NATIVE_CORE|NativeEpisode|native-backend|junction_core/;
const BATCH3 = /interaction|reaction|stop_compliance|stopCompliance|willingness|prohibited|distraction|sidestep|intrusion|behaviourSource|behaviour_source/i;
const BATCH4 = /red_overrun|closedGate|yellow_dilemma|redOverrun/;
const COUNT_PIN = /assert\.(?:equal|strictEqual)\([^;\n]*\b(?:length|count|counts)\b[^;\n]*,\s*\d+\s*\)/;

/** Test-file paths (repo-relative) that this inventory may open: tracked, under a source root, never under research/fixtures/. */
export function candidateFiles(repo) {
  const listed = spawnSync("git", ["-C", repo, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (listed.status !== 0) throw new Error(`git ls-files failed: ${listed.stderr}`);
  return listed.stdout.split("\0").filter(path => path && !path.startsWith("research/fixtures/") && ROOTS.some(root => path.startsWith(root)) && TEST_FILE.test(path)).sort();
}

/** Describes one test file's source text. */
export function inventoryText(path, text) {
  const hashes = [];
  let current = "module constant";
  let counts = 0;
  for (const line of text.split("\n")) {
    const title = /^\s*(?:test|it)\(\s*(["'`])(.*?)\1/.exec(line);
    if (title) current = title[2].slice(0, 120);
    const found = line.match(HEX64);
    if (found) for (const hash of found) hashes.push({ test: current, hash: `${hash.slice(0, 12)}…` });
    if (COUNT_PIN.test(line)) counts += 1;
  }
  return { path, hashes, counts, runs_cpp: RUNS_CPP.test(text), batch3: (text.match(new RegExp(BATCH3, "gi")) ?? []).length, batch4: (text.match(new RegExp(BATCH4, "g")) ?? []).length };
}

export function inventory(repo) {
  return candidateFiles(repo).map(path => inventoryText(path, readFileSync(join(repo, path), "utf8"))).filter(row => row.hashes.length > 0 || row.counts > 0);
}

function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({ args: argv, options: { json: { type: "boolean" }, repo: { type: "string" } } });
  const repo = values.repo ?? join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const rows = inventory(repo);
  if (values.json) { console.log(JSON.stringify(rows, null, 1)); return 0; }
  console.log("file\thashes\tcounts\truns_cpp\tbatch3\tbatch4\ttests_with_hashes");
  for (const row of rows) {
    const tests = [...new Set(row.hashes.map(item => item.test))];
    console.log([row.path, row.hashes.length, row.counts, row.runs_cpp, row.batch3, row.batch4, tests.slice(0, 4).join(" | ") + (tests.length > 4 ? ` | (+${tests.length - 4})` : "")].join("\t"));
  }
  return 0;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) process.exitCode = main();
