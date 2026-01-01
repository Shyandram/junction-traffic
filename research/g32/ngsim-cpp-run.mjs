// G32 v0.3 Task 11: US-101 key-case external check against the C++ core, REPORT ONLY (does not block the release).
// CLI: node research/g32/ngsim-cpp-run.mjs --data-root <checkout that holds .junction-env/data/ngsim-us101> [--out <path>]
// Order of events: (1) settings and adapter must be committed and the CLI binary hash must equal the frozen one;
// (2) Lock B (detector, compare, smoothing, thresholds) is verified; (3) the G32 ledger must allow role external_check for
// score_holdout and the page hashes must match; (4) only then are rows read, from the pages the ledger lists (US-101 only).
// Output: summaries only (groups, counts, W1 numbers). No per-event table is written, nothing about a row is printed.
// Exactly two looks are taken here (OFF = status quo, ON = closed_loop.interaction on with the frozen unfitted priors).
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, loadLocked } from "./acceptance.mjs";
import { assertG32Usable, loadG32Ledger } from "./ledger.mjs";
import { buildTracks, cutInFeatures, detectCutIns, groupsOf, parseRow } from "./ngsim-detector.mjs";
import { compareAll, quantile } from "./ngsim-compare.mjs";
import { streamPageLines } from "./ngsim-probe.mjs";
import { SETTINGS_PATH, indexByVehicle, loadSettings, replayEvent } from "./ngsim-cpp-replay.mjs";
import { verifyLedger } from "../../parity/ledger.mjs";

const ADAPTER_PATH = join(ROOT, "research/g32/ngsim-cpp-replay.mjs");
const RUNNER_REL = "research/g32/ngsim-cpp-run.mjs";
const SETTINGS_REL = "research/g32/ngsim-cpp-run-settings.json";
const ADAPTER_REL = "research/g32/ngsim-cpp-replay.mjs";
const DATASET_ID = "ngsim-us101";
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

export function parseCsvLine(line) {
  if (!line.includes('"')) return line.split(",");
  const fields = [];
  let pos = 0;
  while (true) {
    if (line[pos] === '"') {
      pos++;
      let value = "";
      for (;;) {
        if (pos >= line.length) throw new SyntaxError("malformed CSV record");
        if (line[pos] === '"') { if (line[pos + 1] === '"') { value += '"'; pos += 2; } else { pos++; break; } } else value += line[pos++];
      }
      fields.push(value);
    } else {
      const end = line.indexOf(",", pos);
      fields.push(line.slice(pos, end === -1 ? line.length : end));
      pos = end === -1 ? line.length : end;
    }
    if (pos >= line.length) break;
    if (line[pos] !== ",") throw new SyntaxError("malformed CSV record");
    pos++;
  }
  return fields;
}

const headerMatches = (header, expected) => header.length === expected.length && header.every((h, i) => String(h).trim().toLowerCase() === expected[i].toLowerCase());

/** Yield parsed rows of the ledger's pages (US-101 only), counts-only errors. */
export function* readRows({ pagePaths, cfg, readPage = streamPageLines }) {
  for (let p = 0; p < pagePaths.length; p++) {
    let header = null, n = 0;
    for (const line of readPage(pagePaths[p])) {
      const fields = parseCsvLine(line);
      if (header === null) {
        if (!headerMatches(fields, cfg.select_columns)) throw new Error(`header mismatch on page ${p}`);
        header = fields;
        continue;
      }
      if (fields.length !== header.length) throw new Error(`column count mismatch on page ${p}`);
      const row = parseRow(fields, header, cfg.ft_to_m);
      if (row.location !== "us-101") throw new Error(`non-us-101 row on page ${p}`);
      n++;
      yield row;
    }
    if (header === null || n === 0) throw new Error(`empty page ${p}`);
  }
}

const gitOut = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();

