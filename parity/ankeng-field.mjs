// G15 Ankeng field series and δ (spec §8.1 row 安坑, §8.2; 決定紀錄 Q1; plan R3). A day directory is read only after its
// ledger row admits `develop` with verified hashes, and every XML file the VD loader would read is listed in that row.
// Blocks are full 5-minute runs of one series and strata are days; a trailing partial block is never a block.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { loadFreewayVdStudy } from "../research/freeway-vd-input.mjs";
import { ROOT, assertVerified, loadLedger } from "./ledger.mjs";
import { bootstrap, halfWidth } from "./stats.mjs";

/** spec §8.1 row 安坑: 5-minute contiguous blocks (the repo used 3/5/10, docs/engine-field-validation-results.md:1139). */
export const ANKENG_BLOCK_MINUTES = 5;
const MIN_BLOCKS_PER_STRATUM = 2;
const finite = value => typeof value === "number" && Number.isFinite(value);
const toPosix = path => path.split("\\").join("/");

/** The ledger row listing files under `dir`, gated for `develop` with every file rehashed; refuses before any parse. */
export async function gateAnkengDay(ledger, dir, root = ROOT) {
  const rel = toPosix(relative(root, resolve(dir)));
  const rows = ledger.datasets.filter(d => d.files.some(f => toPosix(f.path).startsWith(`${rel}/`)));
  if (!rows.length) throw new Error(`G15 Ankeng: no ledger row lists ${rel}`);
  if (rows.length > 1) throw new Error(`G15 Ankeng: ${rel} is listed by ${rows.map(d => d.id).join(", ")}`);
  const [dataset] = rows;
  await assertVerified(ledger, dataset.id, "develop", root);
  const listed = new Set(dataset.files.map(f => toPosix(f.path)));
  const read = readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isFile() && (/\.xml(?:\.gz)?$/i.test(entry.name) || entry.name === "study.json"));
  for (const entry of read) {
    if (!listed.has(`${rel}/${entry.name}`)) throw new Error(`G15 Ankeng: ${rel}/${entry.name} is not in the ledger row ${dataset.id}; develop not allowed`);
  }
  for (const name of ["study.json", "VD.xml"]) {
    if (!listed.has(`${rel}/${name}`)) throw new Error(`G15 Ankeng: ${dataset.id} lists no ${rel}/${name}`);
  }
  return dataset;
}

/** Station speed as research/freeway-vd-study.mjs stationSpeed: volume-weighted, null when a lane is missing or no vehicle passed. */
function stationSpeed(lanes) {
  if (lanes.some(lane => lane.volume === null || (lane.volume > 0 && lane.speed_kph === null))) return null;
  const volume = lanes.reduce((sum, lane) => sum + lane.volume, 0);
  return volume ? lanes.reduce((sum, lane) => sum + (lane.speed_kph ?? 0) * lane.volume, 0) / volume : null;
}

/** "YYYY-MM-DDTHH:MM..." → day string and minute of day, by string parsing only (no Date). */
function startOf(startAt) {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(startAt ?? "");
  if (!match) throw new Error(`G15 Ankeng: start_at ${startAt} is not an ISO local time`);
  return { day: match[1], start_minute: Number(match[2]) * 60 + Number(match[3]) };
}

/**
 * ankengFieldSeries(studyDir) -> { day, start_minute, minutes, ledger_id, rows: [{ minute_index, station, flow_veh, speed_kph }] }.
 * A station is a study detector; flow_veh sums its lanes and is null when any lane has no volume.
 */
export async function ankengFieldSeries(studyDir, { ledger = loadLedger(), root = ROOT, load = loadFreewayVdStudy } = {}) {
  const dataset = await gateAnkengDay(ledger, studyDir, root);
  const study = await load(join(studyDir, "study.json"), join(studyDir, "VD.xml"), studyDir);
  const { day, start_minute } = startOf(study.config.start_at);
  if (dataset.id !== `ankeng-${day}`) throw new Error(`G15 Ankeng: ${studyDir} starts on ${day} but is listed by ${dataset.id}`);
  const rows = study.field.bins.flatMap(bin => bin.detectors.map(detector => {
    const volumes = detector.lanes.map(lane => lane.volume);
    return { minute_index: bin.minute_index, station: detector.id,
      flow_veh: volumes.every(v => v !== null) ? volumes.reduce((sum, v) => sum + v, 0) : null, speed_kph: stationSpeed(detector.lanes) };
  }));
  return { day, start_minute, minutes: study.config.minutes, ledger_id: dataset.id, source: toPosix(relative(root, resolve(studyDir))), rows };
}

