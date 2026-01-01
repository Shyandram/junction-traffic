// One-factor ablation of the AMIT A02 single-channel stop-line comparison (research/amit-sumo.mjs).
//
//   node research/amit-sumo-ablation.mjs sumo CORE_MANIFEST JUNCTION_REPORT OUT_FOLDER VARIANTS.json
//   node research/amit-sumo-ablation.mjs junction CORE_MANIFEST JUNCTION_REPORT VARIANT.json
//
// CORE_MANIFEST is the package written by `amit-cross-site-cli.mjs --export-holdout`, JUNCTION_REPORT is that
// command's JSON (it carries the field signal audit). The sumo mode reuses amit-sumo.mjs's network, request and
// FCD measurement code and only appends vType attributes / sumo options per variant; VARIANTS.json is
// [{ name, seeds: [42, ...], vtype: { all?: {...}, car?: {...}, motorcycle?: {...} }, sumo_args?: [...] }].
// The junction mode runs CorridorWorld on the same package with
// { name, closed_loop?: {...manifest overrides}, profiles?: { car?: {acceleration, braking, gap}, motorcycle?: {...} } }.
// Profile overrides patch the library legacy snapshot before corridor-world.mjs loads, so they are research-only.
// Both modes print one JSON summary scored with compareAmitSignalAcceptance against the same field audit.
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { LEGACY } from "../library/data/legacy.js";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const exec = promisify(execFile);
const median = values => {
  const sorted = values.filter(Number.isFinite).toSorted((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = (sorted.length - 1) / 2;
  return (sorted[Math.floor(middle)] + sorted[Math.ceil(middle)]) / 2;
};
const QUEUE_HEADWAYS = 10;

async function fieldAudit(reportPath, recordingId) {
  const { holdouts } = JSON.parse(await readFile(reportPath, "utf8"));
  const clip = holdouts.find(row => row.recording_id === recordingId && row.signal_audit);
  if (!clip) throw new Error(`No signal audit for ${recordingId} in ${reportPath}`);
  return clip.signal_audit;
}

function summarize(compare, field, model, stepNs) {
  const acceptance = compare(field, model, stepNs);
  const { first_vehicle: first, green_headway: headway } = acceptance;
  const leadCycles = acceptance.cycles.filter(row => row.field_queued && row.field_first_s !== null && row.model_first_s !== null);
  const headwayCycles = acceptance.cycles.filter(row => row.field_headways_s?.length && row.model_headways_s?.length);
  // Diagnostic only: the first headways of each green, i.e. mostly the standing queue, without demand pauses.
  const queueField = median(headwayCycles.flatMap(row => row.field_headways_s.slice(0, QUEUE_HEADWAYS)));
  const queueModel = median(headwayCycles.flatMap(row => row.model_headways_s.slice(0, QUEUE_HEADWAYS)));
  const paired = audit => audit.cycles.filter(row => row.status === "paired");
  const motionSummary = audit => ({ cycles: paired(audit).length,
    stop_distance_m: median(paired(audit).map(row => row.initial_front_to_stop_m)),
    green_to_move_s: median(paired(audit).map(row => row.sustained_motion_offset_s)),
    move_to_stopline_s: median(paired(audit).map(row => row.motion_to_passage_s)),
    passage_offset_s: median(paired(audit).map(row => row.passage_offset_s)) });
  return {
    lead: { cycles: first.paired_cycles, mae_s: first.mae_s, bias_s: first.bias_s, green_start_ns: leadCycles.map(row => row.green_start_ns),
      model_first_s: leadCycles.map(row => row.model_first_s), field_first_s: leadCycles.map(row => row.field_first_s) },
    green_headway: { cycles: headway.paired_cycles, field_intervals: headway.field_intervals, model_intervals: headway.model_intervals,
      field_median_s: headway.field_median_s, model_median_s: headway.model_median_s, abs_diff_s: headway.absolute_difference_s,
      green_start_ns: headwayCycles.map(row => row.green_start_ns), model_by_cycle_s: headwayCycles.map(row => row.model_headways_s), field_by_cycle_s: headwayCycles.map(row => row.field_headways_s) },
    queue_headway_first10: { field_median_s: queueField, model_median_s: queueModel,
      abs_diff_s: queueField === null || queueModel === null ? null : Math.abs(queueModel - queueField) },
    queue_tail: { paired_uncensored_cycles: acceptance.queue_tail.paired_uncensored_cycles,
      relative_difference: acceptance.queue_tail.relative_difference },
    motion: motionSummary(model.motion), field_motion: motionSummary(field.motion),
  };
}

// depart_speed: "request" (amit-sumo.mjs), a number or SUMO keyword such as "max" for every vehicle, or { zero_if_delayed_in: VARIANT } to insert at
// 0 m/s exactly the vehicles whose insertion VARIANT's first seed delayed (an emulation of Junction's queued admission).
// departPosFor(type, position) is amit-sumo.mjs sumoDepartPos at that type's written vType lengths (Ruling T12-b).
function vehiclesFor(model, net, speedFor, departPosFor) {
  return [...model.requests].map(([vid, request]) => {
    const index = model.lanes.in.findIndex(lane => lane.id === request.start_lane_id);
    const lane = net.lanes.get(`in_${index}`);
    return { id: vid, type: request.type, depart: (request.tick - 1) * model.stepMs / 1000, departLane: index,
      departPos: departPosFor(request.type, (request.entry_front_s_m - 1e-5) * lane.length / lane.shapeLength),
      departSpeed: speedFor(vid, Math.min(request.entry_speed_mps, request.desired_mps) * model.speedScale) };
  });
}

const isPlainObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const attributeText = attributes => Object.entries(attributes).map(([key, value]) => `${key}="${value}"`).join(" ");

/** variant.vtype_distribution, checked: { class: [{ attrs, probability > 0 }, ...] } for classes of baseTypes. */
function distributionOf(variant, baseTypes) {
  const distribution = variant.vtype_distribution;
  if (distribution === undefined) return {};
  const member = row => isPlainObject(row) && Object.keys(row).sort().join() === "attrs,probability" && isPlainObject(row.attrs) &&
    Number.isFinite(row.probability) && row.probability > 0 && !["id", "probability"].some(key => Object.hasOwn(row.attrs, key)) &&
    Object.values(row.attrs).every(value => typeof value === "string" || Number.isFinite(value));
  if (!isPlainObject(distribution) || !Object.keys(distribution).length || !Object.entries(distribution).every(([type, rows]) =>
    Object.hasOwn(baseTypes, type) && Array.isArray(rows) && rows.length > 0 && rows.every(member))) {
    throw new Error(`${variant.name}: vtype_distribution must map vehicle classes to non-empty [{ attrs, probability > 0 }] member lists`);
  }
  return distribution;
}

/** Throws unless variant.vtype_distribution is absent or a car/motorcycle member-list map (sumoRun checks before simulating). */
export function checkVtypeDistribution(variant) {
  distributionOf(variant, { car: {}, motorcycle: {} });
}

/** Each class's written attributes: one entry per vType, or per distribution member (with probability). */
function writtenTypes(variant, baseTypes) {
  const distribution = distributionOf(variant, baseTypes);
  return Object.fromEntries(Object.entries(baseTypes).map(([type, base]) => {
    const common = { ...base, ...variant.vtype?.all, ...variant.vtype?.[type] };
    const members = distribution[type];
    if (!members) return [type, [common]];
    const total = members.reduce((sum, row) => sum + row.probability, 0);
    // Normalised to sum to exactly 1: the last member takes the complement of the others' running sum.
    let running = 0;
    return [type, members.map((row, i) => {
      const probability = i + 1 < members.length ? row.probability / total : 1 - running;
      running += probability;
      return { ...common, ...row.attrs, probability };
    })];
  }));
}

/**
 * The route file of one SUMO run (the route-writing code of runSumoAblationVariant). `baseTypes` maps each class to its
 * vType attributes ({ vClass, length, width, maxSpeed, speedFactor, speedDev }); variant.vtype ({ all?, car?, ... })
 * is appended. A class in variant.vtype_distribution ({ car: [{ attrs, probability }], ... }) is written as
 * <vTypeDistribution id="car"> with members car_0, car_1, … that carry the class attributes, variant.vtype, the member's
 * attrs and its probability, normalised to sum to 1; vehicles keep type="car" and SUMO draws a member per vehicle from
 * its --seed. `vehicles` are { id, type, depart, departLane, departPos, departSpeed } with departPos already final.
 * For a variant without a distribution the output is byte-identical to the route file before Task 13.
 */
export function routeXml(variant, vehicles, baseTypes) {
  const lines = Object.entries(writtenTypes(variant, baseTypes)).flatMap(([type, written]) =>
    variant.vtype_distribution?.[type]
      ? [`  <vTypeDistribution id="${type}">`, ...written.map((attributes, i) => `    <vType id="${type}_${i}" ${attributeText(attributes)}/>`),
        "  </vTypeDistribution>"]
      : [`  <vType id="${type}" ${attributeText(written[0])}/>`]);
  const rows = vehicles.map(({ id, type, depart, departLane, departPos, departSpeed }) =>
    `  <vehicle id="${id}" type="${type}" route="AC" depart="${depart}" departLane="${departLane}" departPos="${departPos}" departSpeed="${departSpeed}"/>`);
  return `<routes>\n${[...lines, '  <route id="AC" edges="in out"/>', ...rows].join("\n")}\n</routes>\n`;
}

function delayedIds(model, fcd) {
  const seen = new Set();
  const delayed = new Set();
  for (const [, time, body] of fcd.matchAll(/<timestep time="([^"]+)"(?:\s*\/>|>([^]*?)<\/timestep>)/g)) {
    for (const [, vid] of (body ?? "").matchAll(/<vehicle id="([^"]+)"/g)) {
      if (seen.has(vid)) continue;
      seen.add(vid);
      // Same clock as measureAmitSumoFcd: FCD time k * step is observation tick k + 1, departures are at (tick - 1) * step.
      if (Math.round(Number(time) * 1000 / model.stepMs) + 1 > model.requests.get(vid).tick) delayed.add(vid);
    }
  }
  for (const vid of model.requests.keys()) if (!seen.has(vid)) delayed.add(vid);
  return delayed;
}

