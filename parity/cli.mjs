// G15 parity CLI. Subcommands:
//   field --clips A02-01,...,A03-03 --out DIR   field run records (g15-amit-run-v1), one JSON file per clip
//   channel-rows --runs DIR                     per-channel car/motorcycle stop-line counts of each run record in DIR
//   probes --out FILE                           P0 field probes (research/fixtures/g15/field-probes.json)
//   delta --field DIR --ankeng D1,D2,... --out FILE [--lock FILE]
//                                               field-noise δ and the preregistered protocol (research/fixtures/g15/protocol.json)
//   package --clip A02-01 [--insertion line12|upstream] --out DIR
//                                               the G15 model package DIR/<clip>-<insertion>/manifest.json (protocol.packages)
//   experiment <id> [--out DIR] [--jobs N] [--clips ..] [--groups ..]
//                                               every planned run of a preregistered experiment (parity/experiment.mjs)
//   parity <id> --groups a,b --seed 42 [--clips ..] [--out DIR]
//                                               JS against native frame SHA-256 per group and clip (plan R20)
//   report <id> --runs DIR [--json FILE]        contrasts, R9 verdicts and the chosen setting as a Markdown table
//   run-job --job FILE                          one planned run and its record (spawned by experiment and parity)
//   setback-fit --field DIR --clips A03-01,... --out FILE
//                                               the E2 S2/S3 stop-line setback sample (research/fixtures/g15/setback-fit.json)
//   starts --clips A03-01,... --out FILE        the start rows of the named calibration clips' field runs as one JSON array
//                                               (input of parity/fit/lognormal_fit.py, plan Task 16)
//   jitter --out FILE                           per-site standing-jitter amplitude of the start rule
//                                               (research/fixtures/g15/standing-jitter.json, Tasks 15+16 fix round 1)
//   pin-starts --out FILE                       sha256 of each locked field run's start rows (research/fixtures/g15/starts-pin.json)
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { prepareAmitSignalClip } from "../research/amit-calibration.mjs";
import { writeCorridorPackage } from "../research/corridor-package.mjs";
import { blocks, channelRows } from "./amit-metrics.mjs";
import { PACKAGE_INSERTIONS, fieldRun, g15PackageScenario, startOptions, validateAmitRun } from "./amit-run.mjs";
import { AMIT_MOVEMENT, AMIT_RELEASE, CHANNELS_PATH, trajectoryPrefix } from "./amit-source.mjs";
import { ankengFieldSeries, computeAnkengDeltas, gateAnkengDay } from "./ankeng-field.mjs";
import { computeAmitDeltas } from "./delta.mjs";
import { LEDGER_PATH, ROOT, assertUsable, assertVerified, loadLedger, verifyLedger } from "./ledger.mjs";
import { PROBES_PATH } from "./probes.mjs";
import { SETBACK_FIT_SCHEMA, fitSetbackSamples, setbackSiteOffsets } from "./setback-fit.mjs";
import { DELTA_CLIPS, SPEC_PATH, deltasSha256, loadLockedProtocol, protocolDocument, protocolSha256, sha256File } from "./protocol.mjs";
import {
  MARKING_IMAGE_CHECK, THROUGH_MOVEMENTS, artefactShare, detectionSpeeds, feasibilityByApproach, firstSeenUpstream,
  markingDistanceCheck, markingOutcome,
} from "./probes.mjs";
import { experimentCommand, parityCommand, readLockedFieldRun, reportCommand, resolveRefs, runJobCommand, startsSha256 } from "./experiment.mjs";
import { quantile } from "./stats.mjs";

export { AMIT_MOVEMENT, AMIT_RELEASE, CHANNELS_PATH };

function flag(argv, name) {
  const at = argv.indexOf(name);
  return at < 0 ? undefined : argv[at + 1];
}

/** Gate every clip before reading any: role allows `develop`, and every ledger file of the clip matches its hash. */
async function gateClips(ledger, clips) {
  const ids = clips.map(clip => `amit-${clip}`);
  for (const id of ids) assertUsable(ledger, id, "develop");
  for (const id of ids) await assertVerified(ledger, id, "develop");
  return ids.map(id => ledger.datasets.find(d => d.id === id));
}

