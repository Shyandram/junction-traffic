// G15 experiment harness (plan Task 11): preregistered manifests, the run plan, child-process runs with their records,
// paired contrasts, R9 retention verdicts, the branch rule (chooseSetting, pre-flight F11), and the experiment, parity,
// report and run-job CLI subcommands. Every experiment is read from research/fixtures/g15/experiments/<id>.json and must
// equal protocol.experiments[id] of the locked protocol; every run goes through the lock, the ledger role gate and the
// ledger hashes first. Nothing here chooses a setting from a result except chooseSetting, whose rule is preregistered.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

import { canonicalJson, nativeCoreHash } from "../studio/lab/provenance.mjs";
import { START_RULE_CONSTANTS } from "../research/amit-signal-motion.mjs";
import { METRICS, blocks, confirmedOnsets, windowSuperBlocks } from "./amit-metrics.mjs";
import { junctionRun, lockedRunBytes, startOptions, sumoRun, validateAmitRun } from "./amit-run.mjs";
import { STARTS_PIN_PATH } from "./amit-source.mjs";
import { MIN_BLOCKS_PER_STRATUM } from "./delta.mjs";
import { ROOT, assertUsable, assertVerified, loadLedger } from "./ledger.mjs";
import { loadLockedProtocol, protocolSha256, requireDelta, sha256File } from "./protocol.mjs";
import { g15Record, validateG15Record } from "./records.mjs";
import { pairedContrast } from "./stats.mjs";

export const EXPERIMENT_SCHEMA = "g15-experiment-v1";
export const JOB_SCHEMA = "g15-job-v1";
export const PARITY_SCHEMA = "g15-parity-v1";
export const EXPERIMENTS_DIR = join(ROOT, "research/fixtures/g15/experiments");
export const RESULTS_ROOT = join(ROOT, ".junction-env/results/g15");
export const CLI_PATH = join(ROOT, "parity/cli.mjs");
/** `assumed` (plan Task 11): parallel child processes. */
export const DEFAULT_JOBS = Math.min(16, cpus().length);
/** spec §8.2: seeded variants run seeds 42–51 and pool them. */
export const STOCHASTIC_SEEDS = [42, 43, 44, 45, 46, 47, 48, 49, 50, 51];
/** protocol.retention_rule (R20): parity is checked on the seed-42 runs. */
export const PARITY_SEED = 42;
/** `assumed` (plan Task 11; protocol.retention_rule.verdicts.insufficient_data): more than 5% null draws is insufficient. */
export const MAX_NULL_DRAW_SHARE = 0.05;
/** protocol.seeding_rule: the closed-loop traits whose `seed` makes a Junction group seeded. */
export const TRAIT_KEYS = ["signal_stop_setback_m", "queue_start_response"];
const RUN_SEED = "$run_seed";
const VERDICTS = ["retained", "single_site_effect", "not_retained", "insufficient_data", "diagnostic"];

const finite = value => typeof value === "number" && Number.isFinite(value);
/** delta.mjs usableValue: a field statistic is usable when it is finite (or, for a W1 sample, holds a finite value). */
const usableValue = value => (Array.isArray(value) ? value.some(finite) : finite(value));
const sha256Bytes = bytes => createHash("sha256").update(bytes).digest("hex");
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const same = (a, b) => canonicalJson(a) === canonicalJson(b);
const groupKey = v => `${v.engine}:${v.name}`;
const posix = path => path.split("\\").join("/");
const rel = path => posix(relative(ROOT, path));
const compareSeeds = (a, b) => (a === null ? -1 : b === null ? 1 : a - b);

// ---------------------------------------------------------------------------------------------------------------------
// Value forms (protocol.experiment_value_forms).

function pointerGet(document, pointer, from) {
  if (pointer === "") return document;
  if (!pointer.startsWith("/")) throw new Error(`G15 experiment: JSON pointer ${pointer} of ${from} must start with /`);
  let value = document;
  for (const raw of pointer.slice(1).split("/")) {
    const token = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (!isObject(value) && !Array.isArray(value) || !(token in value)) throw new Error(`G15 experiment: ${from} has no ${pointer}`);
    value = value[token];
  }
  return value;
}

const isRef = value => isObject(value) && Object.keys(value).sort().join() === "$from,pointer";

/**
 * Replace every { $from, pointer } with the value at that JSON pointer of the repo file (protocol.experiment_value_forms);
 * `{clip}` in a pointer needs `clip`. Other values are copied.
 */
export function resolveRefs(value, { clip, root = ROOT } = {}) {
  if (Array.isArray(value)) return value.map(item => resolveRefs(item, { clip, root }));
  if (!isObject(value)) return value;
  if (isRef(value)) {
    let pointer = value.pointer;
    if (pointer.includes("{clip}")) {
      if (typeof clip !== "string") throw new Error(`G15 experiment: ${value.$from}${pointer} needs a clip`);
      pointer = pointer.replaceAll("{clip}", clip);
    }
    const document = JSON.parse(readFileSync(resolve(root, value.$from), "utf8"));
    return structuredClone(pointerGet(document, pointer, value.$from));
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveRefs(item, { clip, root })]));
}

function hasRef(value) {
  if (Array.isArray(value)) return value.some(hasRef);
  if (!isObject(value)) return false;
  return isRef(value) || Object.values(value).some(hasRef);
}

/** protocol.seeding_rule: SUMO always; Junction when a trait (setback, start response) carries a seed. */
export function seededOf(variant) {
  if (variant.engine === "sumo") return true;
  if (variant.engine !== "junction") throw new Error(`G15 experiment: unknown engine ${variant.engine}`);
  return TRAIT_KEYS.some(key => isObject(variant.closed_loop?.[key]) && variant.closed_loop[key].seed !== undefined && variant.closed_loop[key].seed !== null);
}

// ---------------------------------------------------------------------------------------------------------------------
// The manifest.

const TOP_LEVEL = ["spec", "target", "reference", "sumo_reference", "development_clips", "direction_check_clips", "branch"];

/**
 * loadExperiment(id, { protocol?, protocolPath?, path? }) -> { id, variants, reference, target, ... }. Reads the
 * experiment file and checks it against protocol.experiments[id]: the same top-level fields, the same (engine, name)
 * groups, every group field equal after resolving the protocol's { $from, pointer } references, and `seeded` equal to
 * the seeding rule. Any difference throws, naming the group.
 */
export function loadExperiment(id, { protocol, protocolPath, path, root = ROOT } = {}) {
  const locked = protocol ?? loadLockedProtocol(protocolPath === undefined ? {} : { protocolPath });
  const pre = locked.experiments?.[id];
  if (!pre) throw new Error(`G15 experiment: ${id} is not preregistered in protocol.experiments`);
  const file = path ?? join(EXPERIMENTS_DIR, `${id}.json`);
  const doc = JSON.parse(readFileSync(file, "utf8"));
  if (doc.schema !== EXPERIMENT_SCHEMA || doc.id !== id) throw new Error(`G15 experiment: ${file} is not a ${EXPERIMENT_SCHEMA} file for ${id}`);
  for (const key of TOP_LEVEL) {
    if (!same(doc[key], pre[key])) throw new Error(`G15 experiment: ${id} ${key} differs from protocol.experiments.${id}`);
  }
  if (!Array.isArray(doc.variants)) throw new Error(`G15 experiment: ${id} needs a variants list`);
  const byKey = new Map();
  for (const variant of doc.variants) {
    if (byKey.has(groupKey(variant))) throw new Error(`G15 experiment: ${id} lists ${groupKey(variant)} twice`);
    byKey.set(groupKey(variant), variant);
  }
  const variants = pre.groups.map(group => {
    const key = groupKey(group);
    const variant = byKey.get(key);
    if (!variant) throw new Error(`G15 experiment: ${id} lacks the preregistered group ${key}`);
    const { seeded, ...fields } = variant;
    const expected = resolveRefs(group, { root });
    if (!same(fields, expected)) throw new Error(`G15 experiment: ${id} variant ${key} differs from protocol.experiments.${id}`);
    const rule = seededOf(expected);
    if (seeded !== rule) throw new Error(`G15 experiment: ${id} variant ${key} seeded ${seeded} but the seeding rule gives ${rule}`);
    return structuredClone(variant);
  });
  for (const key of byKey.keys()) {
    if (!variants.some(v => groupKey(v) === key)) throw new Error(`G15 experiment: ${id} variant ${key} is not preregistered`);
  }
  if (!variants.some(v => v.engine === "junction" && v.name === pre.reference)) throw new Error(`G15 experiment: ${id} has no Junction reference ${pre.reference}`);
  if (doc.inherits_from !== undefined && !(Array.isArray(doc.inherits_from) && doc.inherits_from.every(pin =>
    isObject(pin) && Object.keys(pin).sort().join() === "experiment,path,sha256" && typeof pin.experiment === "string" &&
    typeof pin.path === "string" && /^[0-9a-f]{64}$/.test(pin.sha256)))) {
    throw new Error(`G15 experiment: ${id} inherits_from must list { experiment, path, sha256 } pins`);
  }
  return { id, spec: pre.spec, target: pre.target, reference: pre.reference, sumo_reference: pre.sumo_reference ?? null,
    development_clips: [...pre.development_clips], direction_check_clips: [...pre.direction_check_clips],
    contrast_resampling: structuredClone(pre.contrast_resampling), inherits: structuredClone(pre.inherits), branch: structuredClone(pre.branch),
    ...(doc.inherits_from !== undefined && { inherits_from: structuredClone(doc.inherits_from) }), variants };
}

export const OUTCOME_SCHEMA = "g15-experiment-outcome-v1";
/** The experiment whose branch outcome each inheriting experiment builds on (protocol.experiments.<id>.inherits). */
const INHERITS_FROM = { E2: "E1" };
/**
 * Experiments that inherit a chain of outcomes, each pinned by sha256 in the experiment file (`inherits_from`; plan Task 17:
 * protocol.json stays as locked). E3 inherits "the E1 and E2 groups named by e1-outcome.json and e2-outcome.json"
 * (protocol.experiments.E3.inherits): the base is the last outcome, which must carry the earlier one's Junction setting.
 */
const PINNED_INHERITANCE = { E3: ["E1", "E2"] };

/** An upstream outcome document, checked: the schema, the experiment it chose for, and the locked protocol. */
function checkedOutcome(outcome, from, file) {
  if (outcome.schema !== OUTCOME_SCHEMA) throw new Error(`G15 experiment: ${file} is not a ${OUTCOME_SCHEMA} file`);
  if (outcome.experiment !== from) throw new Error(`G15 experiment: ${file} is the outcome of ${outcome.experiment}, not ${from}`);
  if (outcome.protocol_sha256 !== protocolSha256()) throw new Error(`G15 experiment: ${file} was chosen under protocol ${outcome.protocol_sha256}, not the locked one`);
  return outcome;
}

function baseGroups(experiment, outcome, file) {
  return Object.fromEntries(Object.entries(experiment.inherits).filter(([, rule]) => rule !== null && rule !== undefined).map(([engine]) => {
    if (!isObject(outcome[engine])) throw new Error(`G15 experiment: ${file} has no ${engine} base for ${experiment.id}`);
    return [engine, structuredClone(outcome[engine])];
  }));
}