/**
 * One SUMO run of one ablation variant on a built model (amit-sumo.mjs buildAmitSumoModel) and its netconvert network:
 * writes VARIANT.rou.xml and VARIANT-SEED.{fcd,stats}.xml in `folder`, runs `run("sumo", args)` and measures the FCD with
 * the queue and signal audits. `reference` is the delayed-id set of the variant named by depart_speed.zero_if_delayed_in.
 * `measure` passes extra options to measureAmitSumoFcd. Returns the FCD and statistic-output text, the measurement and the
 * ids whose insertion was delayed or never happened.
 */
export async function runSumoAblationVariant({ model, net, folder, run, variant, seed, reference, measure = {} }) {
  const [{ measureAmitSumoFcd, sumoDepartPos }, { corridorVehicleFootprint }] = await Promise.all([import("./amit-sumo.mjs"), import("./corridor-world.mjs")]);
  const classes = { car: "passenger", motorcycle: "motorcycle" };
  const rule = variant.depart_speed ?? "request";
  if (rule.zero_if_delayed_in && !reference) throw new Error(`Run ${rule.zero_if_delayed_in} before ${variant.name}`);
  const literal = typeof rule === "number" || typeof rule === "string" && rule !== "request";
  const baseTypes = Object.fromEntries(Object.entries(classes).map(([type, vClass]) => {
    const { length_m, width_m } = corridorVehicleFootprint(type);
    return [type, { vClass, length: length_m, width: width_m, maxSpeed: model.desired_mps[type] * model.speedScale, speedFactor: 1, speedDev: 0 }];
  }));
  const lengths = Object.fromEntries(Object.entries(writtenTypes(variant, baseTypes)).map(([type, rows]) => [type, rows.map(row => Number(row.length))]));
  const vehicles = vehiclesFor(model, net, (vid, speed) => literal ? rule : reference?.has(vid) ? 0 : speed,
    (type, position) => sumoDepartPos(position, lengths[type]));
  const routes = routeXml(variant, vehicles, baseTypes);
  const routeFile = `${variant.name}.rou.xml`;
  await writeFile(join(folder, routeFile), routes);
  const fcdFile = `${variant.name}-${seed}.fcd.xml`;
  await run("sumo", ["-n", "network.net.xml", "-r", routeFile, "--step-length", String(model.stepMs / 1000),
    "--end", String(model.duration * model.stepMs / 1000), "--seed", String(seed), "--time-to-teleport", "-1",
    "--max-depart-delay", "-1", "--eager-insert", "--xml-validation", "never", "--no-step-log", "--precision", "8",
    "--collision.action", "warn", "--collision.check-junctions", "--collision.mingap-factor", "0",
    "--fcd-output", fcdFile, "--statistic-output", `${variant.name}-${seed}.stats.xml`, ...(variant.sumo_args ?? [])]);
  const fcd = await readFile(join(folder, fcdFile), "utf8");
  const stats = await readFile(join(folder, `${variant.name}-${seed}.stats.xml`), "utf8");
  const measured = measureAmitSumoFcd(model, fcd, { queueAudit: true, signalAudit: true, ...measure });
  const delayed = delayedIds(model, fcd);
  const reported = measured.delayed_admission_by_type.car + measured.delayed_admission_by_type.motorcycle;
  if (delayed.size !== reported + model.requests.size - measured.admitted_by_type.car - measured.admitted_by_type.motorcycle) {
    throw new Error(`Delayed insertion count mismatch for ${variant.name}: ${delayed.size} vs ${reported}`);
  }
  return { fcd, stats, measured, delayed };
}

