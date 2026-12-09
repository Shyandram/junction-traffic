// v0.9 Task 16b: the frozen parameter set of both engines (research/v09/results/frozen-params-v1.json).
// The freeze rule is the user decision of 2026-12-09 (docs/superpowers/research/2026-12-09-v09-rules-register.md, last section) with the
// controller's follow-up: ranking (a), the AMIT f only, over the 15 candidates of each engine (Junction restart-1-rank-1, SUMO restart-2-rank-1).
// Ankeng is report-only. Nothing is chosen here: the file copies the T16a candidate table rows and the T16a identifiability labels.
//
//   node research/v09/frozen-params.mjs --write    writes research/v09/results/frozen-params-v1.json
//   node research/v09/frozen-params.mjs --check    verifies the stored file equals what the sources produce
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { canonical, loadParamSet, sha256Of, verifyParamSet } from "./param-set-v1.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const RESULTS = join(HERE, "results");
export const FROZEN_PATH = join(RESULTS, "frozen-params-v1.json");
export const CANDIDATES_PATH = join(RESULTS, "frozen-candidates-v1.json");
export const FREEZE_KEYS = Object.freeze({ junction: "restart-1-rank-1", sumo: "restart-2-rank-1" });
/** The candidates file as the freeze read it (T16a, status "no freeze"). Only its `status` field changed afterwards (it points here). */
export const CANDIDATES_SHA256_AT_FREEZE = "1ed6a8dc0cb28fc932d656a563dd26ca60287bc3e0f986db05f342af06cef97f";
const USER_DECISION = "docs/superpowers/research/2026-12-09-v09-rules-register.md, section \"使用者決定（2026-12-09，入場與匯流）\" and the controller follow-up below it";

const read = name => JSON.parse(readFileSync(join(RESULTS, name), "utf8"));
const fileSha256 = path => createHash("sha256").update(readFileSync(path)).digest("hex");

