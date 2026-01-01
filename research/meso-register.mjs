#!/usr/bin/env node
// Pre-registration of the N3S train/holdout split (spec §7.2, plan R9). The repo keeps hashes only; the permutation
// itself goes to the ignored data directory.
//   node research/meso-register.mjs           write registration.json and assignment.json (refuses once a day is fetched)
//   node research/meso-register.mjs --check   read-only (ruling F9); exits 1 on any mismatch
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { canonicalJson } from "../studio/lab/provenance.mjs";
import { eligibleDays, mergeCalendars, readDgpaCalendar, registerSplit } from "./meso-calendar.mjs";
import { REPO_ROOT, envPath } from "./meso-references.mjs";

export const FIXTURES = join(REPO_ROOT, "research/fixtures/meso-n3s");
export const DATA_DIR = "data/meso-n3s-24-45";
const CHECKED = ["rules_sha256", "calendar_sources", "eligible_count", "assignment_sha256", "holdout_sha256", "train_sha256"];

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function computeRegistration(fixtures = FIXTURES) {
  const rulesBytes = readFileSync(join(fixtures, "rules.json"));
  const rules = JSON.parse(rulesBytes.toString("utf8"));
  const sources = JSON.parse(readFileSync(join(fixtures, "calendar/sources.json"), "utf8"));
  const calendars = sources.sources.map((source) => {
    const path = join(fixtures, "calendar", source.file);
    const actual = sha256(readFileSync(path));
    if (actual !== source.sha256) throw new Error(`${source.file}: sha256 ${actual} differs from sources.json`);
    return readDgpaCalendar(path, source.encoding);
  });
  const { from, to, break_run_days } = rules.calendar;
  const days = eligibleDays(mergeCalendars(calendars), { from, to, breakRunDays: break_run_days });
  const split = registerSplit(days, { seed: rules.split.seed, holdoutEvery: rules.split.holdout_every });
  const registration = {
    rules_sha256: sha256(rulesBytes),
    calendar_sources: sources.sources.map(({ url, sha256: hash }) => ({ url, sha256: hash })),
    eligible_count: days.length,
    assignment_sha256: split.assignment_sha256,
    holdout_sha256: split.holdout_sha256,
    train_sha256: split.train_sha256,
  };
  return { registration, permutation: split.permutation, rules };
}

// registered_before_commit names HEAD at registration time and is not recomputed.
export function registrationMismatches(stored, computed) {
  return CHECKED.filter((key) => canonicalJson(stored[key]) !== canonicalJson(computed[key]));
}

function main(argv) {
  const check = argv.includes("--check");
  if (argv.some((arg) => arg !== "--check")) throw new Error("usage: meso-register.mjs [--check]");
  const { registration, permutation, rules } = computeRegistration();
  const path = join(FIXTURES, "registration.json");
  if (check) {
    if (!existsSync(path)) throw new Error(`${path} is missing`);
    const mismatches = registrationMismatches(JSON.parse(readFileSync(path, "utf8")), registration);
    if (mismatches.length) {
      console.error(`registration mismatch: ${mismatches.join(", ")}`);
      process.exitCode = 1;
      return;
    }
    console.log(`registration reproduces: eligible_count ${registration.eligible_count}`);
    return;
  }
  const dataDir = envPath(DATA_DIR);
  // A fetched day is a directory named by its date; other entries (the manual under docs/) do not block.
  const present = existsSync(dataDir) ? readdirSync(dataDir).filter((name) => /^\d{8}$/.test(name)) : [];
  if (present.length) throw new Error(`refusing to register: ${dataDir} already holds ${present.length} fetched day(s)`);
  // A re-registration (rules v2, scaled-down Task 10 ruling) may change rules_sha256 only: the split must not move.
  const previous = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
  const moved = previous ? ["calendar_sources", "eligible_count", "assignment_sha256", "holdout_sha256", "train_sha256"].filter((key) => canonicalJson(previous[key]) !== canonicalJson(registration[key])) : [];
  if (moved.length) throw new Error(`refusing to re-register: ${moved.join(", ")} would change`);
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  const superseded = previous && previous.rules_sha256 !== registration.rules_sha256
    ? [...(previous.superseded ?? []), { rules_sha256: previous.rules_sha256, registered_before_commit: previous.registered_before_commit }]
    : previous?.superseded;
  const record = { ...registration, registered_before_commit: head, ...(superseded ? { superseded } : {}) };
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "assignment.json"), `${JSON.stringify({ rules_version: rules.version, ...registration, permutation }, null, 2)}\n`);
  for (const key of ["eligible_count", "assignment_sha256", "holdout_sha256", "train_sha256"]) console.log(`${key} ${registration[key]}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