/** The pinned outcome chain of PINNED_INHERITANCE: every file present, byte-equal to its pin, and on the chain. */
function pinnedOutcomes(experiment, protocol, chain, paths) {
  const pins = experiment.inherits_from;
  const pinned = Array.isArray(pins) && pins.length === chain.length && chain.every((from, i) => pins[i]?.experiment === from &&
    pins[i].path === protocol.experiments?.[from]?.branch?.outcome);
  if (!pinned) throw new Error(`G15 experiment: ${experiment.id} needs sha256 pins of the ${chain.join(" and ")} outcomes at their branch paths (inherits_from)`);
  const outcomes = chain.map((from, i) => {
    const file = paths[from] ?? resolve(ROOT, pins[i].path);
    if (!existsSync(file)) throw new Error(`G15 experiment: ${experiment.id} needs the ${from} outcome ${file}`);
    const bytes = readFileSync(file);
    if (sha256Bytes(bytes) !== pins[i].sha256) throw new Error(`G15 experiment: ${file} sha256 differs from the ${experiment.id} pin of the ${from} outcome`);
    return checkedOutcome(JSON.parse(bytes.toString("utf8")), from, file);
  });
  for (let i = 1; i < outcomes.length; i++) {
    const [before, after] = [outcomes[i - 1].junction, outcomes[i].junction];
    const carries = isObject(before) && isObject(after) && after.insertion === before.insertion &&
      Object.entries(before.closed_loop ?? {}).every(([key, value]) => same(after.closed_loop?.[key], value));
    if (!carries) throw new Error(`G15 experiment: the ${chain[i]} outcome's Junction base does not carry the ${chain[i - 1]} outcome (${experiment.id} inherits both)`);
  }
  return baseGroups(experiment, outcomes.at(-1), paths[chain.at(-1)] ?? pins.at(-1).path);
}

/**
 * experimentOutcomes(experiment, protocol, { path?, paths? }) -> { junction?, sumo? }: the base groups an experiment
 * inherits (protocol.experiments.<id>.inherits), read from the upstream experiment's branch outcome (E2: e1-outcome.json).
 * The outcome must be a g15-experiment-outcome-v1 of that experiment under the locked protocol. E3 reads the pinned chain
 * e1-outcome.json → e2-outcome.json (PINNED_INHERITANCE; `paths` replaces a file by experiment id). {} when nothing is
 * inherited.
 */
export function experimentOutcomes(experiment, protocol, { path, paths = {} } = {}) {
  const inherits = experiment.inherits;
  if (!inherits || Object.values(inherits).every(rule => rule === null || rule === undefined)) return {};
  const chain = PINNED_INHERITANCE[experiment.id];
  if (chain) return pinnedOutcomes(experiment, protocol, chain, paths);
  const from = INHERITS_FROM[experiment.id];
  if (!from) throw new Error(`G15 experiment: ${experiment.id} inherits but no upstream outcome is wired for it`);
  const file = path ?? resolve(ROOT, protocol.experiments?.[from]?.branch?.outcome ?? "");
  if (!existsSync(file)) throw new Error(`G15 experiment: ${experiment.id} needs the ${from} outcome ${file}`);
  return baseGroups(experiment, checkedOutcome(JSON.parse(readFileSync(file, "utf8")), from, file), file);
}

/**
 * The variants after inheriting the outcome settings (E2/E3, protocol.experiments.<id>.inherits): outcomes.junction and
 * outcomes.sumo are the base groups ({ insertion?, closed_loop?, depart_speed?, vtype? }); a group's own fields win, and
 * closed_loop merges one level. E1 inherits nothing.
 */
function inheritedVariants(experiment, outcomes = {}) {
  return experiment.variants.map(variant => {
    const rule = experiment.inherits?.[variant.engine];
    if (rule === null || rule === undefined) return variant;
    const base = outcomes?.[variant.engine];
    if (!isObject(base)) throw new Error(`G15 plan: ${experiment.id} ${variant.engine} groups inherit "${rule}"; planRuns needs outcomes.${variant.engine}`);
    const merged = { ...structuredClone(base), ...structuredClone(variant) };
    if (base.closed_loop || variant.closed_loop) merged.closed_loop = { ...structuredClone(base.closed_loop ?? {}), ...structuredClone(variant.closed_loop ?? {}) };
    // E3 SUMO R2 crosses its startupDelay members with the inherited setback members (null: the base has none, as S0).
    if (variant.vtype_distribution?.rule === STARTUP_RULE) {
      merged.vtype_distribution = { ...structuredClone(variant.vtype_distribution),
        setback_members: base.vtype_distribution === undefined ? null : structuredClone(base.vtype_distribution) };
    }
    return merged;
  });
}

/**
 * planRuns(experiment, protocol, outcomes) -> [{ clip, engine, variant, seed, insertion }] in clip × variant × seed order.
 * Seeded variants (protocol.seeding_rule, evaluated after inheritance) run protocol.seeds.stochastic, which must be
 * exactly 42–51; the others run once with seed null. `experiment.clips` narrows the clips (default: development, then
 * direction-check). Packages are keyed by (clip, insertion) (pre-flight F13); SUMO always uses line12.
 */