/** Full ANKENG_BLOCK_MINUTES runs [start, end) of a series of `minutes` minutes; a trailing remainder is not a block. */
export function fiveMinuteBlocks(minutes) {
  return Array.from({ length: Math.floor(minutes / ANKENG_BLOCK_MINUTES) }, (_, b) => [b * ANKENG_BLOCK_MINUTES, (b + 1) * ANKENG_BLOCK_MINUTES]);
}

const meanOf = values => (values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null);

function strataOf(series) {
  const strata = new Map();
  const leftover = {};
  const values = new Map();
  series.forEach((one, index) => {
    if (!strata.has(one.day)) { strata.set(one.day, []); leftover[one.day] = 0; }
    const ranges = fiveMinuteBlocks(one.minutes);
    leftover[one.day] += one.minutes - ranges.length * ANKENG_BLOCK_MINUTES;
    ranges.forEach(([from, to], b) => {
      const key = `${index}:${b}`;
      strata.get(one.day).push(key);
      values.set(key, one.rows.filter(row => row.minute_index >= from && row.minute_index < to));
    });
  });
  return { strata, leftover, values };
}

function checkSeries(series) {
  if (!Array.isArray(series) || !series.length) throw new Error("G15 Ankeng: needs at least one day series");
  const byDay = new Map();
  for (const one of series) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(one?.day ?? "") || !Number.isSafeInteger(one.minutes) || !Array.isArray(one.rows))
      throw new Error("G15 Ankeng: a series needs day, minutes and rows");
    if (!byDay.has(one.day)) byDay.set(one.day, []);
    byDay.get(one.day).push(one);
  }
  for (const [day, list] of byDay) {
    const spans = list.map(one => [one.start_minute ?? 0, (one.start_minute ?? 0) + one.minutes]).sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < spans.length; i += 1) if (spans[i][0] < spans[i - 1][1]) throw new Error(`G15 Ankeng: two series of ${day} overlap`);
  }
}

function deltaOf(series, pick, kind, { draws, seed }) {
  const { strata, leftover, values } = strataOf(series);
  const statistic = pairs => meanOf(pairs.flatMap(([, key]) => values.get(key).map(pick).filter(finite)));
  const usable = Object.fromEntries([...strata].map(([day, keys]) => [day, keys.filter(key => values.get(key).map(pick).some(finite)).length]));
  const result = bootstrap(strata, statistic, { draws, seed });
  const row = { kind, unit: kind === "relative_halfwidth" ? "1" : "km/h",
    blocks_by_day: Object.fromEntries([...strata].map(([day, keys]) => [day, keys.length])), usable_by_day: usable,
    leftover_minutes_by_day: leftover, field_point: result.point, draws, seed, null_draws: result.null_draws };
  const insufficient = reason => ({ status: "insufficient_data", value: null, ...row, reason });
  const thin = Object.entries(usable).filter(([, n]) => n < MIN_BLOCKS_PER_STRATUM);
  if (thin.length) return insufficient(thin.map(([day, n]) => `${day} has ${n} usable blocks (< ${MIN_BLOCKS_PER_STRATUM})`).join("; "));
  if (result.null_draws > 0) return insufficient(`${result.null_draws} null draws of ${draws}`);
  const width = halfWidth(result.samples);
  if (kind === "relative_halfwidth") {
    if (!result.point) return insufficient("zero field point: a relative half-width is undefined");
    return { status: "locked", value: width / Math.abs(result.point), ...row };
  }
  return { status: "locked", value: width, ...row };
}

function withPerDay(series, pick, kind, options) {
  const pooled = deltaOf(series, pick, kind, options);
  const days = [...new Set(series.map(one => one.day))].sort();
  const perDay = Object.fromEntries(days.map(day => {
    const one = deltaOf(series.filter(s => s.day === day), pick, kind, options);
    return [day, { status: one.status, value: one.value, field_point: one.field_point, blocks: one.blocks_by_day[day] }];
  }));
  return { ...pooled, per_day: perDay };
}

/**
 * computeAnkengDeltas(series, { draws, seed }) -> { flow_wape, speed_mae_kph }. Flow WAPE δ is the relative half-width of
 * the mean station-minute flow; speed MAE δ is the half-width of the mean station-minute speed. Per-day rows are a
 * diagnostic only (R3), reported beside the day-stratified δ (F6).
 */
export function computeAnkengDeltas(series, { draws = 10000, seed = 42 } = {}) {
  checkSeries(series);
  return {
    flow_wape: withPerDay(series, row => row.flow_veh, "relative_halfwidth", { draws, seed }),
    speed_mae_kph: withPerDay(series, row => row.speed_kph, "halfwidth", { draws, seed }),
  };
}