async function field(argv) {
  const clips = (flag(argv, "--clips") ?? "").split(",").filter(Boolean);
  const out = flag(argv, "--out");
  if (!clips.length || !out) throw new Error("usage: node parity/cli.mjs field --clips A02-01,... --out DIR");
  const ledger = loadLedger();
  const datasets = await gateClips(ledger, clips);
  const channelTable = JSON.parse(readFileSync(CHANNELS_PATH, "utf8"));
  const runs = [];
  for (const [index, clip] of clips.entries()) {
    const site = clip.slice(0, 3);
    const channels = channelTable[site];
    if (!channels) throw new Error(`G15 channels: no entry for site ${site}`);
    if (channels.approach !== AMIT_MOVEMENT.approach) throw new Error(`G15 channels: ${site} lists approach ${channels.approach}`);
    const prepared = await prepareAmitSignalClip(trajectoryPrefix(datasets[index], clip), { release: AMIT_RELEASE, movement: AMIT_MOVEMENT,
      start: startOptions({ count: channels.count }, clip) });
    const run = fieldRun(prepared, { dataRole: datasets[index].role, channels: { count: channels.count } });
    const errors = validateAmitRun(run);
    if (errors.length) throw new Error(`G15 run: ${clip}: ${errors.join("; ")}`);
    runs.push([clip, run]);
  }
  mkdirSync(out, { recursive: true });
  for (const [clip, run] of runs) writeFileSync(join(out, `${clip}.json`), `${JSON.stringify(run, null, 2)}\n`);
  console.log(JSON.stringify({ written: runs.map(([clip]) => join(out, `${clip}.json`)) }));
}

/**
 * The class split behind channels.json `class_split`: channelRows over each record's complete cycles. Every record
 * passes the ledger gate first (its clip usable for `develop`, its data_role equal to the ledger role), so no
 * holdout-derived count is ever printed; one refusal prints nothing (fix round 2).
 */
function channelRowsCommand(argv) {
  const dir = flag(argv, "--runs");
  if (!dir) throw new Error("usage: node parity/cli.mjs channel-rows --runs DIR");
  const ledger = loadLedger();
  const runs = readdirSync(dir).filter(name => name.endsWith(".json")).sort().map(name => {
    const run = JSON.parse(readFileSync(join(dir, name), "utf8"));
    const errors = validateAmitRun(run);
    if (errors.length) throw new Error(`G15 run: ${name}: ${errors.join("; ")}`);
    const id = `amit-${run.clip}`;
    assertUsable(ledger, id, "develop");
    const role = ledger.datasets.find(d => d.id === id).role;
    if (run.data_role !== role) throw new Error(`G15 run: ${name}: data_role ${run.data_role} differs from the ledger role ${role} of ${id}`);
    return run;
  });
  const out = runs.map(run => ({ clip: run.clip, engine: run.engine,
    rows: channelRows(run, blocks(run, "cycle")).map(({ channel, car, motorcycle }) => ({ channel, car, motorcycle })) }));
  console.log(JSON.stringify(out));
}

const DEVELOP_CLIPS = ["A02-01", "A02-02", "A02-03", "A03-01", "A03-02", "A03-03"];

const spread = values => ({ n: values.length, min: values.length ? Math.min(...values) : null, p10: quantile(values, 0.1),
  p50: quantile(values, 0.5), p90: quantile(values, 0.9), max: values.length ? Math.max(...values) : null });

/**
 * P0 field probes. Every clip is gated before any is read: A02/A03 for `develop` with verified hashes; A05/A06 for
 * `probe_structural`, with their ledger hashes checked (hashing only, no parsing) so the counts come from locked files.
 * Holdout clips contribute feasibility rows only.
 */