export function planRuns(experiment, protocol, outcomes = {}) {
  if (!same(protocol?.seeds?.stochastic, STOCHASTIC_SEEDS)) throw new Error("G15 plan: seeded variants use seeds 42–51 (protocol.seeds.stochastic, spec §8.2)");
  const clips = experiment.clips ?? [...experiment.development_clips, ...experiment.direction_check_clips];
  const variants = inheritedVariants(experiment, outcomes);
  const rows = [];
  for (const clip of clips) {
    for (const variant of variants) {
      const seeds = seededOf(variant) ? STOCHASTIC_SEEDS : [null];
      const insertion = variant.insertion ?? "line12";
      if (variant.engine === "sumo" && insertion !== "line12") throw new Error(`G15 plan: sumo:${variant.name} uses ${insertion}; SUMO runs line12 only (protocol.packages.sumo)`);
      for (const seed of seeds) rows.push({ clip, engine: variant.engine, variant: variant.name, seed, insertion });
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------------------------------
// Variant specs: exactly what each runner consumes; any other field throws (fail closed).

const COMMON_KEYS = ["name", "engine", "role", "retainable", "seeded", "basis"];

function refuseKeys(variant, allowed, engine) {
  const extra = Object.keys(variant).filter(key => !COMMON_KEYS.includes(key) && !allowed.includes(key));
  if (extra.length) throw new Error(`G15 experiment: ${engine}:${variant.name} carries ${extra.join(", ")}, which no ${engine} runner consumes yet`);
}

const STARTUP_RULE = "startup-delay-x-setback-v1";
/** protocol.experiments.E3 SUMO R2 as preregistered (its rule text; plan Task 17). */
const STARTUP_FORM = { position_group: "1", members_per_class: 10, u: "(j + 0.5) / 10 for j = 0..9", attr: "startupDelay",
  crossed_with: "inherited setback members", probability: "equal" };

/**
 * "startup-delay-x-setback-v1" (protocol.experiments.E3 SUMO R2, plan R7 and Task 17): per class, ten members with
 * startupDelay = the position-1 cell's table at u = (j + 0.5)/10 (quantiles_s[floor(u·K)], the core's lookup), each crossed
 * with every inherited setback member (`setback_members`, set by inheritance: null when the E2 base has none, as S0 whose
 * jmStoplineGap 0 is the base vType of every member), all at equal probability. SUMO's startupDelay is one delay per
 * vType with no queue position (docs/superpowers/research/2026-11-24-car-following-study.md:69), so the position-1 cell
 * stands for every queue position; car:1 is pooled with car:2-4 (11 of its 15 samples are follower responses, §P3).
 */
function startupDelayMembers(name, rule) {
  const { cells, setback_members: setback, rule: _, ...form } = rule;
  const types = isObject(cells) ? [...new Set(Object.keys(cells).map(key => key.split(":")[0]))] : [];
  const valid = Object.keys(rule).sort().join() === "attr,cells,crossed_with,members_per_class,position_group,probability,rule,setback_members,u" &&
    same(form, STARTUP_FORM) && types.length > 0 && types.every(type => Array.isArray(cells[`${type}:1`]?.quantiles_s) &&
      cells[`${type}:1`].quantiles_s.length > 0 && cells[`${type}:1`].quantiles_s.every(value => finite(value) && value >= 0)) &&
    (setback === null || isObject(setback));
  if (!valid) throw new Error(`G15 experiment: sumo:${name} vtype_distribution must be the preregistered ${STARTUP_RULE} form with inherited setback_members`);
  const crossed = setback === null ? {} : vtypeDistributionMembers(name, setback);
  return Object.fromEntries(types.map(type => {
    const table = cells[`${type}:1`].quantiles_s;
    const delays = Array.from({ length: STARTUP_FORM.members_per_class }, (_, j) => table[Math.floor((j + 0.5) / STARTUP_FORM.members_per_class * table.length)]);
    const setbacks = crossed[type] ?? [{ attrs: {} }];
    return [type, delays.flatMap(delay => setbacks.map(member => ({ attrs: { ...member.attrs, startupDelay: delay }, probability: 1 })))];
  }));
}

/**
 * A preregistered vtype_distribution rule as sumoRun member lists. "setback-members-v1" (protocol.experiments.E2 S2,
 * plan R7): per class, one member per fitted value with `attr` = value, all at equal probability. "startup-delay-x-setback-v1":
 * startupDelayMembers.
 */
function vtypeDistributionMembers(name, rule) {
  if (isObject(rule) && rule.rule === STARTUP_RULE) return startupDelayMembers(name, rule);
  const { by_type_m: byType, attr, probability } = rule ?? {};
  const valid = isObject(rule) && rule.rule === "setback-members-v1" && Object.keys(rule).sort().join() === "attr,by_type_m,probability,rule" &&
    typeof attr === "string" && attr.length > 0 && probability === "equal" && isObject(byType) && Object.keys(byType).length > 0 &&
    Object.values(byType).every(values => Array.isArray(values) && values.length > 0 && values.every(finite));
  if (!valid) throw new Error(`G15 experiment: sumo:${name} vtype_distribution must be { rule: "setback-members-v1", by_type_m, attr, probability: "equal" }`);
  return Object.fromEntries(Object.entries(byType).map(([type, values]) => [type, values.map(value => ({ attrs: { [attr]: value }, probability: 1 }))]));
}

/** The sumoRun variant { name, depart_speed?, vtype?, vtype_distribution? } of a SUMO group. */
export function sumoVariantSpec(variant) {
  refuseKeys(variant, ["insertion", "depart_speed", "vtype", "vtype_distribution"], "sumo");
  if (variant.insertion !== undefined && variant.insertion !== "line12") throw new Error(`G15 experiment: sumo:${variant.name} cannot use the ${variant.insertion} package (protocol.packages.sumo)`);
  if (hasRef(variant)) throw new Error(`G15 experiment: sumo:${variant.name} has an unresolved { $from, pointer }`);
  return { name: variant.name, ...(variant.depart_speed !== undefined && { depart_speed: variant.depart_speed }), ...(variant.vtype !== undefined && { vtype: structuredClone(variant.vtype) }),
    ...(variant.vtype_distribution !== undefined && { vtype_distribution: vtypeDistributionMembers(variant.name, variant.vtype_distribution) }) };
}

const PROBES_FILE = "research/fixtures/g15/field-probes.json";
/** The one preregistered group condition (protocol.experiments.E2 S3) and what it reads. */
const S3_CONDITION = "runs only if field-probes.json a03_marking.offset_supported === true; otherwise recorded not_applicable";

/**
 * A group's site_offset_m (E2 S3, Task 13 ruling) as closed_loop.signal_stop_offset_m for one clip: the per-class
 * stop-position offset of the clip's site, map geometry rather than a drawn trait (spec §5.2: the marking sets the stop
 * position, behaviour keeps the residual). The preregistered condition is checked against the locked field-probes.json.
 */
function siteStopOffset(variant, { clip, protocol, probes }) {
  const key = `junction:${variant.name}`;
  if (variant.condition !== undefined) {
    if (variant.condition !== S3_CONDITION) throw new Error(`G15 experiment: ${key} has a condition no runner evaluates: ${variant.condition}`);
    let document = probes;
    if (document === undefined) {
      const path = join(ROOT, PROBES_FILE);
      if (!protocol || sha256File(path) !== protocol.inputs?.field_probes_sha256) throw new Error(`G15 experiment: ${PROBES_FILE} differs from protocol.inputs.field_probes_sha256`);
      document = JSON.parse(readFileSync(path, "utf8"));
    }
    const supported = document?.a03_marking?.offset_supported;
    if (supported !== true) throw new Error(`G15 experiment: ${key} is not_applicable (field-probes.json a03_marking.offset_supported is ${JSON.stringify(supported)})`);
  }
  if (typeof clip !== "string") throw new Error(`G15 experiment: ${key} site_offset_m needs a clip`);
  const site = clip.slice(0, 3);
  const offset = variant.site_offset_m?.[site];
  if (!isObject(offset)) throw new Error(`G15 experiment: ${key} site_offset_m has no ${site}`);
  if (Object.keys(offset).sort().join() !== "car,motorcycle" || !Object.values(offset).every(value => finite(value) && value >= 0)) {
    throw new Error(`G15 experiment: ${key} site_offset_m.${site} must give finite nonnegative car and motorcycle offsets`);
  }
  return { ...offset };
}

/**
 * The junctionRun variant { name, closed_loop } of a Junction group for one clip (insertion is carried by the package).
 * A group with site_offset_m (E2 S3) adds closed_loop.signal_stop_offset_m for the clip's site; its own closed_loop may
 * not set that key.
 */
export function junctionVariantSpec(variant, { clip, protocol, probes } = {}) {
  const geometry = variant.site_offset_m !== undefined;
  refuseKeys(variant, ["insertion", "closed_loop", ...(geometry ? ["site_offset_m", "condition"] : [])], "junction");
  if (variant.insertion !== undefined && !["line12", "upstream"].includes(variant.insertion)) throw new Error(`G15 experiment: junction:${variant.name} has unknown insertion ${variant.insertion}`);
  if (hasRef(variant)) throw new Error(`G15 experiment: junction:${variant.name} closed_loop has an unresolved { $from, pointer }`);
  const closedLoop = structuredClone(variant.closed_loop ?? {});
  if (closedLoop.signal_stop_offset_m !== undefined) throw new Error(`G15 experiment: junction:${variant.name} sets closed_loop.signal_stop_offset_m; a site offset comes from site_offset_m`);
  if (geometry) closedLoop.signal_stop_offset_m = siteStopOffset(variant, { clip, protocol, probes });
  if (closedLoop.queue_start_response?.mode === LOGNORMAL_POSITION) {
    closedLoop.queue_start_response = lognormalStartResponse(variant.name, closedLoop.queue_start_response, { clip, protocol });
  }
  return { name: variant.name, closed_loop: closedLoop };
}

const LOGNORMAL_POSITION = "lognormal-position-v1";
/**
 * protocol.experiments.E3 R2's trigger as locked: the speed trigger of the original R14 (docs/engine-field-validation-results.md
 * :1458). R14 was amended before any E3 result (Tasks 15+16 ruling; plan R14 and Task 17 Interfaces amended at 4c01858):
 * the field position quantum cannot resolve 0.15 m/s, so field and model use the confirmed-onset rule.
 */
const PREREGISTERED_R2_TRIGGER = { speed_mps: 0.15, hold_s: 0.2 };
const START_FIT_PATH = "research/fixtures/g15/start-response-fit.json";

/**
 * The core's lognormal-position-v1 settings (research/corridor-queue-start.mjs) of the preregistered R2 group for one
 * clip. Only the exact locked form { mode, seed, cells, trigger: PREREGISTERED_R2_TRIGGER } is translated: the trigger
 * becomes R14 as amended, { rule: "confirmed-onset-v1", min_step_m 0.02, min_intervals 3 } (research/amit-signal-motion.mjs
 * START_RULE_CONSTANTS) at the field frame interval the fit was measured at (start-response-fit.json /step_s, the AMIT
 * frame interval research/amit-trajectories.mjs:7) with the site's standing jitter J; distance_m is the clip's start window
 * L. J and L come from parity/amit-run.mjs startOptions, the same reading as the model audit, so the core's pool and the
 * audit's window coincide. The cells keep only their quantile tables.
 */
/** The amendment under which R2's locked trigger is translated (plan R14 and Task 17 Interfaces, amended at 4c01858). */
export const R2_TRIGGER_AMENDMENT = "R14 as amended, Tasks 15+16 fix round 1, decided before any E3 result";

/**
 * The R2 translation the report prints (Task 17 fix round 1, I1): for every Junction group with a lognormal-position-v1
 * start response, its locked trigger and, per clip, the settings its jobs run (junctionVariantSpec, as jobSpecs): the
 * confirmed-onset trigger, the site's J (jitter_m) and the clip's L (distance_m). null when no group has the mode.
 */
export function startTranslation(experiment, protocol, outcomes = {}) {
  const groups = inheritedVariants(experiment, outcomes)
    .filter(variant => variant.engine === "junction" && variant.closed_loop?.queue_start_response?.mode === LOGNORMAL_POSITION);
  if (!groups.length) return null;
  const triggers = [...new Set(groups.map(variant => JSON.stringify(variant.closed_loop.queue_start_response.trigger)))];
  if (triggers.length !== 1) throw new Error(`G15 report: ${LOGNORMAL_POSITION} groups lock different triggers ${triggers.join(", ")}`);
  const clips = experiment.clips ?? [...experiment.development_clips, ...experiment.direction_check_clips];
  return { locked_trigger: JSON.parse(triggers[0]), amendment: R2_TRIGGER_AMENDMENT,
    rows: groups.flatMap(variant => clips.map(clip => {
      const { trigger: { jitter_m: jitter, ...trigger }, distance_m: distance } = junctionVariantSpec(variant, { clip, protocol }).closed_loop.queue_start_response;
      return { group: variant.name, clip, site: clip.slice(0, 3), jitter_m: jitter, distance_m: distance, trigger };
    })) };
}

/**
 * The Task 18 carry: every printed translation row equals the start response of every stored record of its group and
 * clip (record.parameters.variant.closed_loop.queue_start_response: distance_m and the trigger with its jitter_m). Throws
 * on a difference or on a row without a record; returns the number of records checked.
 */
export function checkStartTranslation(translation, records) {
  let checked = 0;
  for (const row of translation?.rows ?? []) {
    const own = records.filter(r => r.g15?.engine === "junction" && r.g15.variant === row.group && r.g15.clip === row.clip);
    if (!own.length) throw new Error(`G15 report: no stored record of junction ${row.group} ${row.clip} for its start translation`);
    for (const record of own) {
      const stored = record.parameters?.variant?.closed_loop?.queue_start_response;
      if (!same({ distance_m: stored?.distance_m, trigger: stored?.trigger }, { distance_m: row.distance_m, trigger: { ...row.trigger, jitter_m: row.jitter_m } })) {
        throw new Error(`G15 report: the start translation of ${row.group} ${row.clip} (distance_m ${row.distance_m}, jitter_m ${row.jitter_m}) differs from a stored record (distance_m ${stored?.distance_m}, jitter_m ${stored?.trigger?.jitter_m})`);
      }
      checked++;
    }
  }
  return checked;
}

function lognormalStartResponse(name, response, { clip, protocol }) {
  const key = `junction:${name}`;
  if (Object.keys(response).sort().join() !== "cells,mode,seed,trigger" || !isObject(response.cells)) {
    throw new Error(`G15 experiment: ${key} ${LOGNORMAL_POSITION} must be the preregistered { mode, seed, cells, trigger } form`);
  }
  if (!same(response.trigger, PREREGISTERED_R2_TRIGGER)) {
    throw new Error(`G15 experiment: ${key} start response: only the preregistered trigger ${JSON.stringify(PREREGISTERED_R2_TRIGGER)} is translated (R14 as amended)`);
  }
  if (typeof clip !== "string") throw new Error(`G15 experiment: ${key.slice("junction:".length)} start response needs a clip`);
  const probesPath = join(ROOT, PROBES_FILE);
  if (protocol && sha256File(probesPath) !== protocol.inputs?.field_probes_sha256) throw new Error(`G15 experiment: ${PROBES_FILE} differs from protocol.inputs.field_probes_sha256`);
  const { jitter_m: jitter, window_m: window } = startOptions({ count: 1 }, clip);
  const interval = JSON.parse(readFileSync(join(ROOT, START_FIT_PATH), "utf8")).step_s;
  if (!finite(interval) || interval <= 0) throw new Error(`G15 experiment: ${START_FIT_PATH} has no step_s`);
  return { mode: LOGNORMAL_POSITION, seed: response.seed, distance_m: window,
    trigger: { rule: "confirmed-onset-v1", min_step_m: START_RULE_CONSTANTS.min_step_m, min_intervals: START_RULE_CONSTANTS.min_intervals,
      interval_s: interval, jitter_m: jitter },
    cells: Object.fromEntries(Object.entries(response.cells).map(([cell, row]) => [cell, { quantiles_s: structuredClone(row?.quantiles_s) }])) };
}

/**
 * The closed_loop overrides of one run: every trait seed (protocol.seeding_rule) and every "$run_seed" become the run
 * seed. A deterministic run (seed null) may carry neither. The input is not mutated.
 */
export function instantiateClosedLoop(closedLoop, seed) {
  const walk = value => {
    if (value === RUN_SEED) {
      if (seed === null) throw new Error("G15 run: a $run_seed placeholder needs a run seed");
      return seed;
    }
    if (Array.isArray(value)) return value.map(walk);
    if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item)]));
    return value;
  };
  const out = walk(closedLoop ?? {});
  for (const key of TRAIT_KEYS) {
    if (!isObject(out[key]) || out[key].seed === undefined || out[key].seed === null) continue;
    if (seed === null) throw new Error(`G15 run: closed_loop.${key} carries a trait seed but the run has no seed`);
    out[key].seed = seed;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Jobs.

const runFileName = row => `${row.clip}.${row.engine}.${row.variant}.${row.seed ?? "det"}.json`;

function fieldRunEntry(protocol, clip) {
  const row = protocol.inputs?.field_runs?.find(entry => entry.clip === clip);
  if (!row) throw new Error(`G15 experiment: protocol.inputs.field_runs has no ${clip}`);
  return { path: row.path, sha256: row.sha256, data_role: row.data_role };
}

/**
 * One job per planned run: the resolved variant spec, the (clip, insertion) package, the pinned field run and the run,
 * record and job paths under outDir (runs/, recordsDir, jobs/). Names are unique per (clip, engine, variant, seed).
 */
export function jobSpecs(plan, experiment, protocol, { outDir, recordsDir, outcomes = {} }) {
  const variants = new Map(inheritedVariants(experiment, outcomes).map(v => [groupKey(v), v]));
  return plan.map(row => {
    const variant = variants.get(`${row.engine}:${row.variant}`);
    if (!variant) throw new Error(`G15 experiment: no variant ${row.engine}:${row.variant}`);
    const name = runFileName(row);
    return {
      schema: JOB_SCHEMA, experiment: experiment.id, clip: row.clip, engine: row.engine, seed: row.seed, insertion: row.insertion,
      variant: row.engine === "sumo" ? sumoVariantSpec(variant) : junctionVariantSpec(variant, { clip: row.clip, protocol }),
      package: join(outDir, "packages", `${row.clip}-${row.insertion}`, "manifest.json"),
      field_run: fieldRunEntry(protocol, row.clip),
      run_path: join(outDir, "runs", name), record_path: join(recordsDir, name), job_path: join(outDir, "jobs", name),
    };
  });
}

/**
 * sha256 of a run's start rows by cycle: canonicalJson of [{ green_start_ns, starts }] in cycle order (the record of
 * research/fixtures/g15/starts-pin.json, Tasks 15+16 ruling I1).
 */
export function startsSha256(run) {
  return sha256Bytes(Buffer.from(canonicalJson(run.cycles.map(cycle => ({ green_start_ns: cycle.green_start_ns, starts: cycle.starts }))), "utf8"));
}

/** research/fixtures/g15/starts-pin.json: { schema: "g15-starts-pin-v1", clips: { <clip>: startsSha256 } }. */
export function loadStartsPin(path = STARTS_PIN_PATH) {
  if (!existsSync(path)) throw new Error("G15 experiment: research/fixtures/g15/starts-pin.json is missing (node parity/cli.mjs pin-starts)");
  const pin = JSON.parse(readFileSync(path, "utf8"));
  if (pin?.schema !== "g15-starts-pin-v1" || !pin.clips || typeof pin.clips !== "object") throw new Error("G15 experiment: starts-pin.json is not a g15-starts-pin-v1 pin");
  return pin;
}

/**
 * The field run at `path`, checked against its protocol.inputs.field_runs entry and the starts pin. Task 15 regenerated
 * the field runs after the lock, adding `starts` and nothing else (pre-flight F7): every cycle must carry start rows as its
 * last key, the record without them must be the locked bytes (lockedRunBytes), and the start rows must hash to the clip's
 * entry in research/fixtures/g15/starts-pin.json (startsSha256; ruling I1). Anything else is refused, naming the file.
 * `pin: null` skips only the pin (the pin-starts command, which writes it).
 */
export function readLockedFieldRun(path, entry, clip, { pin = loadStartsPin() } = {}) {
  const refuse = () => new Error(`G15 experiment: field run ${entry.path} differs from protocol.inputs.field_runs`);
  if (!existsSync(path)) throw refuse();
  const run = JSON.parse(readFileSync(path, "utf8"));
  const regenerated = Array.isArray(run?.cycles) && run.cycles.every(cycle => Object.keys(cycle ?? {}).at(-1) === "starts");
  if (!regenerated || sha256Bytes(lockedRunBytes(run)) !== entry.sha256) throw refuse();
  const errors = validateAmitRun(run);
  if (errors.length || run.engine !== "field" || run.clip !== clip) throw new Error(`G15 experiment: ${entry.path} is not the field run of ${clip}`);
  if (pin !== null) {
    const pinned = pin.clips[clip];
    if (pinned === undefined) throw new Error(`G15 experiment: research/fixtures/g15/starts-pin.json has no ${clip}`);
    if (startsSha256(run) !== pinned) throw new Error(`G15 experiment: ${entry.path} start rows differ from research/fixtures/g15/starts-pin.json`);
  }
  return run;
}

/** The pinned field runs of protocol.inputs.field_runs for these clips (readLockedFieldRun); a changed file is refused. */
export function lockedFieldRuns(protocol, clips, options) {
  return clips.map(clip => {
    const entry = fieldRunEntry(protocol, clip);
    return readLockedFieldRun(resolve(ROOT, entry.path), entry, clip, options);
  });
}

/** SHA-256 over a package directory's files (name and content, sorted), so a record names the exact package it ran. */
export function packageDigest(manifestPath) {
  const dir = dirname(manifestPath);
  const hash = createHash("sha256");
  for (const name of readdirSync(dir).filter(name => !name.startsWith(".")).sort()) {
    hash.update(name).update("\0").update(sha256File(join(dir, name))).update("\0");
  }
  return hash.digest("hex");
}

function runNode(args, { env = process.env } = {}) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", code => resolveRun({ code, stdout, stderr }));
  });
}

