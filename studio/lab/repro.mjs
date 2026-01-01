// The reproduction record of an experiment (repro.json) and the single-file export (experiment-export.json). Both are built
// from experiment.json and the run records alone; nothing here runs a simulation.
import { canonicalJson, sha256 } from "../builder/compile.mjs";
import { environment } from "./provenance.mjs";

export const REPRO_SCHEMA = "junction-repro-v1";
export const EXPORT_SCHEMA = "junction-experiment-export-v1";
const DIRTY_NOTE = "程式有未提交修改，無法由提交重現";

const unique = list => [...new Set(list)];
const firstValue = (...values) => values.find(value => value !== undefined && value !== null) ?? null;

// Seeds in the order the experiment used them: from the plan, else from the records.
function seedList(experiment, runs) {
  const source = Array.isArray(experiment.plan) ? experiment.plan : runs;
  return unique(source.filter(run => run.rerun !== 1 && Number.isFinite(run.seed)).map(run => run.seed));
}

// Every parameter of the target and how the experiment treated it: swept (the values), fixed (the value the design set), the
// seed (listed in `seeds`) or left at its default (the default value, written out). Values come from the first planned run, which
// holds the effective parameters (defaults filled in), so a default is recorded as the number that was used.
function parameterRoles(experiment, runs, target) {
  const design = experiment.design ?? {};
  const vary = new Map((design.vary ?? []).map(item => [item.key, item.values]));
  const fixed = design.fixed ?? {};
  const effective = (Array.isArray(experiment.plan) ? experiment.plan[0]?.parameters : runs[0]?.parameters) ?? {};
  const definitions = new Map((target?.parameters ?? []).map(param => [param.key, param]));
  const keys = unique([...definitions.keys(), ...Object.keys(effective)]);
  return keys.map(key => {
    const label = definitions.get(key)?.label;
    const head = { key, ...(label ? { label } : {}) };
    if (vary.has(key)) return { ...head, role: "vary", values: vary.get(key) };
    if (key === target?.seedKey) return { ...head, role: "seeds" };
    // The sandbox duration is a field of the design, not a parameter the design can sweep; it is fixed for the experiment.
    if (key in fixed) return { ...head, role: "fixed", value: fixed[key] };
    if (key === "durationS" && experiment.settings?.durationS !== undefined) return { ...head, role: "fixed", value: experiment.settings.durationS };
    return { ...head, role: "default", value: effective[key] ?? definitions.get(key)?.default ?? null };
  });
}

// The scenario file as the design carries it: its id and the SHA-256 of its canonical JSON (the sorted-key form the compiler hashes).
function scenarioSection(experiment) {
  const file = experiment.design?.scenario;
  if (experiment.target?.kind !== "user-scenario" || !file) return null;
  return { id: file.id ?? experiment.target.id, format: file.format ?? null, file_sha256: sha256(canonicalJson(file)) };
}

function engineOf(runs) {
  const engines = unique(runs.map(run => run.provenance?.engine).filter(Boolean));
  return engines.length === 0 ? null : engines.length === 1 ? engines[0] : "mixed";
}

// target: the targets.mjs target of the experiment (for parameter labels and defaults); optional.
export function buildRepro(experiment, runs, { target = null } = {}) {
  const provenance = experiment.provenance ?? {};
  const first = runs.find(run => run.provenance?.node) ?? null;
  const env = experiment.environment ?? (first ? { node: first.provenance.node, platform: first.provenance.platform, cpu: first.provenance.cpu } : environment());
  const settings = experiment.settings ?? {};
  return {
    schema: REPRO_SCHEMA,
    experiment_id: experiment.id,
    target: experiment.target ?? null,
    created: experiment.created ?? null,
    ended: experiment.ended ?? null,
    status: experiment.status ?? null,
    git: { commit: provenance.git_commit ?? null, dirty: provenance.git_dirty ?? null, note: provenance.git_dirty ? DIRTY_NOTE : null },
    code: {
      source_sha256: provenance.source_sha256 ?? null,
      native_core_sha256: provenance.native_core_sha256 ?? null,
      core_cli_sha256: provenance.core_cli_sha256 ?? null,
      core_cli_path: provenance.core_cli_path ?? null,
    },
    // Custom scenarios (UI-5): the hash of the scenario file the experiment started from (the design carries the file itself).
    // Every run lists the hashes of what it compiled in `runs[].scenario_sha256` and `package_sha256`. Other targets: null.
    scenario: scenarioSection(experiment),
    source_changed: Boolean(experiment.sourceChanged),
    seeds: seedList(experiment, runs),
    parameters: parameterRoles(experiment, runs, target),
    settings: { durationS: settings.durationS ?? null, timeoutS: settings.timeoutS ?? null, keepReplays: settings.keepReplays ?? null, reproCheck: settings.reproCheck ?? null },
    engine: engineOf(runs),
    environment: { node: firstValue(env.node), platform: firstValue(env.platform), cpu: firstValue(env.cpu) },
    lab: experiment.lab ?? null,
    runs: runs.map(run => ({
      run_id: run.run_id, design_point: run.design_point ?? null, replicate: run.replicate ?? null, rerun: run.rerun ?? 0, seed: run.seed ?? null,
      status: run.status, engine: run.provenance?.engine ?? null,
      ...(run.provenance?.package_sha256 !== undefined && { scenario_sha256: run.provenance.scenario_sha256 ?? null, package_sha256: run.provenance.package_sha256 ?? null,
        package_files: run.provenance.package_files ?? null }),
      replays: (run.outputs ?? []).filter(output => output.kind === "replay").map(output => ({ part: output.part ?? null, sha256: output.sha256, bytes: output.bytes ?? null })),
    })),
  };
}

// One file with everything: the experiment (without its plan, which the runs repeat), the reproduction record, the summary
// statistics and every run record.
export function buildExport(experiment, runs, summary, { target = null } = {}) {
  const { plan, ...rest } = experiment;
  return { schema: EXPORT_SCHEMA, experiment: rest, repro: buildRepro(experiment, runs, { target }), summary, runs };
}