/** Freeze check: the adapter, the settings and this runner are committed and unchanged; returns the freeze record. */
export function freezeRecord() {
  const dirty = gitOut("status", "--porcelain", "--", SETTINGS_REL, ADAPTER_REL, RUNNER_REL);
  if (dirty) throw new Error("freeze check failed: adapter, settings or runner differ from the committed state");
  const commit = gitOut("log", "-1", "--format=%H", "--", SETTINGS_REL, ADAPTER_REL, RUNNER_REL);
  return {
    freeze_commit: commit,
    settings_sha256: sha256(readFileSync(SETTINGS_PATH)),
    adapter_sha256: sha256(readFileSync(ADAPTER_PATH)),
    runner_sha256: sha256(readFileSync(join(ROOT, RUNNER_REL))),
  };
}

const rounded = x => (x === null || x === undefined ? null : Math.round(x * 1e4) / 1e4);
const quantiles = values => (values.length === 0 ? null : { n: values.length, p10: rounded(quantile(values, 0.1)), p50: rounded(quantile(values, 0.5)), p90: rounded(quantile(values, 0.9)) });

/** Aggregate one mode over the replayed events into summary numbers. */
export function summariseMode(items, cfg) {
  const withFeatures = items.map(it => ({ t0_s: it.t0_s, speed: it.speed, obs: it.obs, sim: it.sim ?? {} }));
  const rows = compareAll(withFeatures, cfg).map(r => ({ ...r, point: rounded(r.point), half_width: rounded(r.half_width) }));
  const groups = {};
  for (const it of items) for (const g of groupsOf(it.speed, cfg)) (groups[g] ??= []).push(it);
  const descriptive = {}, contacts = {};
  for (const [g, list] of Object.entries(groups)) {
    descriptive[g] = {};
    for (const q of cfg.compare.quantities) {
      const kept = list.filter(it => Number.isFinite(it.obs?.[q]) && Number.isFinite(it.sim?.[q]));
      descriptive[g][q] = { obs: quantiles(kept.map(it => it.obs[q])), sim: quantiles(kept.map(it => it.sim[q])) };
    }
    const recovered = list.filter(it => it.sim && it.obs);
    descriptive[g].recovered_share = { obs: recovered.length ? rounded(recovered.filter(it => it.obs.recovered).length / recovered.length) : null, sim: recovered.length ? rounded(recovered.filter(it => it.sim.recovered).length / recovered.length) : null };
    contacts[g] = { events: list.length, sim_contact_or_takeover: list.filter(it => it.sim_lost).length };
  }
  const brake = items.filter(it => it.perception);
  const eventTypes = {};
  const bookkeeping = new Set(["spawn", "arrival_requested", "vehicle_physics_motion"]);
  for (const it of items) for (const [k, v] of Object.entries(it.eventTypes ?? {})) if (!bookkeeping.has(k)) eventTypes[k] = (eventTypes[k] ?? 0) + v;
  const ratios = brake.map(it => it.perception.min_speed_ratio_to_cutter).filter(Number.isFinite);
  const firstCap = brake.map(it => it.perception.first_capability_brake_rel_t0_s).filter(Number.isFinite);
  return {
    comparisons: rows,
    descriptive,
    sim_contacts: contacts,
    perception: {
      events: brake.length,
      capability_brake_share: brake.length ? rounded(brake.filter(it => it.perception.capability_brake).length / brake.length) : null,
      first_capability_brake_rel_t0_s: quantiles(firstCap),
      min_speed_ratio_to_cutter: quantiles(ratios),
      share_ratio_below_0_5: ratios.length ? rounded(ratios.filter(x => x < 0.5).length / ratios.length) : null,
      core_event_types_naming_the_follower: eventTypes,
    },
  };
}