async function probesCommand(argv) {
  const out = flag(argv, "--out");
  if (!out) throw new Error("usage: node parity/cli.mjs probes --out FILE");
  const ledger = loadLedger();
  const datasets = await gateClips(ledger, DEVELOP_CLIPS);
  const holdout = ledger.datasets.filter(d => /^amit-A0[56]-\d\d$/.test(d.id));
  for (const dataset of holdout) assertUsable(ledger, dataset.id, "probe_structural");
  const check = await verifyLedger({ ...ledger, datasets: holdout });
  const bad = [...check.mismatched, ...check.missing].map(row => row.path);
  if (bad.length) throw new Error(`G15 ledger: holdout files differ from the lock (${bad.join(", ")})`);
  const channelTable = JSON.parse(readFileSync(CHANNELS_PATH, "utf8"));

  const visibility = {};
  const artefact = {};
  const detection = {};
  const stops = { A02: [], A03: [] };
  const pooled = { onset: [], detection: [] };
  for (const [index, clip] of DEVELOP_CLIPS.entries()) {
    const prefix = trajectoryPrefix(datasets[index], clip);
    const { distances_m, ...seen } = await firstSeenUpstream(prefix, AMIT_MOVEMENT, { ledger });
    visibility[clip] = { n_first_seen: distances_m.length, ...seen };
    const site = clip.slice(0, 3);
    const prepared = await prepareAmitSignalClip(prefix, { release: AMIT_RELEASE, movement: AMIT_MOVEMENT,
      start: startOptions({ count: channelTable[site].count }, clip) });
    artefact[clip] = artefactShare(fieldRun(prepared, { dataRole: datasets[index].role, channels: { count: channelTable[site].count } }));
    const speeds = detectionSpeeds(prepared);
    detection[clip] = { onset_mps: spread(speeds.onset_mps), detection_mps: spread(speeds.detection_mps) };
    pooled.onset.push(...speeds.onset_mps);
    pooled.detection.push(...speeds.detection_mps);
    for (const row of prepared.fieldSignalMotion.cycles) {
      if (Number.isFinite(row.initial_front_to_stop_m)) stops[site].push({ type: row.type, stop_distance_m: row.initial_front_to_stop_m });
    }
  }
  const merged = (site, field) => DEVELOP_CLIPS.filter(clip => clip.startsWith(site)).reduce((sum, clip) => sum + artefact[clip][field], 0);
  for (const site of ["A02", "A03"]) {
    const mergedN = merged(site, "merged_n");
    const withinN = merged(site, "within_n");
    const shareOf = (share, n) => DEVELOP_CLIPS.filter(clip => clip.startsWith(site)).reduce((sum, clip) => sum + artefact[clip][share] * artefact[clip][n], 0);
    artefact[`${site}-pooled`] = { merged_share: shareOf("merged_share", "merged_n") / mergedN, within_channel_share: shareOf("within_channel_share", "within_n") / withinN,
      merged_n: mergedN, within_n: withinN };
  }
  detection.pooled = { onset_mps: spread(pooled.onset), detection_mps: spread(pooled.detection) };

  const feasibility = {};
  for (const dataset of holdout) {
    const clip = dataset.id.slice(5);
    const rows = await feasibilityByApproach(trajectoryPrefix(dataset, clip), THROUGH_MOVEMENTS, { ledger });
    for (const [key, row] of Object.entries(rows)) feasibility[`${clip}:${key}`] = row;
  }

  const distance = markingDistanceCheck(stops, MARKING_IMAGE_CHECK.A03.box_depth_m);
  const probes = {
    schema: "g15-field-probes-v1",
    command: "node parity/cli.mjs probes --out research/fixtures/g15/field-probes.json",
    visibility: { basis: "first observation of each A:C through track (car, motorcycle), distance upstream of the stop line along the approach; tracks present in the first frame and tracks first seen at or past the stop line (fragments re-acquired near the signal pole; controller ruling, Tasks 6+7 review) are censored, counted and keep the 12 m entry; insertion_offset_m per plan R18", ...visibility },
    artefact: { basis: "sub-0.5 s share of stop-line headways (spec §5.4, §8.1 ②), complete cycles of the field run; merged = approach-pooled single file, within = per equal-width channel (R5, assumed)", ...artefact },
    feasibility,
    detection: { basis: "speed of paired first vehicles at the sustained-motion onset (start of the first of three advancing intervals of ≥ 0.02 m, 3c87ff8:docs/engine-field-validation-results.md:238) and at its detection (end of the third); spec §5.3 detection threshold. One paired first vehicle in each of A03-02 and A03-03 has a detection speed of 0 m/s (CSV velocity_mps 0 while the position advanced); kept as recorded, reported only", ...detection },
    a03_marking: {
      offset_supported: markingOutcome(MARKING_IMAGE_CHECK.A03.waiting_box_upstream_of_csv_stop_line, distance.supports_offset),
      basis: "spec §5.2 S3: set only from both checks (image and per-class first-vehicle stop distance, A03 against A02); a single or split check leaves it undetermined. distance_check also reports the car separation (every A03 car stop beyond every A02 car stop) and the verdict at the box depth plus its ±0.5 m reading error",
      image_check: MARKING_IMAGE_CHECK,
      distance_check: distance,
    },
  };
  writeFileSync(out, `${JSON.stringify(probes, null, 2)}\n`);
  console.log(JSON.stringify({ written: out, offset_supported: probes.a03_marking.offset_supported }));
}

