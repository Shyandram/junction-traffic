#!/usr/bin/env node
// N3S data batch (plan Task 10, scaled down by the ruling of 2026-11-26).
//   node research/meso-data-cli.mjs fetch [--data-dir D] [--max-days N]
//   node research/meso-data-cli.mjs status [--data-dir D]
//   node research/meso-data-cli.mjs sufficiency [--data-dir D]
// fetch walks the registered permutation in order (no reselection), admits one pool day at a time through the guard's
// allow path, and stops at the quotas (rules.batch.quotas, included days), at the end of the permutation, or at the
// request cap (rules.batch.request_cap, 7 days at 41 s). It is resumable: a finished day is never fetched again, and
// every request is appended to <D>/requests.jsonl so the cap holds across runs. Output never prints a date.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { listDays, loadAssignment, loadRegistration, sufficiency, SUFFICIENCY_TARGETS } from "./meso-data-days.mjs";
import { createFetcher, createRegisteredWalk, dayFinished, fetchDay } from "./meso-data-fetch.mjs";
import { fetchM04A } from "./meso-data-m04a.mjs";
import { DATA_DIR, FIXTURES, computeRegistration, registrationMismatches } from "./meso-register.mjs";
import { REPO_ROOT, envPath } from "./meso-references.mjs";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
export const EARLY_CHECK = { screened_days: 10, max_excluded: 5 }; // assumed (plan Task 10); ruling B: screened days only

class BudgetExhausted extends Error {}
const isBudget = (error) => error instanceof BudgetExhausted;

// Reason categories for progress and status lines (never the date or an event id).
export function reasonCategory(manifest) {
  if (manifest.status === "included") return "included";
  const first = manifest.reasons[0] ?? "";
  if (first.startsWith("unscreened")) return "unscreened";
  if (first.startsWith("blocking event")) return "blocking event";
  if (first === "VD inventory missing") return "VD inventory missing";
  return "VD quality";
}

const isScreened = (manifest) => reasonCategory(manifest) !== "unscreened";
// The corridor has 4 N3 S gantries in 24–45 (ETag.xml 2026-11-25; 2025 days carry 03F0394S for 03F0385S).
export const M04A_MIN_GANTRIES = 4;

// The fetch loop. `fetchImpl` and `minIntervalMs` are for tests only (createFetcher refuses < 41 s on the network).
export async function runFetch({ dataDir, rules, registration = loadRegistration(), fetchImpl, minIntervalMs, maxDays = Infinity, etagXml, log = console.log }) {
  const { permutation } = loadAssignment(dataDir, registration);
  const quotas = rules.batch.quotas;
  const cap = rules.batch.request_cap;
  const requestsPath = join(dataDir, "requests.jsonl");
  let used = existsSync(requestsPath) ? readFileSync(requestsPath, "utf8").split("\n").filter(Boolean).length : 0;
  let newFiles = 0;
  // Counted per HTTP attempt; the cap is checked before the attempt, so the log never exceeds it.
  const onRequest = (url) => {
    if (used >= cap) throw new BudgetExhausted("budget exhausted");
    used++;
    appendFileSync(requestsPath, `${JSON.stringify({ url, n: used, at: new Date().toISOString() })}\n`); // fetch log, not simulation
  };
  const base = createFetcher({ ...(fetchImpl ? { fetchImpl } : {}), ...(minIntervalMs === undefined ? {} : { minIntervalMs }), onRequest });
  const fetcher = {
    async get(url, options) {
      const response = await base.get(url, options);
      if (response.status === 200) newFiles++;
      return response;
    },
  };
  const included = { train: 0, holdout: 0 };
  const screened = []; // manifests of screened days in permutation order (ruling B)
  const counts = () => `train ${included.train}/${quotas.train}, holdout ${included.holdout}/${quotas.holdout}`;
  const quotasMet = () => included.train >= quotas.train && included.holdout >= quotas.holdout;
  let attempted = 0;
  const walk = createRegisteredWalk({ dataDir, quotas });
  const finish = (label) => { log(`${label}: ${counts()}; requests ${used}/${cap}; ${newFiles} new files`); return 0; };
  for (const [index, { date, partition }] of permutation.entries()) {
    if (quotasMet()) return finish("quotas met");
    if (included[partition] >= quotas[partition]) continue;
    const dayDir = join(dataDir, date);
    let manifest = existsSync(join(dayDir, "day.json")) ? readJson(join(dayDir, "day.json")) : null;
    if (!dayFinished(dayDir)) {
      if (attempted >= maxDays) return finish(`stopped after ${attempted} day(s) (--max-days)`);
      attempted++;
      const before = newFiles;
      const revoke = walk.admit(date);
      let m04a = null;
      try {
        manifest = await fetchDay(date, { fetcher, dataDir, corridor: rules.corridor, rules, partition });
        if (manifest.status === "included") m04a = await fetchM04A(date, { fetcher, dataDir, corridor: rules.corridor, rules, etagXml });
      } catch (error) {
        if (isBudget(error)) return finish("budget exhausted");
        throw error;
      } finally {
        revoke();
      }
      const m04aPart = m04a ? `; M04A rows ${m04a.rows_kept}, gantries ${m04a.gantries.length}` : "";
      log(`day ${index + 1} ${partition}: ${reasonCategory(manifest)} (${newFiles - before} new files, requests ${used}/${cap}${m04aPart})`);
      if (m04a && m04a.rows_kept === 0) log(`warning: day ${index + 1} is included but has 0 M04A rows`);
      else if (m04a && m04a.gantries.length < M04A_MIN_GANTRIES) log(`warning: day ${index + 1} has ${m04a.gantries.length} M04A gantries (< ${M04A_MIN_GANTRIES})`);
    }
    if (manifest.status === "included") included[partition]++;
    if (isScreened(manifest)) {
      screened.push(manifest);
      if (screened.length === EARLY_CHECK.screened_days) {
        const excluded = screened.filter((m) => m.status !== "included").length;
        if (excluded > EARLY_CHECK.max_excluded) {
          log(`exclusion rate ${excluded}/${EARLY_CHECK.screened_days}: quotas likely unreachable; review rules before continuing`);
          return 3;
        }
      }
    }
  }
  return finish(quotasMet() ? "quotas met" : "calendar exhausted");
}