/** Pure. The frozen document from the candidates file, the identifiability report and the parameter set. */
export function buildFrozen({ candidates, identifiability, paramSet, paramSetFileSha256 }) {
  const pick = (engine, columns) => {
    const row = candidates[engine].table.find(r => r.key === FREEZE_KEYS[engine]);
    if (!row) throw new Error(`frozen params: ${engine} has no candidate ${FREEZE_KEYS[engine]}`);
    const ranked = [...candidates[engine].table].sort((a, b) => a.amit_f - b.amit_f);
    if (ranked[0].key !== row.key) throw new Error(`frozen params: ${row.key} is not the smallest AMIT f of the ${engine} candidates (${ranked[0].key})`);
    if (row.rank_amit_only !== 1) throw new Error(`frozen params: ${row.key} is not rank 1 by AMIT f only`);
    const verdict = identifiability[engine].verdict;
    const flags = identifiability[engine].leader_flags[row.key];
    return {
      candidate_key: row.key, restart: row.restart, restart_rank: row.rank,
      amit_f_in_sample: row.amit_f, in_sample_basis: "A03-01..03 (calibration), objective.mjs MRMin over seeds 42-44, clip mean (K-517)",
      columns, x: row.x, values: Object.fromEntries(columns.map((c, i) => [c, row.x[i]])), x_sha256: sha256Of(row.x),
      identifiability: { label: verdict.label, identifiable: verdict.identifiable, failing: verdict.failing, main_at_bound_in_search: verdict.main_at_bound,
        frozen_point_at_bound: flags.filter(f => f.at_bound).map(f => ({ id: f.id, side: f.side })), frozen_point_near_bound: flags.filter(f => f.near_bound).map(f => ({ id: f.id, side: f.side })),
        restart_dispersion: identifiability[engine].dispersion, source: "research/v09/results/identifiability.json (T16a)" },
      ankeng_2025_04_14_in_report: { value: row.ankeng, role: "report-only, not used for the freeze (user decision 2026-12-09; T6b scene audit)" },
    };
  };
  const junction = pick("junction", candidates.junction_columns);
  const sumo = pick("sumo", candidates.sumo_columns);
  return {
    schema: "v09-t16b-frozen-params-v1", status: "frozen", frozen_on: "2026-12-09",
    decision: { reference: USER_DECISION, ranking: "(a) AMIT f only, minimum over the 15 candidates of each engine",
      ankeng: "report-only; no Ankeng scene or merge fix (T6b: fixed-lane layout caps any engine at 79-93% of field; C++ lane-drop merge about 477 veh/h vs SUMO about 1,320 and deadlocks under overload)",
      entry_rules: "N-033 and N-114 unchanged; the AMIT travel-time error is a structural residual (T15b, T15b-2)" },
    not_identified: { label: "fitted but not identified", rule: "K-505 / K-518 / K-530 (T16a-4h)",
      statement: "Both engines are frozen as fitted-but-not-identified: Junction restart dispersion 0.178 >= seed noise 0.145 and the frozen point sits at the bound of two parameters; SUMO passes the dispersion test narrowly (0.115 < 0.155, a noisy single restart) and the frozen point sits at the bound of car.minGap. The values are the best of a rugged, flat search, not estimates with intervals.",
      source: "docs/superpowers/research/2026-12-09-v09-identifiability.md" },
    junction: { ...junction, engine: "Junction C++ core (junction_core_cli), calibration code research/v09/closed-loop-fit.mjs",
      parameter_set: { path: "research/v09/results/param-set-v1.json", file_sha256: paramSetFileSha256, canonical_sha256: paramSet.sha256, model_version: paramSet.modelVersion,
        role: "all fixed entries and blocks (T13 estimates, T8 priors); the nine columns above override the fitted entries (candidateOverride)" },
      site_geometry_note: "signal_stop.offset_m is map geometry per site (A03 from the marking file, A02 { car: 0, motorcycle: 0 } by protocol E2 S3); it is not part of the frozen vector" },
    sumo: { ...sumo, engine: "SUMO 1.28.0 Krauss (black box), calibration code research/v09/sumo-calibrate.mjs",
      applied_to: "AMIT: all fourteen values (variantOf); Ankeng: car tau, accel, decel, minGap, sigma only (primary setting, T14b controller ruling 1)" },
    source: { candidates: { path: "research/v09/results/frozen-candidates-v1.json", sha256_at_freeze: CANDIDATES_SHA256_AT_FREEZE,
      note: "its status field was changed afterwards to point to this file; the candidate tables are unchanged", table_canonical_sha256: sha256Of({ junction: candidates.junction.table, sumo: candidates.sumo.table }) },
      identifiability: { path: "research/v09/results/identifiability.json" } },
  };
}

export function loadFrozen(path = FROZEN_PATH) { return JSON.parse(readFileSync(path, "utf8")); }

function sources() {
  const paramSet = loadParamSet();
  if (!verifyParamSet(paramSet)) throw new Error("param-set-v1.json does not match its sha256");
  return { candidates: read("frozen-candidates-v1.json"), identifiability: read("identifiability.json"), paramSet, paramSetFileSha256: fileSha256(join(RESULTS, "param-set-v1.json")) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const doc = buildFrozen(sources());
  if (process.argv.includes("--write")) { writeFileSync(FROZEN_PATH, `${JSON.stringify(doc, null, 1)}\n`); console.log(JSON.stringify({ written: FROZEN_PATH, junction: doc.junction.x_sha256, sumo: doc.sumo.x_sha256 })); }
  else if (process.argv.includes("--check")) {
    const same = canonical(loadFrozen()) === canonical(doc);
    console.log(JSON.stringify({ equal: same }));
    process.exitCode = same ? 0 : 1;
  } else process.stdout.write(`${JSON.stringify(doc, null, 1)}\n`);
}