const posix = path => path.split("\\").join("/");

/**
 * Field runs for δ, each gated like channel-rows: a valid record, engine field, its clip usable for `develop` with every
 * ledger file rehashed, and data_role equal to the ledger role. The set must be exactly DELTA_CLIPS.
 */
async function deltaFieldRuns(ledger, dir) {
  const names = readdirSync(dir).filter(name => name.endsWith(".json")).sort();
  const runs = [];
  for (const name of names) {
    const path = join(dir, name);
    const run = JSON.parse(readFileSync(path, "utf8"));
    const errors = validateAmitRun(run);
    if (errors.length) throw new Error(`G15 run: ${name}: ${errors.join("; ")}`);
    if (run.engine !== "field") throw new Error(`G15 δ: ${name} is a ${run.engine} run; δ accepts field runs only`);
    const id = `amit-${run.clip}`;
    await assertVerified(ledger, id, "develop");
    const role = ledger.datasets.find(d => d.id === id).role;
    if (run.data_role !== role) throw new Error(`G15 run: ${name}: data_role ${run.data_role} differs from the ledger role ${role} of ${id}`);
    runs.push({ run, file: { clip: run.clip, path: posix(relative(ROOT, resolve(path))), sha256: sha256File(path), data_role: role } });
  }
  const clips = runs.map(row => row.run.clip).sort();
  if (clips.join() !== [...DELTA_CLIPS].sort().join()) throw new Error(`G15 δ: field runs must be exactly ${DELTA_CLIPS.join(", ")}; got ${clips.join(", ")}`);
  return runs;
}

async function deltaCommand(argv) {
  const dir = flag(argv, "--field");
  const days = (flag(argv, "--ankeng") ?? "").split(",").filter(Boolean);
  const out = flag(argv, "--out");
  const lockOut = flag(argv, "--lock");
  if (!dir || !days.length || !out) throw new Error("usage: node parity/cli.mjs delta --field DIR --ankeng D1,D2,... --out FILE [--lock FILE]");
  const ledger = loadLedger();
  // Gate every Ankeng day (role, hashes, listed files) before reading any input.
  for (const day of days) await gateAnkengDay(ledger, resolve(day));
  const runs = await deltaFieldRuns(ledger, dir);
  const series = [];
  for (const day of days) series.push(await ankengFieldSeries(resolve(day), { ledger }));
  const amitDeltas = computeAmitDeltas(runs.map(row => row.run));
  const ankengDeltas = computeAnkengDeltas(series);
  const dataLedgerSha256 = sha256File(LEDGER_PATH);
  const protocol = protocolDocument({ amitDeltas, ankengDeltas, dataLedgerSha256, specSha256: sha256File(join(ROOT, SPEC_PATH)), inputs: {
    command: `node parity/cli.mjs delta --field ${posix(relative(ROOT, resolve(dir)))} --ankeng ${days.map(day => posix(relative(ROOT, resolve(day)))).join(",")} --out research/fixtures/g15/protocol.json --lock research/fixtures/g15/protocol.lock.json`,
    field_runs: runs.map(row => row.file).sort((a, b) => (a.clip < b.clip ? -1 : 1)),
    ankeng_days: series.map(({ day, start_minute, minutes, ledger_id, source }) => ({ ledger_id, day, start_minute, minutes, source })),
    field_probes_sha256: sha256File(PROBES_PATH),
    channels_sha256: sha256File(CHANNELS_PATH),
  } });
  writeFileSync(out, `${JSON.stringify(protocol, null, 2)}\n`);
  const lock = { protocol_sha256: sha256File(out), data_ledger_sha256: dataLedgerSha256 };
  if (lockOut) writeFileSync(lockOut, `${JSON.stringify(lock, null, 2)}\n`);
  console.log(JSON.stringify({ written: out, ...lock, deltas_sha256: deltasSha256(protocol.deltas) }));
}