export function statusLines({ dataDir, registration = loadRegistration() }) {
  const lines = [];
  for (const partition of ["train", "holdout"]) {
    const byReason = {};
    for (const date of listDays({ dataDir, partition, registration })) {
      const category = reasonCategory(readJson(join(dataDir, date, "day.json")));
      byReason[category] = (byReason[category] ?? 0) + 1;
    }
    lines.push(`${partition}: ${Object.entries(byReason).sort().map(([k, v]) => `${k} ${v}`).join(", ") || "no days"}`);
  }
  const requestsPath = join(dataDir, "requests.jsonl");
  lines.push(`requests ${existsSync(requestsPath) ? readFileSync(requestsPath, "utf8").split("\n").filter(Boolean).length : 0}`);
  return lines;
}

// The registered rules must be committed: registration.json reproduces and neither file differs from HEAD.
export function assertCommittedRegistration(fixtures = FIXTURES) {
  const stored = readJson(join(fixtures, "registration.json"));
  const mismatches = registrationMismatches(stored, computeRegistration(fixtures).registration);
  if (mismatches.length) throw new Error(`registration mismatch (${mismatches.join(", ")}): run node research/meso-register.mjs --check`);
  const files = ["research/fixtures/meso-n3s/rules.json", "research/fixtures/meso-n3s/registration.json"];
  const dirty = execFileSync("git", ["status", "--porcelain", "--", ...files], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  const committed = execFileSync("git", ["log", "-1", "--format=%H", "--", files[1]], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  if (dirty || !committed) throw new Error("rules.json or registration.json is not committed: commit the meso-register output before fetching");
}

async function main(argv) {
  const [command, ...rest] = argv;
  const flag = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
  const dataDir = flag("--data-dir") ?? envPath(DATA_DIR);
  const rules = readJson(join(FIXTURES, "rules.json"));
  if (command === "fetch") {
    loadAssignment(dataDir);
    assertCommittedRegistration();
    mkdirSync(dataDir, { recursive: true });
    const maxDays = flag("--max-days") === undefined ? Infinity : Number(flag("--max-days"));
    if (!(maxDays >= 1)) throw new Error("--max-days needs a positive number");
    const etagXml = readFileSync(join(FIXTURES, "sample/m04a/ETag.xml"), "utf8");
    return runFetch({ dataDir, rules, maxDays, etagXml });
  }
  if (command === "status") { for (const line of statusLines({ dataDir })) console.log(line); return 0; }
  if (command === "sufficiency") {
    const table = sufficiency({ dataDir, rules });
    console.log(`station\tdays\tfree_minutes\tcongested_minutes (≥ ${SUFFICIENCY_TARGETS.congested_minutes})\tonset_days (≥ ${SUFFICIENCY_TARGETS.onset_days})`);
    for (const [id, row] of Object.entries(table)) {
      console.log(`${id}\t${row.days}\t${row.free_minutes}\t${row.congested_minutes}${row.meets.congested_minutes ? "" : " (miss)"}\t${row.onset_days}${row.meets.onset_days ? "" : " (miss)"}`);
    }
    return 0;
  }
  console.error("usage: meso-data-cli.mjs fetch|status|sufficiency [--data-dir D] [--max-days N]");
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