/** Run `work` over items with at most `limit` in flight; results keep the item order. */
async function pool(items, limit, work) {
  const results = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index], index);
    }
  });
  await Promise.all(lanes);
  return results;
}

function packageProtocol(manifestPath) {
  try {
    return JSON.parse(readFileSync(manifestPath, "utf8")).closed_loop?.study?.g15?.protocol_sha256 ?? null;
  } catch {
    return null;
  }
}

/**
 * Build the (clip, insertion) packages with `node parity/cli.mjs package`, one child each (distinct directories, so no
 * two children write the same path). `rebuild` removes an existing package first; otherwise a package built under the
 * locked protocol is reused.
 */
async function ensurePackages(outDir, keys, { jobs, rebuild }) {
  const locked = protocolSha256();
  const dir = join(outDir, "packages");
  mkdirSync(dir, { recursive: true });
  const todo = keys.filter(({ clip, insertion }) => {
    const target = join(dir, `${clip}-${insertion}`);
    if (!rebuild && packageProtocol(join(target, "manifest.json")) === locked) return false;
    rmSync(target, { recursive: true, force: true });
    return true;
  });
  const results = await pool(todo, jobs, ({ clip, insertion }) => runNode([CLI_PATH, "package", "--clip", clip, "--insertion", insertion, "--out", dir]));
  results.forEach((result, i) => {
    if (result.code !== 0) throw new Error(`G15 experiment: package ${todo[i].clip}-${todo[i].insertion} failed: ${result.stderr.trim()}`);
  });
}

/** Lock, role gate on every clip, preregistered clips only, then the ledger hashes of exactly those clips. */
async function gateExperimentClips({ id, clips, protocolPath, ledgerRoot = ROOT }) {
  const protocol = loadLockedProtocol(protocolPath === undefined ? {} : { protocolPath });
  const experiment = loadExperiment(id, { protocol });
  const preregistered = [...experiment.development_clips, ...experiment.direction_check_clips];
  const list = clips ?? preregistered;
  if (!list.length || new Set(list).size !== list.length) throw new Error(`G15 experiment: clips must be distinct and non-empty (${list.join(", ")})`);
  const ledger = loadLedger();
  for (const clip of list) assertUsable(ledger, `amit-${clip}`, "develop");
  for (const clip of list) if (!preregistered.includes(clip)) throw new Error(`G15 experiment: ${clip} is not a preregistered ${id} clip`);
  for (const clip of list) await assertVerified(ledger, `amit-${clip}`, "develop", ledgerRoot);
  return { protocol, experiment, clips: preregistered.filter(clip => list.includes(clip)), ledger };
}

function selectGroups(experiment, groups) {
  if (groups === undefined) return experiment.variants;
  const unknown = groups.filter(name => !experiment.variants.some(v => v.name === name));
  if (unknown.length) throw new Error(`G15 experiment: ${experiment.id} has no group ${unknown.join(", ")}`);
  return experiment.variants.filter(v => groups.includes(v.name));
}

/**
 * runExperiment({ id, clips?, groups?, outDir?, recordsDir?, jobs?, protocolPath?, ledgerRoot?, outcomes? }) (outcomes default
 *   to experimentOutcomes: the upstream branch outcome when the experiment inherits)
 *   -> { runs: path[], records: path[], failed: [{ clip, engine, variant, seed, error }] }.
 * Gates first (lock, roles, preregistered clips, ledger hashes of the clips it reads, pinned field runs), then builds the
 * packages, then runs every planned job as a child process (`run-job`). Child processes get TMPDIR under outDir, so SUMO
 * scratch lands beside the outputs. A failed child leaves a `failed` record and no run file.
 */
export async function runExperiment({ id, clips, groups, outDir, recordsDir, jobs = DEFAULT_JOBS, protocolPath, ledgerRoot = ROOT, outcomes: given } = {}) {
  const gate = await gateExperimentClips({ id, clips, protocolPath, ledgerRoot });
  const { protocol, experiment } = gate;
  const outcomes = given ?? experimentOutcomes(experiment, protocol);
  lockedFieldRuns(protocol, gate.clips);
  const selected = { ...experiment, clips: gate.clips, variants: selectGroups(experiment, groups) };
  const plan = planRuns(selected, protocol, outcomes);
  const out = resolve(outDir ?? join(RESULTS_ROOT, id));
  const records = resolve(recordsDir ?? join(out, "records"));
  const specs = jobSpecs(plan, selected, protocol, { outDir: out, recordsDir: records, outcomes });
  const keys = [...new Map(specs.map(job => [`${job.clip}-${job.insertion}`, { clip: job.clip, insertion: job.insertion }])).values()];
  await ensurePackages(out, keys, { jobs, rebuild: true });
  const tmp = join(out, ".tmp");
  for (const dir of [join(out, "runs"), join(out, "jobs"), records, tmp]) mkdirSync(dir, { recursive: true });
  for (const job of specs) {
    rmSync(job.run_path, { force: true });
    rmSync(job.record_path, { force: true });
    writeFileSync(job.job_path, `${JSON.stringify(job, null, 2)}\n`);
  }
  const env = { ...process.env, TMPDIR: tmp };
  const results = await pool(specs, jobs, job => runNode([CLI_PATH, "run-job", "--job", job.job_path], { env }));
  const failed = [];
  for (const [index, result] of results.entries()) {
    const job = specs[index];
    if (result.code === 0 && existsSync(job.run_path) && existsSync(job.record_path)) continue;
    const error = (result.stderr || `exit ${result.code}`).trim().split("\n").slice(-5).join("\n");
    failed.push({ clip: job.clip, engine: job.engine, variant: job.variant.name, seed: job.seed, error });
    rmSync(job.run_path, { force: true });
    const stub = { clip: job.clip, site: job.clip.slice(0, 3), engine: job.engine, variant: job.variant.name, seed: job.seed, data_role: job.field_run.data_role };
    const record = await g15Record({ run: stub, protocolSha256: protocolSha256(), command: `node parity/cli.mjs run-job --job ${rel(job.job_path)}`,
      startedAt: new Date(), endedAt: new Date(), experimentId: id, status: "failed", error, parameters: jobParameters(job, null) });
    writeFileSync(job.record_path, `${JSON.stringify(record, null, 2)}\n`);
  }
  rmSync(tmp, { recursive: true, force: true });
  return { runs: specs.filter(job => existsSync(job.run_path)).map(job => job.run_path), records: specs.map(job => job.record_path), failed };
}