export async function run({ dataRoot, outPath, deps = {} }) {
  const settings = deps.settings ?? loadSettings();
  const cli = deps.cli ?? process.env[settings.cli.env_var];
  if (!cli) throw new Error("JUNCTION_CORE_CLI is not set");
  const cliHash = sha256(readFileSync(cli));
  if (!deps.skipCliHash && cliHash !== settings.cli.binary_sha256) throw new Error("the CLI binary differs from the frozen one");
  const freeze = deps.freeze ?? freezeRecord();
  const cfg = (deps.lockLoader ?? (() => loadLocked("B")))();
  const ledger = deps.ledger ?? loadG32Ledger();
  assertG32Usable(DATASET_ID, settings.dataset.ledger_purpose, ledger);
  const verified = await verifyLedger({ ...ledger, datasets: ledger.datasets.filter(d => d.id === DATASET_ID) }, dataRoot);
  if (verified.mismatched.length || verified.missing.length) throw new Error("US-101 page hashes differ from the ledger");
  const dataset = ledger.datasets.find(d => d.id === DATASET_ID);
  const pagePaths = dataset.files.map(f => resolve(dataRoot, f.path));
  const accessed = /Accessed (\d{4}-\d{2}-\d{2})/.exec(dataset.license)?.[1];
  if (!accessed) throw new Error("ledger license missing Accessed date");

  // data is read from here on
  let rowCount = 0;
  const rows = [];
  for (const r of readRows({ pagePaths, cfg, readPage: deps.readPage })) { rows.push(r); rowCount++; }
  let tracks = buildTracks(rows, cfg);
  rows.length = 0;
  const { events, exclusions } = detectCutIns(tracks, cfg);
  const stride = Math.max(1, Math.ceil(events.length / settings.event_cap.max_events));
  const byVehicle = indexByVehicle(tracks);
  const work = deps.workDir ?? join(ROOT, ".verification/ngsim-cpp-work");
  mkdirSync(work, { recursive: true });

  const modes = { off: [], on: [] };
  const excluded = {};
  let considered = 0, replayed = 0;
  for (let i = 0; i < events.length; i += stride) {
    considered++;
    const event = events[i];
    let obs;
    try { obs = cutInFeatures(event, tracks, cfg); } catch { excluded.feature_error = (excluded.feature_error ?? 0) + 1; continue; }
    const res = await replayEvent({ event, tracks, cfg, settings, followerId: `fol-${i}`, workDir: join(work, `e${i}`), byVehicle, cli });
    if (!res.ok) { excluded[res.reason] = (excluded[res.reason] ?? 0) + 1; continue; }
    replayed++;
    for (const mode of ["off", "on"]) {
      const m = res[mode];
      modes[mode].push({ t0_s: event.t0_s, speed: obs.follower_speed_t0_minus_5s_mps, obs, sim: m.sim, sim_lost: m.sim === null,
        perception: m.read.perception, eventTypes: m.read.eventTypes });
    }
  }
  tracks = null;

  const result = {
    schema: "g32-ngsim-us101-cpp-summary-v1",
    status: "report_only",
    attribution: cfg.attribution.replaceAll("{ACCESSED}", accessed),
    freeze: { ...freeze, cli_sha256: cliHash, main_commit: settings.cli.main_commit, seed: settings.seed },
    looks: settings.looks.this_run,
    detection: { rows: rowCount, events_detected: events.length, exclusions },
    replay: { stride, events_considered: considered, events_replayed: replayed, excluded },
    reading_rule: "no_contradiction means inside the noise there is no contradiction; it is not validated. contradiction and record_only are reported as they are.",
    off: summariseMode(modes.off, cfg),
    on: summariseMode(modes.on, cfg),
  };
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const get = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const dataRoot = get("--data-root");
  if (!dataRoot) { process.stderr.write("usage: node research/g32/ngsim-cpp-run.mjs --data-root <dir> [--out <path>]\n"); process.exit(2); }
  try {
    const settings = loadSettings();
    const outPath = resolve(get("--out") ?? join(ROOT, settings.output.path));
    const r = await run({ dataRoot: resolve(dataRoot), outPath });
    process.stdout.write(`${JSON.stringify({ out: outPath, rows: r.detection.rows, events: r.detection.events_detected, replayed: r.replay.events_replayed })}\n`);
  } catch (error) {
    process.stderr.write(`${error?.name ?? "Error"}: ${error?.message ?? "unexpected error"}\n`);
    process.exit(1);
  }
}
