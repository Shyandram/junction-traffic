// Holdout-guarded access to fetched N3S days and the train-only sufficiency report (plan Task 10, scaled down).
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

import { canonicalJson } from "../studio/lab/provenance.mjs";
import { buildObservedVdSeries } from "./freeway-vd-study.mjs";
import { parseFreewayVdInventory, parseFreewayVdLive } from "./freeway-vd.mjs";
import { hhmm, samplePlan } from "./meso-data-fetch.mjs";
import { FIXTURES } from "./meso-register.mjs";

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

// Spec §8.1 slowdown (study.json `slowdown`): below 40 km/h for at least 2 consecutive minutes. Targets per mainline
// station: congested_minutes ≥ 50 (five LN-CTM bins of 10 points, spec §4.8 step 5) and onset_days ≥ 5.
export const SLOWDOWN = { speed_below_kph: 40, min_consecutive_minutes: 2 };
export const SUFFICIENCY_TARGETS = { congested_minutes: 50, onset_days: 5 }; // target

export const loadRegistration = (fixtures = FIXTURES) => readJson(join(fixtures, "registration.json"));

// assignment.json lives in the ignored data directory; its permutation must hash to the committed registration.
export function loadAssignment(dataDir, registration = loadRegistration()) {
  const path = join(dataDir, "assignment.json");
  if (!existsSync(path)) throw new Error(`no assignment.json in ${dataDir}: run node research/meso-register.mjs first`);
  const assignment = readJson(path);
  if (!Array.isArray(assignment.permutation) || sha256(canonicalJson(assignment.permutation)) !== registration.assignment_sha256) {
    throw new Error(`assignment.json in ${dataDir} does not match the committed registration (assignment_sha256); rerun node research/meso-register.mjs --check`);
  }
  return assignment;
}

function partitionOf(date, assignment) {
  const entry = assignment.permutation.find((p) => p.date === date);
  if (!entry) throw new Error("not a registered pool day");
  return entry.partition;
}

// purpose: "fit" (calibration), "score" (holdout scoring) or "audit" (structure and provenance only).
export function openMesoDay(date, { purpose, dataDir, registration = loadRegistration() }) {
  if (!["fit", "score", "audit"].includes(purpose)) throw new Error(`openMesoDay: unknown purpose ${purpose}`);
  const partition = partitionOf(date, loadAssignment(dataDir, registration));
  if (purpose === "fit" && partition === "holdout") throw new Error(`holdout day ${date} is closed for fitting`);
  const dayDir = join(dataDir, date);
  const manifest = readJson(join(dayDir, "day.json"));
  if (manifest.partition !== partition) throw new Error(`day.json partition ${manifest.partition} differs from the registration`);
  return { manifest, vdDir: join(dayDir, "vd"), eventsDir: join(dayDir, "events"), m04aPath: join(dayDir, "m04a.csv.gz") };
}

// Dates of fetched days in one partition (and optionally one status), from day.json, checked against the assignment.
export function listDays({ dataDir, partition, status, registration = loadRegistration() }) {
  const assignment = loadAssignment(dataDir, registration);
  return readdirSync(dataDir).filter((name) => /^\d{8}$/.test(name) && existsSync(join(dataDir, name, "day.json")))
    .filter((date) => partitionOf(date, assignment) === partition)
    .filter((date) => status === undefined || readJson(join(dataDir, date, "day.json")).status === status)
    .sort();
}

const gz = (path) => gunzipSync(readFileSync(path)).toString("utf8");

// One opened day's slowdown summary per mainline station (window minutes, DataCollectTime bins).
export function daySlowdown(opened, rules) {
  const { manifest, vdDir } = opened;
  const plan = samplePlan(rules);
  const inventory = parseFreewayVdInventory(gz(join(vdDir, "VD.xml.gz")));
  const files = plan.vd.map((v) => join(vdDir, v.next_day ? "next-day" : "", `VDLive_${v.time}.xml.gz`)).filter((path) => existsSync(path));
  const snapshots = files.map((path) => parseFreewayVdLive(gz(path)));
  const mainline = manifest.detectors.filter((d) => d.role === "mainline");
  const studyId = (d) => (manifest.detectors.filter((x) => x.id === d.id).length > 1 ? `${d.id}@${d.link_id}` : d.id);
  const date = manifest.date;
  const config = {
    start_at: `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${hhmm(plan.from).slice(0, 2)}:${hhmm(plan.from).slice(2)}:00+08:00`,
    timestamp_at: "start", minutes: plan.minutes, slowdown: SLOWDOWN,
    detectors: mainline.map((d) => ({ id: studyId(d), field_detector_id: d.id, field_link_id: d.link_id, role: d.role,
      lanes: Array.from({ length: d.lanes }, (_, k) => ({ id: String(k), field_lane_id: k })) })),
  };
  return buildObservedVdSeries(config, inventory, snapshots).slowdown.detectors;
}

// Train days only: listDays(train, included), each opened for fitting, so a holdout day is never read.
export function sufficiency({ dataDir, rules, registration = loadRegistration() }) {
  const result = {};
  for (const date of listDays({ dataDir, partition: "train", status: "included", registration })) {
    for (const station of daySlowdown(openMesoDay(date, { purpose: "fit", dataDir, registration }), rules)) {
      const row = (result[station.id] ??= { free_minutes: 0, congested_minutes: 0, onset_days: 0, days: 0 });
      row.days++;
      row.congested_minutes += station.low_speed_minutes;
      row.free_minutes += station.comparable_minutes - station.low_speed_minutes;
      if (station.episodes.some((e) => e.onset_observed && e.recovery_observed)) row.onset_days++;
    }
  }
  for (const row of Object.values(result)) {
    row.meets = { congested_minutes: row.congested_minutes >= SUFFICIENCY_TARGETS.congested_minutes, onset_days: row.onset_days >= SUFFICIENCY_TARGETS.onset_days };
  }
  return result;
}