function jobParameters(job, packageSha256) {
  return { experiment: job.experiment, clip: job.clip, engine: job.engine, insertion: job.insertion, seed: job.seed, variant: job.variant,
    package: rel(job.package), package_sha256: packageSha256, field_run: job.field_run };
}

/** Per-run errors against the field run over all of its blocks (this run alone; contrasts pool seeds and clips). */
export function runMetrics(run, field) {
  return Object.entries(METRICS).map(([name, metric]) => {
    const keys = metric.block ? blocks(field, metric.block) : [];
    const value = metric.error([run], field, keys);
    return { name, value, unit: metric.unit, source: `parity/amit-metrics.mjs METRICS.${name}: this run against the field run of ${field.clip}, all blocks`,
      ...(finite(value) ? {} : { reason: "no usable block on one side" }) };
  });
}

/**
 * One job (a child of runExperiment or parity): the lock, the pinned field run, the package's insertion, the run, its
 * metrics, then the run JSON and its junction-result-v1 record. Returns what the parent checks: the backend in use.
 */
export async function runJob(jobPath) {
  const job = JSON.parse(readFileSync(jobPath, "utf8"));
  if (job.schema !== JOB_SCHEMA) throw new Error(`G15 job: ${jobPath} is not a ${JOB_SCHEMA} file`);
  const startedAt = new Date();
  loadLockedProtocol();
  const locked = protocolSha256();
  const field = readLockedFieldRun(resolve(ROOT, job.field_run.path), job.field_run, job.clip);
  const manifest = JSON.parse(readFileSync(job.package, "utf8"));
  const g15 = manifest.closed_loop?.study?.g15;
  if (g15?.clip !== job.clip || g15?.insertion !== job.insertion) throw new Error(`G15 job: ${job.package} is ${g15?.clip} ${g15?.insertion}, the job needs ${job.clip} ${job.insertion}`);
  const packageSha256 = packageDigest(job.package);
  const run = job.engine === "junction"
    ? await junctionRun(job.package, { variant: job.variant.name, seed: job.seed, closedLoop: instantiateClosedLoop(job.variant.closed_loop, job.seed) })
    : await sumoRun(job.package, { variant: job.variant, seed: job.seed });
  if (run.clip !== field.clip || run.data_role !== field.data_role) throw new Error(`G15 job: run ${run.clip} ${run.data_role} does not match its field run ${field.clip} ${field.data_role}`);
  mkdirSync(dirname(job.run_path), { recursive: true });
  writeFileSync(job.run_path, `${JSON.stringify(run, null, 2)}\n`);
  const record = await g15Record({ run, metrics: runMetrics(run, field), protocolSha256: locked,
    command: `node parity/cli.mjs run-job --job ${rel(jobPath)}`, startedAt, endedAt: new Date(), experimentId: job.experiment,
    parameters: jobParameters(job, packageSha256), outputs: [{ kind: "result", path: rel(job.run_path), sha256: sha256File(job.run_path) }] });
  const errors = validateG15Record(record);
  if (errors.length) throw new Error(`G15 job: invalid record: ${errors.join("; ")}`);
  mkdirSync(dirname(job.record_path), { recursive: true });
  writeFileSync(job.record_path, `${JSON.stringify(record, null, 2)}\n`);
  const { longitudinalBackend } = await import("../research/corridor-longitudinal.mjs");
  return { backend: longitudinalBackend, frames_sha256: run.frames_sha256, run_path: job.run_path };
}

// ---------------------------------------------------------------------------------------------------------------------
// Contrasts.

/** Resample units of a field run by the protocol's unit name: lists of block keys. */
function unitKeys(field, unit) {
  if (unit === "cycle_super_block") return windowSuperBlocks(field);
  if (["cycle", "window", "trip"].includes(unit)) return blocks(field, unit).map(key => [key]);
  throw new Error(`G15 contrast: unknown resampling unit ${unit}`);
}

/** Each metric's resampling unit from protocol.experiments[experiment].contrast_resampling (Tasks 6+7 ruling). */
function contrastUnits(protocol, experiment) {
  const id = typeof experiment === "string" ? experiment : experiment?.id;
  const units = protocol.experiments?.[id]?.contrast_resampling?.units;
  if (!isObject(units)) throw new Error(`G15 contrast: protocol.experiments.${id} has no contrast_resampling`);
  if (protocol.experiments[id].contrast_resampling.strata !== "clip") throw new Error(`G15 contrast: ${id} strata must be clips`);
  for (const [metric, unit] of Object.entries(units)) {
    const known = METRICS[metric];
    if (!known) throw new Error(`G15 contrast: ${id} lists unknown metric ${metric}`);
    if (unit.metric_unit !== known.block || unit.unit !== (known.resample ?? known.block))
      throw new Error(`G15 contrast: ${id} ${metric} unit ${unit.unit}/${unit.metric_unit} differs from METRICS (${known.resample ?? known.block}/${known.block})`);
    if (protocol.metrics?.amit?.[metric]?.primary !== known.primary) throw new Error(`G15 contrast: ${metric} primary flag differs between the protocol and METRICS`);
  }
  return units;
}

function checkFields(fieldRuns) {
  if (!Array.isArray(fieldRuns) || !fieldRuns.length) throw new Error("G15 contrast: needs field runs");
  const seen = new Set();
  for (const run of fieldRuns) {
    if (run?.engine !== "field") throw new Error(`G15 contrast: ${run?.clip} is a ${run?.engine} run, not a field run`);
    const errors = validateAmitRun(run);
    if (errors.length) throw new Error(`G15 contrast: field ${run.clip}: ${errors.join("; ")}`);
    if (seen.has(run.clip)) throw new Error(`G15 contrast: duplicate field clip ${run.clip}`);
    seen.add(run.clip);
  }
  return fieldRuns.toSorted((a, b) => (a.clip < b.clip ? -1 : a.clip > b.clip ? 1 : 0));
}

/** One pseudo-run of every field clip under fresh unique keys, and the (clip, kind, key) → pooled key map (as delta.mjs). */
function pooledField(fields) {
  const keyOf = new Map();
  const cycles = [];
  const windows = [];
  const trips = [];
  for (const run of fields) {
    for (const cycle of run.cycles) {
      keyOf.set(`${run.clip}|cycle|${cycle.green_start_ns}`, cycles.length);
      cycles.push({ ...cycle, green_start_ns: cycles.length });
    }
    for (const window of run.exit_windows) {
      keyOf.set(`${run.clip}|window|${window.start_s}`, windows.length);
      windows.push({ ...window, start_s: windows.length });
    }
    for (const trip of run.trips) {
      keyOf.set(`${run.clip}|trip|${trip.agent_id}`, `${run.clip}/${trip.agent_id}`);
      trips.push({ ...trip, agent_id: `${run.clip}/${trip.agent_id}` });
    }
  }
  return { run: { ...fields[0], clip: "pooled", cycles, exit_windows: windows, trips }, keyOf };
}

/**
 * The model runs of one group as one pooled pseudo-run per seed, keyed like pooledField: every field clip must have the
 * same seed set, one run per (clip, seed), with the field run's data role.
 */
function pooledModel(runs, fields, keyOf, label) {
  if (!Array.isArray(runs) || !runs.length) throw new Error(`G15 contrast: no ${label} runs`);
  const byClip = new Map(fields.map(field => [field.clip, new Map()]));
  for (const run of runs) {
    const errors = validateAmitRun(run);
    if (errors.length) throw new Error(`G15 contrast: ${label} ${run?.clip}: ${errors.join("; ")}`);
    if (run.engine === "field") throw new Error(`G15 contrast: ${label} holds a field run`);
    const seeds = byClip.get(run.clip);
    if (!seeds) throw new Error(`G15 contrast: ${label} run of ${run.clip} has no field run`);
    if (seeds.has(run.seed)) throw new Error(`G15 contrast: duplicate ${label} run ${run.clip} seed ${run.seed}`);
    if (run.data_role !== fields.find(field => field.clip === run.clip).data_role) throw new Error(`G15 contrast: ${label} ${run.clip} data_role differs from its field run`);
    seeds.set(run.seed, run);
  }
  const seedSets = [...byClip].map(([clip, seeds]) => [clip, [...seeds.keys()].sort(compareSeeds)]);
  for (const [clip, seeds] of seedSets) {
    if (!seeds.length) throw new Error(`G15 contrast: ${label} has no run of ${clip}`);
    if (!same(seeds, seedSets[0][1])) throw new Error(`G15 contrast: ${label} seeds differ between ${seedSets[0][0]} and ${clip}`);
  }
  return seedSets[0][1].map(seed => {
    const cycles = [];
    const windows = [];
    const trips = [];
    const admissions = [];
    for (const field of fields) {
      const run = byClip.get(field.clip).get(seed);
      for (const cycle of run.cycles) {
        const key = keyOf.get(`${field.clip}|cycle|${cycle.green_start_ns}`);
        if (key !== undefined) cycles.push({ ...cycle, green_start_ns: key });
      }
      for (const window of run.exit_windows) {
        const key = keyOf.get(`${field.clip}|window|${window.start_s}`);
        if (key !== undefined) windows.push({ ...window, start_s: key });
      }
      for (const trip of run.trips) {
        const key = keyOf.get(`${field.clip}|trip|${trip.agent_id}`);
        if (key !== undefined) trips.push({ ...trip, agent_id: key });
      }
      admissions.push(...run.admissions.map(row => ({ ...row, agent_id: `${field.clip}/${row.agent_id}` })));
    }
    return { ...byClip.get(fields[0].clip).get(seed), clip: "pooled", cycles: cycles.sort((a, b) => a.green_start_ns - b.green_start_ns),
      exit_windows: windows.sort((a, b) => a.start_s - b.start_s), trips, admissions };
  });
}

function deltaOf(protocol, metric, primary) {
  if (!primary) return { delta: null, delta_status: "none" };
  try {
    return { delta: requireDelta(protocol, "amit", metric), delta_status: "locked" };
  } catch (error) {
    return { delta: null, delta_status: error.message };
  }
}

/**
 * contrastTable({ fieldRuns, candidate, reference, protocol, experiment }) -> [{ metric, primary, unit, point, interval,
 * delta, delta_status, null_draws, draws, blocks_by_clip, usable_by_clip }]: candidate − reference error of each metric
 * of protocol.experiments[experiment].contrast_resampling, recomputed on the clip-pooled block multiset (spec §8.2) and
 * resampled clip-stratified by the metric's own unit (exit flow by cycle-aligned super-blocks, spec 決定紀錄 Q7), with
 * protocol.seeds.draws draws at protocol.seeds.bootstrap (pairedContrast). Seeds pool within each group. blocks_by_clip
 * counts resample units per clip; usable_by_clip counts those whose field statistic (METRICS[*].fieldStatistic, the
 * statistic δ bootstraps) is usable on that unit alone; for a metric without a δ, those with a finite field observation
 * (METRICS[*].fieldObservation; Task 14 ruling).
 */