/** A numeric attribute of a statistic-output element, e.g. statisticValue(stats, "safety", "collisions"). */
export function statisticValue(stats, tag, key) {
  return Number(new RegExp(`<${tag}\\b[^>]*\\b${key}="([^"]+)"`).exec(stats)?.[1]);
}

/** The netconvert call of research/amit-sumo.mjs, on the model files written into `folder`. */
export async function buildSumoNetwork(model, folder, run) {
  const { parseNet } = await import("../cosim/sumo-net.mjs");
  await mkdir(folder, { recursive: true });
  await Promise.all(Object.entries(model.files).map(([file, contents]) => writeFile(join(folder, file), contents)));
  await run("netconvert", ["-n", "node.nod.xml", "-e", "edge.edg.xml", "-x", "connect.con.xml", "-i", "signal.tll.xml",
    "--offset.disable-normalization", "--plain.extend-edge-shape", "false", "--no-turnarounds", "--junctions.endpoint-shape",
    "--junctions.limit-turn-speed", "0", "--precision", "8", "--xml-validation", "never", "-o", "network.net.xml"]);
  return parseNet(await readFile(join(folder, "network.net.xml"), "utf8"));
}

async function runSumo(manifestPath, reportPath, folder, variantsPath) {
  const [{ buildAmitSumoModel }, { loadCorridorScenario }, { compareAmitSignalAcceptance }, { loadYingcaiSumoTools }] = await Promise.all([
    import("./amit-sumo.mjs"), import("./corridor-world.mjs"), import("./amit-signal-acceptance.mjs"), import("./yingcai-sumo.mjs")]);
  const scenario = await loadCorridorScenario(manifestPath);
  const model = buildAmitSumoModel(scenario);
  const id = scenario.manifest.source.recording_id;
  const audit = await fieldAudit(reportPath, id);
  const { binaries, versions } = await loadYingcaiSumoTools({});
  const variants = JSON.parse(await readFile(variantsPath, "utf8"));
  const run = (program, args) => exec(binaries[program], args, { cwd: folder, maxBuffer: 1 << 26 });
  const net = await buildSumoNetwork(model, folder, run);
  const delayedBy = new Map();
  const results = [];
  for (const variant of variants) {
    const rule = variant.depart_speed ?? "request";
    const reference = rule.zero_if_delayed_in && delayedBy.get(rule.zero_if_delayed_in);
    for (const seed of variant.seeds ?? [42]) {
      const { stats, measured, delayed } = await runSumoAblationVariant({ model, net, folder, run, variant, seed, reference });
      const statistic = (tag, key) => statisticValue(stats, tag, key);
      if (!delayedBy.has(variant.name)) delayedBy.set(variant.name, delayed);
      const summary = summarize(compareAmitSignalAcceptance, audit.field,
        { discharge: measured.signal_discharge, queue: measured.queue_audit, motion: measured.signal_motion }, model.stepNs);
      results.push({ variant: variant.name, seed, vtype: variant.vtype ?? {}, sumo_args: variant.sumo_args ?? [], depart_speed: rule,
        delayed_insertions: delayed.size, collisions: statistic("safety", "collisions"), teleports: statistic("teleports", "total"),
        emergency_stops: statistic("safety", "emergencyStops"), emergency_braking: statistic("safety", "emergencyBraking"),
        waiting_at_end: model.requests.size - measured.admitted_by_type.car - measured.admitted_by_type.motorcycle, ...summary });
    }
  }
  return { recording_id: id, engine: "sumo", versions, results };
}

