// v0.5 Task 9 step 4: the freeze of suite-v2's test split.
//
//   node port/benchmark/freeze-v2.mjs --long-results <dir of long-run records> --out <freeze.json> [--note text]
//
// The long-freeway templates join the test split only if, at the benchmark demand "heavy" (1,200 veh/h/lane), at least 5 of the 6 long runs (10 km and 100 km, seeds 1 to 3) are
// valid (rules register K-71: K-36's 10 percent invalid, rounded for n = 6). The rule was written before the W-12 matrix was read and is applied mechanically here. When it fails the
// long templates stay in the list as dev-only (manifest field `dev_only`), they are not deleted. Test seeds: 20 for every other template, 5 for long-freeway (registered values K-49, K-50).
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { PLANNERS } from "../bench-v1.mjs";
import { freezeManifest } from "./freeze.mjs";
import { LONG_FROZEN_IDS, suiteV2Manifest } from "./suite-v2.mjs";

export const LONG_INCLUSION_MIN_VALID = 5;
export const LONG_INCLUSION_RUNS = 6;
export const TEST_SEEDS = Object.freeze({ others: 20, long: 5 });
export const DEV_ONLY_REASON = "returns after the meso boundary coupling in v0.8 (G17)";

// results: the stored longrun-run.mjs records. Counts the heavy-demand runs of the two frozen long templates at seeds 1 to 3, by their stored `long.valid`.
export function longInclusion(results) {
  const counted = results.filter(out => LONG_FROZEN_IDS.includes(out.args?.scenario) && out.args?.demand === "heavy" && [1, 2, 3].includes(out.args?.seed));
  if (counted.length !== LONG_INCLUSION_RUNS) throw new Error(`the inclusion rule needs ${LONG_INCLUSION_RUNS} heavy runs (10 km and 100 km, seeds 1 to 3), got ${counted.length}`);
  const valid = counted.filter(out => out.long.valid === true).length;
  return { include: valid >= LONG_INCLUSION_MIN_VALID, valid, runs: counted.length, threshold: LONG_INCLUSION_MIN_VALID };
}

export function buildTestFreeze({ results, frozenAt, note = null }) {
  const inclusion = longInclusion(results);
  const manifest = suiteV2Manifest({ split: "test", planners: Object.values(PLANNERS), seeds_per_template: TEST_SEEDS.others,
    ...(inclusion.include ? { seeds_by_suite: { "long-freeway": TEST_SEEDS.long } } : { dev_only: { ids: [...LONG_FROZEN_IDS], reason: DEV_ONLY_REASON } }) });
  const text = `long-freeway inclusion (K-71): ${inclusion.valid} of ${inclusion.runs} heavy runs valid, threshold ${inclusion.threshold}: ${inclusion.include ? `included, ${TEST_SEEDS.long} test seeds` : `not included, dev-only (${DEV_ONLY_REASON}); the registered long test seed count was ${TEST_SEEDS.long}`}`;
  return { freeze: freezeManifest(manifest, { frozen_at: frozenAt, note: note ? `${text}. ${note}` : text }), inclusion };
}

function main(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) options[argv[i].replace(/^--/, "")] = argv[i + 1];
  if (!options["long-results"] || !options.out) { process.stderr.write("usage: node port/benchmark/freeze-v2.mjs --long-results <dir> --out <freeze.json> [--note text]\n"); return 2; }
  const dir = resolve(options["long-results"]);
  const results = readdirSync(dir).filter(name => /^(10|100)km-heavy-s[123]\.json$/.test(name)).map(name => JSON.parse(readFileSync(join(dir, name), "utf8")));
  const { freeze, inclusion } = buildTestFreeze({ results, frozenAt: new Date().toISOString(), note: options.note ?? null });
  writeFileSync(resolve(options.out), `${JSON.stringify(freeze, null, 2)}\n`, { flag: "wx" });
  process.stdout.write(`${JSON.stringify({ inclusion, manifest_content_sha256: freeze.manifest_content_sha256, frozen_at: freeze.frozen_at, templates: freeze.manifest.templates.length,
    dev_only: freeze.manifest.templates.filter(template => template.dev_only).map(template => template.id) })}\n`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
