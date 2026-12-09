import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadLedgerV2 } from "../../parity/ledger-v2.mjs";
import { PROTOCOL_V2_DRAFT_PATH, REGISTER_PATH } from "../../parity/protocol-v2.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const text = readFileSync(join(ROOT, REGISTER_PATH), "utf8");
const draft = JSON.parse(readFileSync(PROTOCOL_V2_DRAFT_PATH, "utf8"));
const rows = new Map();
for (const line of text.split("\n")) {
  const cells = line.split(/(?<!\\)\|/).slice(1, -1).map(cell => cell.trim());
  const id = /^(K-5\d\d)\b/.exec(cells[0] ?? "")?.[1];
  if (id && cells.length === 6) rows.set(id, cells);
}

test("v09 register has every row K-500 to K-533 once, with the five content columns filled", () => {
  for (let n = 500; n <= 533; n += 1) {
    const cells = rows.get(`K-${n}`);
    assert.ok(cells, `K-${n} missing`);
    for (const cell of cells.slice(0, 5)) assert.ok(cell.length > 0, `K-${n} has an empty cell`);
  }
  assert.equal(rows.size, 34);
  assert.equal([...text.matchAll(/^\| K-5\d\d\b/gm)].length, 34, "no row appears twice");
  // The cut row keeps its number and says so.
  assert.match(rows.get("K-512").join(" "), /已砍/);
});

test("v09 register: every [assumption] or sourced row names a source type", () => {
  for (const [id, cells] of rows) {
    if (id === "K-512") continue;
    assert.match(cells[3], /\[assumption\]|規格值|repo 既有值|文獻|使用者|審查|`/, `${id} source column`);
  }
});

test("v09 register carries no date of a replacement or contaminated day", () => {
  const ledger = loadLedgerV2();
  // Holdout and contaminated rows carry their day as YYYY-MM-DD or YYYYMMDD at the end of the id (the G10 role rows of T18 have
  // no day unless they are a holdout event, e.g. g10-zhubei-20230614); development and external-check rows are not checked.
  const holdoutish = [...ledger.raw.datasets.filter(row => row.role === "holdout"), ...ledger.raw.alternates, ...ledger.raw.contamination];
  for (const row of holdoutish) {
    const m = /(\d{4})-?(\d{2})-?(\d{2})$/.exec(row.id);
    assert.ok(m, `${row.id} carries its day`);
    for (const date of [`${m[1]}-${m[2]}-${m[3]}`, `${m[1]}${m[2]}${m[3]}`]) assert.equal(text.includes(date), false, date);
  }
});

test("v09 register numbers agree with the protocol v2 draft", () => {
  const row = id => rows.get(id).join(" ");
  assert.match(row("K-503"), /1500/);
  assert.match(row("K-503"), /8 h/);
  assert.match(row("K-503"), /40 × D/);
  assert.equal(draft.budget.max_evaluations_per_restart, 1500);
  assert.equal(draft.budget.hours, 8);
  assert.equal(draft.budget.min_evaluations_per_dimension, 40);
  const fit = row("K-517");
  assert.match(fit, /F = 0\.5/);
  assert.match(fit, /CR = 0\.9/);
  assert.match(fit, /rand\/1\/bin/);
  assert.match(fit, /{42, 43, 44}/);
  assert.match(fit, /權重 1/);
  assert.match(fit, /權重 0\.5/);
  assert.deepEqual(draft.fitting.optimizer, { name: "differential evolution", population_per_dimension: 10, F: 0.5, CR: 0.9, strategy: "rand/1/bin" });
  assert.deepEqual(draft.fitting.stochastic_objective.seeds, [42, 43, 44]);
  assert.deepEqual(draft.fitting.objective_weights, { amit: 1, ankeng: 0.5 });
  assert.match(row("K-519"), /n ≥ 30/);
  assert.match(row("K-519"), /n ≥ 10/);
  assert.deepEqual(draft.fitting.min_cell_n, { two_parameter: 30, location_only: 10, identifiability_upgrade_events: 30 });
  assert.match(row("K-504"), /10,000/);
  assert.match(row("K-501"), /10,000/);
  assert.equal(draft.seeds.bootstrap.draws, 10000);
  assert.match(row("K-500"), /42 到 51/);
  assert.match(row("K-522"), /20 輛/);
  assert.equal(draft.mapping_table.platoon_check.vehicles, 20);
  assert.equal(draft.mapping_table.platoon_check.relative_tolerance, 0.01);
  assert.match(row("K-530"), /9 點/);
  assert.equal(draft.fitting.identifiability.profile_points, 9);
  assert.match(row("K-524"), /7\.5%/);
  assert.match(row("K-526"), /3 個日曆日/);
  assert.equal(draft.budget.heavy_work_cap_calendar_days, 3);
});