/**
 * One G15 model package (protocol.packages): the clip is gated (role allows develop, every ledger file rehashed) before it
 * is read, the locked protocol supplies the desired speeds (protocol.experiment_defaults), and the package is written
 * to DIR/<clip>-<insertion>. `upstream` (I3, plan Task 10) takes its offset from protocol.packages.insertion.upstream.offset_m,
 * the field-probes.json pointer /visibility/<clip>/insertion_offset_m (pre-flight F13), read after loadLockedProtocol has
 * checked field-probes.json against the lock.
 */
async function packageCommand(argv) {
  const clip = flag(argv, "--clip");
  const out = flag(argv, "--out");
  const insertion = flag(argv, "--insertion") ?? "line12";
  if (!clip || !out) throw new Error("usage: node parity/cli.mjs package --clip A02-01 [--insertion line12|upstream] --out DIR");
  if (!PACKAGE_INSERTIONS.includes(insertion)) throw new Error(`G15 package: unknown insertion ${insertion}`);
  const ledger = loadLedger();
  const [dataset] = await gateClips(ledger, [clip]);
  const protocol = loadLockedProtocol();
  const defaults = protocol.experiment_defaults;
  if (defaults.release !== AMIT_RELEASE || defaults.movement !== `${AMIT_MOVEMENT.approach}:${AMIT_MOVEMENT.exit}`)
    throw new Error(`G15 package: protocol defaults ${defaults.release} ${defaults.movement} differ from ${AMIT_RELEASE}`);
  const offset = insertionOffset(protocol, insertion, clip);
  const prepared = await prepareAmitSignalClip(trajectoryPrefix(dataset, clip), { release: AMIT_RELEASE, movement: AMIT_MOVEMENT,
    ...(insertion === "upstream" && { insertionOffsetM: offset }) });
  const scenario = g15PackageScenario(prepared, { datasetId: dataset.id, insertion, desiredMps: defaults.desired_mps,
    protocolSha256: protocolSha256() });
  mkdirSync(out, { recursive: true });
  const manifest = await writeCorridorPackage(scenario, join(resolve(out), `${clip}-${insertion}`));
  console.log(JSON.stringify({ written: [manifest] }));
}

/** The package offset of protocol.packages.insertion.<insertion>.offset_m, with {clip} resolved (protocol.experiment_value_forms). */
function insertionOffset(protocol, insertion, clip) {
  const offset = resolveRefs(protocol.packages?.insertion?.[insertion]?.offset_m, { clip });
  if (!Number.isFinite(offset)) throw new Error(`G15 package: protocol.packages gives no finite ${insertion} offset for ${clip}`);
  if (insertion === "line12" && offset !== 12) throw new Error(`G15 package: the line12 offset must be today's 12 m, got ${offset}`);
  return offset;
}

/**
 * setback-fit: a thin wrapper over fitSetbackSamples. Every clip is gated for `fit` before any file is read (A02 and the
 * holdouts are refused), each field run must equal its protocol.inputs.field_runs hash, and the output has no clock or
 * output path, so a rerun is byte-identical (pre-flight F7).
 */
async function setbackFitCommand(argv) {
  const dir = flag(argv, "--field");
  const clips = (flag(argv, "--clips") ?? "").split(",").filter(Boolean);
  const out = flag(argv, "--out");
  if (!dir || !clips.length || !out) throw new Error("usage: node parity/cli.mjs setback-fit --field DIR --clips A03-01,... --out FILE");
  const ledger = loadLedger();
  for (const clip of clips) assertUsable(ledger, `amit-${clip}`, "fit");
  for (const clip of clips) await assertVerified(ledger, `amit-${clip}`, "fit");
  const protocol = loadLockedProtocol();
  const fieldRuns = clips.map(clip => {
    const entry = protocol.inputs.field_runs.find(row => row.clip === clip);
    const path = join(resolve(dir), `${clip}.json`);
    if (!entry) throw new Error(`G15 setback fit: ${path} differs from protocol.inputs.field_runs`);
    // The locked bytes, or the Task 15 regeneration of them (locked bytes plus start rows; readLockedFieldRun).
    return { entry, run: readLockedFieldRun(path, entry, clip) };
  });
  const fit = fitSetbackSamples(fieldRuns.map(row => row.run), { ledger, siteOffsetM: setbackSiteOffsets(protocol) });
  const document = { schema: SETBACK_FIT_SCHEMA, protocol_sha256: protocolSha256(),
    command: `node parity/cli.mjs setback-fit --field ${relative(ROOT, resolve(dir)).split("\\").join("/")} --clips ${clips.join(",")}`,
    field_runs: fieldRuns.map(({ entry }) => ({ clip: entry.clip, path: entry.path, sha256: entry.sha256 })), ...fit };
  writeFileSync(out, `${JSON.stringify(document, null, 2)}\n`);
  console.log(JSON.stringify({ written: [out], n_by_type: fit.n_by_type }));
}