// Diagnostic only (variant.insertion === "sumo-like-diagnostic"): SUMO's rule for a numeric departSpeed, which every
// vehicle in amit-sumo.mjs uses, is Junction's I1 admission (closed_loop.admission "demand-speed-v1", G15 Task 9): insert
// at exactly the requested speed (also after a delay) or wait. I1 requires leader-braking-v1. Until Task 9 this mode
// patched a temporary copy of corridor-world.mjs; the variants that I1 cannot express (j-ins without leader-braking-v1,
// and j-ins-sumo-all-ignore-leader with its `insertion_ignore`) were removed then (pre-flight F9).
const SUMO_LIKE_INSERTION = "sumo-like-diagnostic";
const INSERTION_BLOCKS = { insertion_leader_speed: "leader", insertion_stationary_speed: "stationary", insertion_speed_limit: "speed_limit" };

async function runJunction(manifestPath, reportPath, variantPath) {
  const variant = JSON.parse(await readFile(variantPath, "utf8"));
  if (variant.insertion !== undefined && variant.insertion !== SUMO_LIKE_INSERTION) throw new Error(`Unknown insertion ${variant.insertion}`);
  if (variant.insertion_ignore !== undefined) throw new Error("insertion_ignore was removed with the I1 admission mode (G15 pre-flight F9)");
  // D14: the variant files (research/fixtures) still say `braking`; the snapshot key is max_decel_mps2.
  for (const [type, { braking, ...values }] of Object.entries(variant.profiles ?? {})) {
    Object.assign(LEGACY.corridor.types[type].values, values, braking === undefined ? {} : { max_decel_mps2: braking });
  }
  const [{ CorridorWorld, loadCorridorScenario, corridorVehicleProfile }, { createDirectedLineObserver },
    { compareAmitSignalAcceptance, measureAmitSignalDischarge }, { createAmitSignalMotionAudit }, { createAmitQueueAudit },
    { longitudinalBackend }] = await Promise.all([
    import("./corridor-world.mjs"),
    import("./directed-line-observer.mjs"), import("./amit-signal-acceptance.mjs"),
    import("./amit-signal-motion.mjs"), import("./amit-queue-audit.mjs"),
    import("./corridor-longitudinal.mjs")]);
  const scenario = await loadCorridorScenario(manifestPath);
  Object.assign(scenario.manifest.closed_loop, variant.closed_loop ?? {});
  const sumoLike = variant.insertion === SUMO_LIKE_INSERTION;
  if (sumoLike) scenario.manifest.closed_loop.admission = "demand-speed-v1";
  // Diagnostic: replace each request's tick and entry speed with SUMO's realised insertion (first FCD sample of v<index>,
  // the id amit-sumo.mjs gives arrivals[index]); vehicles SUMO never inserted are dropped.
  let replacedArrivals;
  if (variant.arrivals_from_sumo_fcd) {
    const fcd = await readFile(resolve(dirname(variantPath), variant.arrivals_from_sumo_fcd), "utf8");
    const stepMs = Math.round(scenario.manifest.step_ns / 1e6);
    const speedScale = scenario.manifest.step_ns / (stepMs * 1e6);
    const first = new Map();
    for (const [, time, body] of fcd.matchAll(/<timestep time="([^"]+)"(?:\s*\/>|>([^]*?)<\/timestep>)/g)) {
      for (const [, fields] of (body ?? "").matchAll(/<vehicle\b([^>]*)\/>/g)) {
        const vid = /id="([^"]+)"/.exec(fields)[1];
        if (!first.has(vid)) first.set(vid, { tick: Math.round(Number(time) * 1000 / stepMs) + 1,
          speed: Number(/speed="([^"]+)"/.exec(fields)[1]) / speedScale });
      }
    }
    const original = scenario.arrivals;
    let movedLater = 0;
    scenario.arrivals = original.flatMap((row, index) => {
      const seen = first.get(`v${index}`);
      if (seen && seen.tick > row.tick) movedLater++;
      return seen ? [{ ...row, tick: seen.tick, entry_speed_mps: Math.min(row.desired_mps, seen.speed) }] : [];
    });
    replacedArrivals = { source: variant.arrivals_from_sumo_fcd, kept: scenario.arrivals.length,
      dropped: original.length - scenario.arrivals.length, moved_later: movedLater };
  }
  const { step_ns: stepNs, duration_ticks: duration } = scenario.manifest;
  const observation = scenario.manifest.closed_loop.study.monitoring;
  const id = scenario.manifest.source.recording_id;
  const audit = await fieldAudit(reportPath, id);
  const intervals = scenario.signalIntervals;
  // Same observers as amit-calibration.mjs simulate() for a single-through clip.
  const detector = createDirectedLineObserver([
    { ...observation.upstream, id: "entry", signal_group_id: observation.signal_group_id },
    { ...observation.stop, id: "stop", signal_group_id: observation.signal_group_id },
    { ...observation.exit_line, id: "exit" }], { captureLineFraction: false });
  const queue = createAmitQueueAudit(observation, stepNs, intervals, { trackPending: true });
  const motion = createAmitSignalMotionAudit(observation, intervals, stepNs);
  const insertionBlocks = sumoLike ? { leader: 0, stationary: 0, speed_limit: 0 } : null;
  const world = new CorridorWorld(sumoLike ? { onAdmissionBlocked: ({ reason }) => {
    if (reason in INSERTION_BLOCKS) insertionBlocks[INSERTION_BLOCKS[reason]]++;
  } } : {});
  let frame = world.reset(scenario);
  const observe = obs => { detector.observe(obs); queue.observe(obs); motion.observe(obs); };
  observe(frame);
  let safetyBrakes = 0;
  const admission = { delayed: [], on_time: [], ticks: [] };
  do {
    frame = world.step();
    observe(frame.observation);
    safetyBrakes += frame.events.filter(isCannotStopEvent).length;
    for (const event of frame.events) {
      if (event.type !== "spawn") continue;
      const actor = frame.observation.agents.find(row => row.id === event.agent_id);
      (event.tick > event.request_tick ? admission.delayed : admission.on_time).push(Math.hypot(...actor.velocity_mps));
      admission.ticks.push(event.tick);
    }
  } while (!frame.done);
  const records = detector.result();
  const model = { discharge: measureAmitSignalDischarge(records, intervals, stepNs, [{ start_ns: 0, end_ns: duration * stepNs }]),
    queue: queue.result(), motion: motion.result(records) };
  return { recording_id: id, engine: "junction", backend: longitudinalBackend, variant: variant.name,
    insertion: variant.insertion ?? "junction", ...(insertionBlocks && { insertion_blocks: insertionBlocks }), closed_loop_overrides: variant.closed_loop ?? {}, ...(replacedArrivals && { replaced_arrivals: replacedArrivals }),
    profiles: Object.fromEntries(["car", "motorcycle"].map(type => [type, corridorVehicleProfile(type)])),
    pending_at_end: frame.observation.pending, safety_brakes: safetyBrakes,
    admission: { delayed: admission.delayed.length, delayed_median_speed_mps: median(admission.delayed),
      on_time: admission.on_time.length, on_time_median_speed_mps: median(admission.on_time), ticks: admission.ticks },
    ...summarize(compareAmitSignalAcceptance, audit.field, model, stepNs) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, ...args] = process.argv.slice(2);
  const paths = args.map(value => resolve(value));
  let output;
  if (mode === "sumo" && paths.length === 4) output = await runSumo(...paths);
  else if (mode === "junction" && paths.length === 3) output = await runJunction(...paths);
  else throw new Error("Usage: amit-sumo-ablation.mjs sumo MANIFEST REPORT OUT VARIANTS.json | junction MANIFEST REPORT VARIANT.json");
  console.log(JSON.stringify(output, null, 2));
}