export function contrastTable({ fieldRuns, candidate, reference, protocol, experiment }) {
  const units = contrastUnits(protocol, experiment);
  const fields = checkFields(fieldRuns);
  const { run: field, keyOf } = pooledField(fields);
  const a = pooledModel(candidate, fields, keyOf, "candidate");
  const b = pooledModel(reference, fields, keyOf, "reference");
  const { draws, bootstrap: seed } = protocol.seeds;
  return Object.entries(units).map(([metric, unit]) => {
    const m = METRICS[metric];
    const unitLists = new Map(fields.map(run => [run.clip, unitKeys(run, unit.unit)]));
    const strata = new Map(fields.map(run => [run.clip, unitLists.get(run.clip).map((_, index) => index)]));
    const keysOf = pairs => pairs.flatMap(([clip, index]) => unitLists.get(clip)[index].map(key => keyOf.get(`${clip}|${m.block}|${key}`)));
    const statistic = runs => pairs => m.error(runs, field, keysOf(pairs));
    const contrast = pairedContrast(strata, statistic(a), statistic(b), { draws, seed });
    // Field-side usable units (Tasks 10+11 ruling M-1, amended in Task 14): a δ metric counts them by its fieldStatistic,
    // as δ does; a metric without a δ has no fieldStatistic and counts the units with a finite field observation
    // (METRICS[*].fieldObservation). Model-side gaps surface as null draws.
    // Every metric with a δ has a real fieldStatistic: δ itself is bootstrapped from it (parity/delta.mjs), so a δ metric
    // without one would have no locked δ. The check below only guards that it is callable.
    const fieldSide = m.delta !== null ? m.fieldStatistic : m.fieldObservation;
    if (typeof fieldSide !== "function") throw new Error(`G15 contrast: ${metric} has no δ and no fieldObservation to count usable units by`);
    const usable = Object.fromEntries(fields.map(run => [run.clip, strata.get(run.clip)
      .filter(index => usableValue(fieldSide(field, keysOf([[run.clip, index]])))).length]));
    const primary = protocol.metrics.amit[metric].primary;
    return { metric, primary, unit: unit.unit, point: contrast.point, interval: contrast.interval, ...deltaOf(protocol, metric, primary),
      null_draws: contrast.null_draws, draws: contrast.draws, blocks_by_clip: contrast.blocks_by_stratum, usable_by_clip: usable };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Retention (R9) and the branch (F11).

const PRIMARY_METRICS = Object.keys(METRICS).filter(name => METRICS[name].primary);

/**
 * retentionVerdict({ target, devRows, checkRows, collisions, parityEqual, retainable }) per protocol.retention_rule (R9).
 * Precedence: diagnostic (retainable false), insufficient_data (the target has fewer than MIN_BLOCKS_PER_STRATUM field-side
 * usable units in a development clip, or more than 5% null draws), not_retained (any other condition fails, or cannot be
 * evaluated: a null U, point or δ, unknown collisions, parity not run), single_site_effect (only the A03 direction check
 * fails: its pooled point is not < 0), retained. Units counted are field-side usable units, as δ counts them (F5, M-1).
 */
export function retentionVerdict({ target, devRows, checkRows, collisions, parityEqual, retainable }) {
  const t = devRows?.find(row => row.metric === target);
  const reasons = [];
  const insufficient = [];
  if (t) {
    for (const [clip, n] of Object.entries(t.usable_by_clip ?? {})) {
      if (!(n >= MIN_BLOCKS_PER_STRATUM)) insufficient.push(`${target}: ${clip} has ${n} usable ${t.unit} unit${n === 1 ? "" : "s"} (< ${MIN_BLOCKS_PER_STRATUM})`);
    }
    if (!Object.keys(t.usable_by_clip ?? {}).length) insufficient.push(`${target}: no development clip`);
    if (!(t.null_draws / t.draws <= MAX_NULL_DRAW_SHARE)) insufficient.push(`${target}: ${t.null_draws} null draws of ${t.draws} (> 5%, assumed)`);
  }
  if (retainable !== true) {
    return { verdict: "diagnostic", reasons: ["retainable: false (reported, never retained)", ...insufficient] };
  }
  if (!t) return { verdict: "not_retained", reasons: [`no development contrast row for the target ${target}`] };
  if (insufficient.length) return { verdict: "insufficient_data", reasons: insufficient };
  const upper = t.interval?.[1];
  if (!finite(upper)) reasons.push(`${target}: U undefined`);
  else if (!(upper < 0)) reasons.push(`${target}: U ${upper} ≥ 0 on A02`);
  for (const metric of PRIMARY_METRICS.filter(name => name !== target)) {
    const row = devRows.find(r => r.metric === metric);
    if (!row) { reasons.push(`${metric}: no development contrast row`); continue; }
    const u = row.interval?.[1];
    if (!finite(row.delta)) reasons.push(`${metric}: δ ${row.delta_status ?? "pending"}; a pending or insufficient δ refuses retention`);
    else if (!finite(u)) reasons.push(`${metric}: U undefined`);
    else if (!(u <= row.delta)) reasons.push(`${metric}: U ${u} > δ ${row.delta}`);
    if (finite(row.null_draws) && !(row.null_draws / row.draws <= MAX_NULL_DRAW_SHARE)) reasons.push(`${metric}: ${row.null_draws} null draws of ${row.draws} (> 5%)`);
  }
  if (!Number.isSafeInteger(collisions)) reasons.push("collisions: unknown");
  else if (collisions !== 0) reasons.push(`collisions: ${collisions} (R8 needs 0)`);
  if (parityEqual !== true) reasons.push(parityEqual === false ? "parity: JS and native frame digests differ (R20)" : "parity: not checked on every development clip (R20)");
  if (reasons.length) return { verdict: "not_retained", reasons };
  const check = checkRows?.find(row => row.metric === target);
  if (!finite(check?.point)) return { verdict: "single_site_effect", reasons: [`${target}: A03 point undefined`] };
  if (!(check.point < 0)) return { verdict: "single_site_effect", reasons: [`${target}: A03 point ${check.point} is not < 0`] };
  return { verdict: "retained", reasons: [] };
}

/**
 * chooseSetting(rows: Record<name, { verdict, point }>, order, fallback) -> name (pre-flight F11): the retained candidate
 * in `order` with the lowest A02 target point estimate, ties to the earlier name, the fallback when none is retained.
 */
export function chooseSetting(rows, order, fallback) {
  let best = null;
  for (const name of order) {
    const row = rows?.[name];
    if (row === undefined) continue;
    if (!isObject(row) || !VERDICTS.includes(row.verdict)) throw new Error(`G15 branch: ${name} needs { verdict, point } (pre-flight F11)`);
    if (row.verdict !== "retained") continue;
    if (!finite(row.point)) throw new Error(`G15 branch: retained ${name} has no finite A02 point`);
    if (best === null || row.point < best.point) best = { name, point: row.point };
  }
  return best?.name ?? fallback;
}

// ---------------------------------------------------------------------------------------------------------------------
// The report.

const LOCALISATION = ["delayed_admission_share", "admission_delay_median_s", "entry_speed_mae_mps", "entry_headway_w1_s",
  "headway_w1_s", "headway_w1_per_channel_s"];

/** Descriptive entry-fidelity rows of one group on one clip set (plan Task 12 Step 5): seeds and clips pooled. */
function localisation(runs, fields) {
  const { run: field, keyOf } = pooledField(fields);
  const pooled = pooledModel(runs, fields, keyOf, "group");
  const values = Object.fromEntries(LOCALISATION.map(name => {
    const metric = METRICS[name];
    const keys = metric.block ? blocks(field, metric.block) : [];
    return [name, metric.error(pooled, field, keys)];
  }));
  const bindings = {};
  for (const run of runs) for (const row of run.admissions) bindings[row.binding ?? "null"] = (bindings[row.binding ?? "null"] ?? 0) + 1;
  return { ...values, admission_delay_n_censored: METRICS.admission_delay_median_s.n_censored(pooled),
    pending_at_end: runs.reduce((sum, run) => sum + run.pending_at_end, 0), runs: runs.length,
    binding: Object.fromEntries(Object.entries(bindings).sort(([a], [b]) => (a < b ? -1 : 1))) };
}

/** The parity run seed of a group: PARITY_SEED when it is seeded, null otherwise. */
const paritySeedOf = variant => (seededOf(variant) ? PARITY_SEED : null);

/** R20 for one group: every development clip has its row at the group's parity seed and every such row is equal. */
function parityFor(rows, variant, clips) {
  const seed = paritySeedOf(variant);
  const own = clips.map(clip => rows.find(row => row.group === variant.name && row.clip === clip && row.seed === seed));
  if (own.some(row => row === undefined)) return null;
  return own.every(row => row.equal === true);
}

/**
 * The parity rows that bear on this report, each bound to the experiment's own run (Tasks 10+11 ruling): the file must be
 * a seed-42 parity result, and every row of a reported Junction group on a reported clip must name an experiment run of
 * that (group, clip, seed) whose frames_sha256 equals both its js and native digests. Anything else throws, so a stale or
 * foreign parity.json can never stand in for the runs being judged. Returns [] for no parity file.
 */
export function bindParity(parity, runs, experiment) {
  if (parity === null || parity === undefined) return [];
  if (parity.seed !== PARITY_SEED) throw new Error(`G15 report: parity.json ran seed ${parity.seed}; R20 checks the seed 42 runs`);
  if (!Array.isArray(parity.rows)) throw new Error("G15 report: parity.json has no rows");
  const clips = new Set([...experiment.development_clips, ...experiment.direction_check_clips, ...(experiment.clips ?? [])]);
  const groups = new Map(experiment.variants.filter(v => v.engine === "junction").map(v => [v.name, v]));
  return parity.rows.filter(row => groups.has(row.group) && clips.has(row.clip)).map(row => {
    const run = runs.find(r => r.engine === "junction" && r.variant === row.group && r.clip === row.clip && r.seed === row.seed);
    if (!run) throw new Error(`G15 report: parity row ${row.group} ${row.clip} seed ${row.seed} has no experiment run`);
    if (row.js_sha256 !== run.frames_sha256 || row.native_sha256 !== run.frames_sha256)
      throw new Error(`G15 report: parity row ${row.group} ${row.clip} seed ${row.seed} digests differ from the run's frames_sha256 ${run.frames_sha256}`);
    if (row.equal !== true || row.js_backend !== "javascript" || row.native_backend !== "cpp")
      throw new Error(`G15 report: parity row ${row.group} ${row.clip} is not a javascript = cpp result`);
    return row;
  });
}

/**
 * Rows of a parity rerun merged into the previous parity.json by (group, clip, seed): new rows replace old ones, other
 * rows are kept. A previous file of another experiment, protocol or seed is dropped. Sorted by group, clip, seed.
 */
export function mergeParityRows(previous, rows, { experiment, protocolSha256: lockedSha, seed }) {
  const keep = previous && previous.schema === PARITY_SCHEMA && previous.experiment === experiment && previous.protocol_sha256 === lockedSha &&
    previous.seed === seed && Array.isArray(previous.rows) ? previous.rows : [];
  const key = row => `${row.group}\0${row.clip}\0${row.seed}`;
  const merged = new Map(keep.map(row => [key(row), row]));
  for (const row of rows) merged.set(key(row), row);
  const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return [...merged.values()].sort((a, b) => order(a.group, b.group) || order(a.clip, b.clip) || compareSeeds(a.seed, b.seed));
}

/** The parity runs: each planned (clip, group) once, at `seed` for a seeded group and seed null otherwise. */
export function parityPlan(experiment, protocol, seed, outcomes = {}) {
  return planRuns(experiment, protocol, outcomes).filter(row => row.seed === null || row.seed === seed);
}

/**
 * experimentReport({ protocol, experiment, fieldRuns, runs, parity }) -> { experiment, target, groups, chosen }: every
 * group's contrasts against its engine's reference on the development and direction-check clips, its R9 verdict and its
 * localisation rows; references are listed with verdict diagnostic. `chosen` is chooseSetting over branch.candidates.
 */
export function experimentReport({ protocol, experiment, fieldRuns, runs, parity, outcomes = {} }) {
  const parityRows = bindParity(parity, runs, experiment);
  const dev = fieldRuns.filter(run => experiment.development_clips.includes(run.clip));
  const check = fieldRuns.filter(run => experiment.direction_check_clips.includes(run.clip));
  const of = (variant, fields) => runs.filter(run => run.engine === variant.engine && run.variant === variant.name && fields.some(f => f.clip === run.clip));
  const referenceOf = engine => experiment.variants.find(v => v.engine === engine && v.name === (engine === "junction" ? experiment.reference : experiment.sumo_reference));
  const groups = experiment.variants.map(variant => {
    const own = runs.filter(run => run.engine === variant.engine && run.variant === variant.name);
    const collisions = own.length ? own.reduce((sum, run) => sum + run.collisions, 0) : null;
    const local = { A02: dev.length ? localisation(of(variant, dev), dev) : null, A03: check.length ? localisation(of(variant, check), check) : null };
    const reference = referenceOf(variant.engine);
    const base = { name: variant.name, engine: variant.engine, role: variant.role, retainable: variant.retainable, collisions, localisation: local };
    if (!reference || groupKey(reference) === groupKey(variant)) {
      return { ...base, reference: null, verdict: "diagnostic", reasons: [reference ? "the reference of its engine" : "no reference for its engine"], dev: null, check: null };
    }
    const devRows = contrastTable({ fieldRuns: dev, candidate: of(variant, dev), reference: of(reference, dev), protocol, experiment: experiment.id });
    const checkRows = check.length ? contrastTable({ fieldRuns: check, candidate: of(variant, check), reference: of(reference, check), protocol, experiment: experiment.id }) : [];
    const verdict = retentionVerdict({ target: experiment.target, devRows, checkRows, collisions,
      parityEqual: parityFor(parityRows, variant, experiment.development_clips), retainable: variant.retainable });
    return { ...base, reference: reference.name, ...verdict, dev: devRows, check: checkRows };
  });
  const candidates = Object.fromEntries(groups.filter(g => g.engine === "junction" && experiment.branch.candidates.includes(g.name))
    .map(g => [g.name, { verdict: g.verdict, point: g.dev?.find(row => row.metric === experiment.target)?.point ?? null }]));
  const report = { experiment: experiment.id, target: experiment.target, groups,
    chosen: chooseSetting(candidates, experiment.branch.candidates, experiment.branch.fallback) };
  // Task 17 fix round 1: with a lognormal-position-v1 group, the R2 translation and every Junction group's start releases
  // by clip (seeds pooled; null for a group whose runs count none). Without one the report keeps its earlier keys.
  if (experiment.target === "green_to_move_w1_s") report.paired_starts = pairedStartCounts({ fieldRuns, runs, experiment });
  const translation = startTranslation(experiment, protocol, outcomes);
  if (!translation && !runs.some(run => "start_releases" in run)) return report;
  const clips = experiment.clips ?? [...experiment.development_clips, ...experiment.direction_check_clips];
  const startReleases = experiment.variants.filter(variant => variant.engine === "junction").flatMap(variant => clips.map(clip => {
    const own = runs.filter(run => run.engine === "junction" && run.variant === variant.name && run.clip === clip);
    const counted = own.filter(run => "start_releases" in run);
    if (counted.length && counted.length !== own.length) throw new Error(`G15 report: junction ${variant.name} ${clip} runs differ in counting start releases`);
    const sum = base => (counted.length ? counted.reduce((total, run) => total + run.start_releases[base], 0) : null);
    return { group: variant.name, clip, runs: own.length, green: sum("green"), leader_detection: sum("leader_detection"), leader_lost: sum("leader_lost") };
  }));
  return { ...report, ...(translation && { start_translation: translation }), start_releases: startReleases };
}

/**
 * Task 18 (N3): the starts the E3 target (green_to_move_w1_s) is computed on. Per group and clip: the field's confirmed
 * onsets over the complete field cycles (the target's cycle blocks), and the field–model pairs (a vehicle with a
 * confirmed onset on both sides in the same cycle; amit-metrics startDistance), summed over the group's runs and per run.
 */
export function pairedStartCounts({ fieldRuns, runs, experiment }) {
  const clips = experiment.clips ?? [...experiment.development_clips, ...experiment.direction_check_clips];
  return experiment.variants.flatMap(variant => clips.map(clip => {
    const field = fieldRuns.find(run => run.clip === clip);
    if (!field) throw new Error(`G15 report: no field run of ${clip} for the paired starts`);
    const keys = blocks(field, "cycle");
    const fieldOnsets = new Map(keys.map(key => [key, confirmedOnsets(field.cycles.find(cycle => cycle.green_start_ns === key))]));
    const own = runs.filter(run => run.engine === variant.engine && run.variant === variant.name && run.clip === clip);
    const perRun = own.map(run => keys.reduce((sum, key) => {
      const cycle = run.cycles.find(c => c.green_start_ns === key);
      if (!cycle) return sum;
      const model = confirmedOnsets(cycle);
      return sum + [...fieldOnsets.get(key).keys()].filter(id => model.has(id)).length;
    }, 0));
    return { group: variant.name, engine: variant.engine, clip, field_onsets: [...fieldOnsets.values()].reduce((sum, m) => sum + m.size, 0),
      runs: own.length, paired: perRun.reduce((a, b) => a + b, 0), paired_per_run: own.length ? [Math.min(...perRun), Math.max(...perRun)] : null };
  }));
}

const fmt = value => (value === null || value === undefined ? "—" : typeof value === "number" ? (Number.isInteger(value) ? String(value) : value.toPrecision(4)) : String(value));
const interval = row => (row ? `${fmt(row.point)} [${fmt(row.interval?.[0])}, ${fmt(row.interval?.[1])}]` : "—");

/** The report as Markdown (one verdict row per group, then contrast and localisation tables). */
export function reportMarkdown(report, { protocolSha256: lockedSha, runCount, clips }) {
  const lines = [`# ${report.experiment}: retention verdicts (protocol ${lockedSha.slice(0, 12)}…, ${runCount} runs)`, "",
    `Clips: ${clips.join(", ")}.`, "",
    `Target ${report.target}; chosen setting **${report.chosen}** (chooseSetting, pre-flight F11).`, "",
    "| group | engine | reference | verdict | target A02 Δ [95%] | target A03 Δ | collisions | reasons |", "| --- | --- | --- | --- | --- | --- | --- | --- |"];
  for (const g of report.groups) {
    const t = g.dev?.find(row => row.metric === report.target);
    const c = g.check?.find(row => row.metric === report.target);
    lines.push(`| ${g.name} | ${g.engine} | ${g.reference ?? "—"} | ${g.verdict} | ${interval(t)} | ${fmt(c?.point)} | ${fmt(g.collisions)} | ${g.reasons.join("; ") || "—"} |`);
  }
  lines.push("", "## Contrasts (candidate − reference), development clips A02", "",
    "| group | metric | unit | Δ [95%] | δ | null draws | units per clip | usable per clip |", "| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const g of report.groups.filter(group => group.dev)) {
    for (const row of g.dev) {
      lines.push(`| ${g.name} | ${row.metric}${row.primary ? "" : " (secondary)"} | ${row.unit} | ${interval(row)} | ${fmt(row.delta)} | ${row.null_draws}/${row.draws} | ${Object.entries(row.blocks_by_clip).map(([k, v]) => `${k} ${v}`).join(", ")} | ${Object.entries(row.usable_by_clip).map(([k, v]) => `${k} ${v}`).join(", ")} |`);
    }
  }
  lines.push("", "## Localisation (seeds and clips pooled; reported only)", "",
    `| group | site | ${LOCALISATION.join(" | ")} | censored | pending at end | binding |`, `| --- | --- | ${LOCALISATION.map(() => "---").join(" | ")} | --- | --- | --- |`);
  for (const g of report.groups) {
    for (const site of ["A02", "A03"]) {
      const row = g.localisation[site];
      if (!row) continue;
      lines.push(`| ${g.name} | ${site} | ${LOCALISATION.map(name => fmt(row[name])).join(" | ")} | ${row.admission_delay_n_censored} | ${row.pending_at_end} | ${Object.entries(row.binding).map(([k, v]) => `${k} ${v}`).join(", ")} |`);
    }
  }
  if (report.paired_starts) {
    lines.push("", "## Paired starts (the target is computed on these; complete field cycles, seeds pooled)", "",
      "| group | engine | clip | field confirmed onsets | runs | paired | paired per run (min–max) |", "| --- | --- | --- | --- | --- | --- | --- |");
    for (const row of report.paired_starts) {
      lines.push(`| ${row.group} | ${row.engine} | ${row.clip} | ${row.field_onsets} | ${row.runs} | ${row.paired} | ${row.paired_per_run ? row.paired_per_run.join("–") : "—"} |`);
    }
  }
  const t = report.start_translation;
  if (t) {
    lines.push("", "## Start response: the locked R2 trigger and the trigger the runs execute", "",
      `Locked trigger ${JSON.stringify(t.locked_trigger)}, translated as ${t.amendment}: the confirmed-onset rule at the field frame interval, with the site's standing jitter J and the clip's start window L (distance_m).`, "",
      "| group | clip | site | J jitter_m | L distance_m | rule | min_step_m | min_intervals | interval_s |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const row of t.rows) {
      lines.push(`| ${row.group} | ${row.clip} | ${row.site} | ${row.jitter_m} | ${row.distance_m} | ${row.trigger.rule} | ${row.trigger.min_step_m} | ${row.trigger.min_intervals} | ${row.trigger.interval_s} |`);
    }
  }
  if (report.start_releases) {
    lines.push("", "## Start releases by base (Junction groups; seeds pooled; — where the runs count none)", "",
      "| group | clip | runs | green | leader_detection | leader_lost |", "| --- | --- | --- | --- | --- | --- |");
    for (const row of report.start_releases) lines.push(`| ${row.group} | ${row.clip} | ${row.runs} | ${fmt(row.green)} | ${fmt(row.leader_detection)} | ${fmt(row.leader_lost)} |`);
  }
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------------------------------
// CLI subcommands (dispatched from parity/cli.mjs).

function flag(argv, name) {
  const at = argv.indexOf(name);
  return at < 0 ? undefined : argv[at + 1];
}
const list = value => (value === undefined ? undefined : value.split(",").filter(Boolean));

export async function experimentCommand(argv) {
  const [id] = argv;
  if (!id || id.startsWith("--")) throw new Error("usage: node parity/cli.mjs experiment <id> [--out DIR] [--jobs N] [--clips ..] [--groups ..]");
  const jobs = flag(argv, "--jobs") === undefined ? DEFAULT_JOBS : Number(flag(argv, "--jobs"));
  if (!Number.isSafeInteger(jobs) || jobs < 1) throw new Error("G15 experiment: --jobs must be a positive integer");
  const out = flag(argv, "--out");
  const result = await runExperiment({ id, outDir: out, jobs, clips: list(flag(argv, "--clips")), groups: list(flag(argv, "--groups")) });
  console.log(JSON.stringify({ runs: result.runs.length, records: result.records.length, failed: result.failed }));
  if (result.failed.length) throw new Error(`G15 experiment: ${result.failed.length} runs failed`);
}

export async function runJobCommand(argv) {
  const path = flag(argv, "--job");
  if (!path) throw new Error("usage: node parity/cli.mjs run-job --job FILE");
  console.log(JSON.stringify(await runJob(resolve(path))));
}

/**
 * parity <id> --groups a,b --seed 42 [--clips ..] [--out DIR]: every (group, clip) run twice through run-job, once without
 * and once with JUNCTION_NATIVE_CORE; equal when both frame digests match and the backends are javascript and cpp.
 * Default clips are the development clips (R20); a seeded group runs --seed, a deterministic one seed null (parityPlan).
 * Rows merge into DIR/parity.json (default .junction-env/results/g15/<id>) by (group, clip, seed); report binds each row
 * to the experiment run's frames_sha256.
 */
export async function parityCommand(argv) {
  const [id] = argv;
  const groups = list(flag(argv, "--groups"));
  const seedFlag = flag(argv, "--seed");
  if (!id || !groups?.length || seedFlag === undefined) throw new Error("usage: node parity/cli.mjs parity <id> --groups a,b --seed 42 [--clips ..] [--out DIR]");
  // R20 checks the seed-42 runs only, and report (bindParity) accepts only a seed-42 parity.json (Task 12 carry).
  const seed = Number(seedFlag);
  if (seed !== PARITY_SEED) throw new Error(`G15 parity: --seed must be ${PARITY_SEED} (PARITY_SEED, R20), got ${seedFlag}`);
  // A name selects its Junction group (E2 names both a Junction and a SUMO S2); a name with no Junction group is refused.
  const named = selectGroups(loadExperiment(id), groups);
  const sumo = named.filter(v => v.engine !== "junction" && !named.some(j => j.engine === "junction" && j.name === v.name));
  if (sumo.length) throw new Error(`G15 parity: covers Junction groups only (${sumo.map(groupKey).join(", ")} is not)`);
  const addon = process.env.JUNCTION_NATIVE_CORE;
  if (!addon || !existsSync(addon)) throw new Error("G15 parity: set JUNCTION_NATIVE_CORE to the built addon; a run without it compares JS with JS");
  const gate = await gateExperimentClips({ id, clips: list(flag(argv, "--clips")) ?? loadExperiment(id).development_clips });
  const { protocol, experiment } = gate;
  const variants = selectGroups(experiment, groups).filter(v => v.engine === "junction");
  const out = resolve(flag(argv, "--out") ?? join(RESULTS_ROOT, id));
  const outcomes = experimentOutcomes(experiment, protocol);
  const plan = parityPlan({ ...experiment, clips: gate.clips, variants }, protocol, seed, outcomes);
  const modes = { js: { ...process.env }, native: { ...process.env, JUNCTION_NATIVE_CORE: addon } };
  delete modes.js.JUNCTION_NATIVE_CORE;
  const specs = Object.fromEntries(Object.keys(modes).map(mode => [mode,
    jobSpecs(plan, { ...experiment, variants }, protocol, { outDir: out, recordsDir: join(out, "parity", mode, "records"), outcomes })
      .map(job => ({ ...job, run_path: join(out, "parity", mode, "runs", job.run_path.split("/").at(-1)), job_path: join(out, "parity", mode, "jobs", job.job_path.split("/").at(-1)) }))]));
  const keys = [...new Map(plan.map(row => [`${row.clip}-${row.insertion}`, { clip: row.clip, insertion: row.insertion }])).values()];
  const jobs = DEFAULT_JOBS;
  await ensurePackages(out, keys, { jobs, rebuild: false });
  const tmp = join(out, "parity", ".tmp");
  mkdirSync(tmp, { recursive: true });
  const tasks = [];
  for (const [mode, env] of Object.entries(modes)) {
    for (const job of specs[mode]) {
      mkdirSync(dirname(job.job_path), { recursive: true });
      writeFileSync(job.job_path, `${JSON.stringify(job, null, 2)}\n`);
      tasks.push({ mode, job, env: { ...env, TMPDIR: tmp } });
    }
  }
  const results = await pool(tasks, jobs, task => runNode([CLI_PATH, "run-job", "--job", task.job.job_path], { env: task.env }));
  const outcome = new Map();
  results.forEach((result, i) => {
    const { mode, job } = tasks[i];
    if (result.code !== 0) throw new Error(`G15 parity: ${mode} run of ${job.variant.name} on ${job.clip} failed: ${result.stderr.trim()}`);
    outcome.set(`${mode}|${job.clip}|${job.variant.name}`, JSON.parse(result.stdout.trim().split("\n").at(-1)));
  });
  const nativeSha = await nativeCoreHash({ JUNCTION_NATIVE_CORE: addon });
  const command = `node parity/cli.mjs parity ${argv.join(" ")}`;
  const rows = plan.map(row => {
    const js = outcome.get(`js|${row.clip}|${row.variant}`);
    const native = outcome.get(`native|${row.clip}|${row.variant}`);
    const equal = js.backend === "javascript" && native.backend === "cpp" && typeof js.frames_sha256 === "string" && js.frames_sha256 === native.frames_sha256;
    return { group: row.variant, clip: row.clip, seed: row.seed, js_backend: js.backend, native_backend: native.backend,
      js_sha256: js.frames_sha256, native_sha256: native.frames_sha256, equal, native_core_sha256: nativeSha, command };
  });
  rmSync(tmp, { recursive: true, force: true });
  const parityPath = join(out, "parity.json");
  const previous = existsSync(parityPath) ? JSON.parse(readFileSync(parityPath, "utf8")) : null;
  const merged = mergeParityRows(previous, rows, { experiment: id, protocolSha256: protocolSha256(), seed });
  const document = { schema: PARITY_SCHEMA, experiment: id, protocol_sha256: protocolSha256(), seed, rows: merged, equal: merged.every(row => row.equal) };
  mkdirSync(out, { recursive: true });
  writeFileSync(parityPath, `${JSON.stringify(document, null, 2)}\n`);
  for (const row of rows) console.log(JSON.stringify({ group: row.group, clip: row.clip, seed: row.seed, equal: row.equal }));
  if (!rows.every(row => row.equal)) throw new Error("G15 parity: JS and native frame digests differ (see parity.json)");
}

/**
 * Read an experiment directory through every gate: the planned run set exactly, each run valid, matching its plan row
 * and its ledger role, each record valid, done, under the locked protocol and pointing at the run's bytes.
 */
function readExperimentRuns(dir, plan, experiment, protocol, ledger, outcomes = {}, records = []) {
  const specs = jobSpecs(plan, experiment, protocol, { outDir: dir, recordsDir: join(dir, "records"), outcomes });
  const names = new Set(specs.map(job => job.run_path.split("/").at(-1)));
  const present = existsSync(join(dir, "runs")) ? readdirSync(join(dir, "runs")).filter(name => name.endsWith(".json")) : [];
  const extra = present.filter(name => !names.has(name));
  const missing = [...names].filter(name => !present.includes(name));
  if (extra.length || missing.length) throw new Error(`G15 report: runs differ from the plan (missing ${missing.join(", ") || "none"}; extra ${extra.join(", ") || "none"})`);
  const locked = protocolSha256();
  return specs.map(job => {
    const record = JSON.parse(readFileSync(job.record_path, "utf8"));
    records.push(record);
    const errors = validateG15Record(record);
    if (errors.length) throw new Error(`G15 report: ${job.record_path}: ${errors.join("; ")}`);
    if (record.status !== "done") throw new Error(`G15 report: ${job.record_path} is ${record.status}`);
    if (record.protocol_sha256 !== locked) throw new Error(`G15 report: ${job.record_path} ran under protocol ${record.protocol_sha256}`);
    if (record.outputs?.[0]?.sha256 !== sha256File(job.run_path)) throw new Error(`G15 report: ${job.run_path} differs from its record`);
    const run = JSON.parse(readFileSync(job.run_path, "utf8"));
    const runErrors = validateAmitRun(run);
    if (runErrors.length) throw new Error(`G15 report: ${job.run_path}: ${runErrors.join("; ")}`);
    if (run.clip !== job.clip || run.engine !== job.engine || run.variant !== job.variant.name || run.seed !== job.seed)
      throw new Error(`G15 report: ${job.run_path} holds ${run.clip} ${run.engine} ${run.variant} ${run.seed}`);
    const datasetId = `amit-${run.clip}`;
    assertUsable(ledger, datasetId, "develop");
    const role = ledger.datasets.find(d => d.id === datasetId).role;
    if (run.data_role !== role || record.data_role !== role) throw new Error(`G15 report: ${job.run_path} data_role ${run.data_role} differs from the ledger role ${role}`);
    return run;
  });
}

export async function reportCommand(argv) {
  const [id] = argv;
  const dir = flag(argv, "--runs");
  if (!id || !dir) throw new Error("usage: node parity/cli.mjs report <id> --runs DIR [--json FILE] [--clips ..] [--groups ..]");
  const gate = await gateExperimentClips({ id, clips: list(flag(argv, "--clips")) });
  const { protocol, ledger } = gate;
  const experiment = { ...gate.experiment, clips: gate.clips, variants: selectGroups(gate.experiment, list(flag(argv, "--groups"))),
    development_clips: gate.experiment.development_clips.filter(clip => gate.clips.includes(clip)),
    direction_check_clips: gate.experiment.direction_check_clips.filter(clip => gate.clips.includes(clip)) };
  const fieldRuns = lockedFieldRuns(protocol, gate.clips);
  const outcomes = experimentOutcomes(experiment, protocol);
  const plan = planRuns(experiment, protocol, outcomes);
  const out = resolve(dir);
  const records = [];
  const runs = readExperimentRuns(out, plan, experiment, protocol, ledger, outcomes, records);
  const parityPath = join(out, "parity.json");
  let parity = null;
  if (existsSync(parityPath)) {
    parity = JSON.parse(readFileSync(parityPath, "utf8"));
    if (parity.schema !== PARITY_SCHEMA || parity.experiment !== id || parity.protocol_sha256 !== protocolSha256()) throw new Error(`G15 report: ${parityPath} is not a parity result of ${id} under the locked protocol`);
  }
  const report = experimentReport({ protocol, experiment, fieldRuns, runs, parity, outcomes });
  // Task 18 carry: the translation printed is the one every stored record ran.
  if (report.start_translation) checkStartTranslation(report.start_translation, records);
  process.stdout.write(reportMarkdown(report, { protocolSha256: protocolSha256(), runCount: runs.length, clips: gate.clips }));
  const json = flag(argv, "--json");
  if (json) writeFileSync(json, `${JSON.stringify({ ...report, protocol_sha256: protocolSha256(), clips: gate.clips, runs: runs.length, parity: parity ? parity.equal : null }, null, 2)}\n`);
}