/**
 * starts (plan Task 15, input of Task 16's fit): the start rows of each named clip's field run, in clip order then cycle
 * order, each with its clip, step_s, green_start_ns and cycle coverage. Every clip is gated for `fit` (calibration only;
 * development and holdout clips are refused) with its ledger files rehashed before any run is read, and each field run is
 * read through the lock (readLockedFieldRun: protocol.inputs.field_runs bytes plus start rows). The output has no clock.
 * Motorcycles that crossed the stop line on red and wait downstream of it have no start row (research/amit-signal-motion.mjs).
 */
async function startsCommand(argv) {
  const clips = (flag(argv, "--clips") ?? "").split(",").filter(Boolean);
  const out = flag(argv, "--out");
  if (!clips.length || !out) throw new Error("usage: node parity/cli.mjs starts --clips A03-01,... --out FILE");
  const ledger = loadLedger();
  for (const clip of clips) assertUsable(ledger, `amit-${clip}`, "fit");
  for (const clip of clips) await assertVerified(ledger, `amit-${clip}`, "fit");
  const protocol = loadLockedProtocol();
  const rows = clips.flatMap(clip => {
    const entry = protocol.inputs.field_runs.find(row => row.clip === clip);
    if (!entry) throw new Error(`G15 starts: protocol.inputs.field_runs has no ${clip}`);
    const run = readLockedFieldRun(join(ROOT, entry.path), entry, clip);
    return run.cycles.flatMap(cycle => {
      if (!Array.isArray(cycle.starts)) throw new Error(`G15 starts: ${entry.path} predates Task 15 (no start rows); regenerate it with node parity/cli.mjs field`);
      return cycle.starts.map(row => ({ clip, step_s: run.step_ns / 1e9, green_start_ns: cycle.green_start_ns, coverage: cycle.coverage, ...row }));
    });
  });
  writeFileSync(out, `${JSON.stringify(rows, null, 2)}\n`);
  console.log(JSON.stringify({ written: [out], rows: rows.length }));
}

/**
 * jitter (Tasks 15+16 fix round 1, ruling R14 amended): each site's standing-jitter amplitude, the net advance a confirmed
 * onset must exceed. Per start candidate of every red-preceded green of the site's development clips (stopped at pregreen
 * within L of the stop line, research/amit-signal-motion.mjs), the largest backward displacement of the front over spans of
 * at most three intervals in the second up to the pregreen frame; the site's amplitude is the largest such value. A vehicle
 * does not reverse, so backward displacement is position noise only and creep cannot inflate it; three intervals is the
 * span of the 3-interval rule. Every clip is gated for `develop` with its ledger files rehashed; holdouts are never read.
 */
const stoppedAtPregreen = (_trace, _options, agent) => Array.isArray(agent.velocity_mps) && Math.hypot(...agent.velocity_mps) <= 0.5 + 1e-8;

async function jitterCommand(argv) {
  const out = flag(argv, "--out");
  if (!out) throw new Error("usage: node parity/cli.mjs jitter --out FILE");
  const ledger = loadLedger();
  const datasets = await gateClips(ledger, DEVELOP_CLIPS);
  const channelTable = JSON.parse(readFileSync(CHANNELS_PATH, "utf8"));
  const rows = {};
  for (const [index, clip] of DEVELOP_CLIPS.entries()) {
    const site = clip.slice(0, 3);
    // The sample is the fix-round-1 candidate set, stopped (≤ 0.5 m/s) at pregreen: the start rule's own queued test needs J.
    const prepared = await prepareAmitSignalClip(trajectoryPrefix(datasets[index], clip), { release: AMIT_RELEASE, movement: AMIT_MOVEMENT,
      start: { ...startOptions({ count: channelTable[site].count }, clip, { jitterM: 0 }), queued: stoppedAtPregreen } });
    (rows[site] ??= []).push(...prepared.fieldSignalMotion.standing.map(row => ({ clip, ...row })));
  }
  const sites = Object.fromEntries(Object.entries(rows).map(([site, list]) => {
    const measured = list.filter(row => Number.isFinite(row.backward_excursion_m))
      .sort((a, b) => b.backward_excursion_m - a.backward_excursion_m || a.clip.localeCompare(b.clip) || a.green_start_ns - b.green_start_ns);
    if (!measured.length) throw new Error(`G15 jitter: no complete standing window at ${site}`);
    return [site, { jitter_m: measured[0].backward_excursion_m, tag: "[derived]", clips: DEVELOP_CLIPS.filter(clip => clip.startsWith(site)),
      n_windows: measured.length, n_incomplete: list.length - measured.length, median_m: quantile(measured.map(row => row.backward_excursion_m), 0.5),
      largest: measured.slice(0, 3) }];
  }));
  const document = { schema: "g15-standing-jitter-v1", command: "node parity/cli.mjs jitter --out research/fixtures/g15/standing-jitter.json",
    basis: "Tasks 15+16 ruling (R14 amended): a sustained-motion onset is confirmed only when its net advance exceeds the site's standing-jitter amplitude within the 3-interval rule. Amplitude [derived] per site from pre-green standing frames: for each standing vehicle (stopped, <= 0.5 m/s, at pregreen; the queued test of the start rule itself needs J, front within the clip's I3 insertion offset L of the stop line, A:C through track) of every red-preceded green, the largest backward displacement of the front (perpendicular to the stop line) over spans of at most three intervals in the 1 s up to and including the pregreen frame, all frames observed; the site value is the largest over its development clips. Backward displacement is position noise only (vehicles do not reverse), so creep before green cannot inflate it. Field and model runs use the same value (parity/amit-run.mjs startOptions).",
    standing_window_s: 1, span_intervals: 3, sites };
  writeFileSync(out, `${JSON.stringify(document, null, 2)}\n`);
  console.log(JSON.stringify({ written: [out], jitter_m: Object.fromEntries(Object.entries(sites).map(([site, row]) => [site, row.jitter_m])) }));
}

/**
 * pin-starts (ruling I1): sha256 of each locked field run's start rows by cycle (startsSha256), read through the lock
 * projection (readLockedFieldRun without the pin it writes). Every clip is gated for `develop` first.
 */
async function pinStartsCommand(argv) {
  const out = flag(argv, "--out");
  if (!out) throw new Error("usage: node parity/cli.mjs pin-starts --out FILE");
  const ledger = loadLedger();
  const protocol = loadLockedProtocol();
  const clips = protocol.inputs.field_runs.map(row => row.clip);
  await gateClips(ledger, clips);
  const entries = protocol.inputs.field_runs.map(entry => {
    const run = readLockedFieldRun(join(ROOT, entry.path), entry, entry.clip, { pin: null });
    return [entry.clip, startsSha256(run)];
  });
  const document = { schema: "g15-starts-pin-v1", command: "node parity/cli.mjs pin-starts --out research/fixtures/g15/starts-pin.json",
    canonical: "sha256 of canonicalJson (studio/lab/provenance.mjs) of [{ green_start_ns, starts }] over the run's cycles in order (parity/experiment.mjs startsSha256)",
    basis: "Tasks 15+16 ruling I1: the start rows are not covered by protocol.inputs.field_runs (lockedRunBytes strips them); readLockedFieldRun refuses a field run whose start rows differ from this pin",
    clips: Object.fromEntries(entries) };
  writeFileSync(out, `${JSON.stringify(document, null, 2)}\n`);
  console.log(JSON.stringify({ written: [out], clips: document.clips }));
}

const COMMANDS = { field, "channel-rows": channelRowsCommand, starts: startsCommand, jitter: jitterCommand, "pin-starts": pinStartsCommand, probes: probesCommand, delta: deltaCommand, package: packageCommand,
  experiment: experimentCommand, parity: parityCommand, report: reportCommand, "run-job": runJobCommand, "setback-fit": setbackFitCommand };

async function main(argv) {
  const [command, ...rest] = argv;
  if (!COMMANDS[command]) {
    console.error(`usage: node parity/cli.mjs <${Object.keys(COMMANDS).join("|")}> ...`);
    return 2;
  }
  try {
    await COMMANDS[command](rest);
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
