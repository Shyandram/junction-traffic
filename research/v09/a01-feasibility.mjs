// v0.9 Task 7 (K-516): structural feasibility of AMIT A01 as part of confirmation round 2. Reads only the four small signal
// timetables of the A01 archive (development role) after the ledger gate (assertUsable + assertVerified, purpose `develop`, which
// rehashes the archive); no trajectory file is opened. A "complete cycle" is the span between two consecutive green onsets of one
// signal column (a column that goes non-green -> green); K-507 asks for at least 5 per scored cell.
//
// Usage: node research/v09/a01-feasibility.mjs [--out FILE]
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

import { LEDGER_PATH, ROOT, assertUsable, assertVerified, loadLedger } from "../../parity/ledger.mjs";

export const MIN_CYCLES = 5; // K-507
export const A01_CLIPS = ["A01-01", "A01-02", "A01-03", "A01-04"];

/** Pure. Parses an AMIT signal timetable (Timestep,Duration,<columns>) into per-column green onsets and cycle statistics. */
export function cycleStructure(text) {
  const [head, ...lines] = text.split(/\r?\n/).filter(line => line.trim() !== "");
  const columns = head.split(",").map(c => c.trim());
  if (columns[0].toLowerCase() !== "timestep" || columns[1].toLowerCase() !== "duration") throw new Error("A01 feasibility: not an AMIT signal timetable");
  const rows = lines.map(line => line.split(",").map(c => c.trim()));
  const result = {};
  for (let index = 2; index < columns.length; index++) {
    const onsets = [];
    let previous = null;
    for (const row of rows) {
      const state = row[index].toLowerCase();
      if (state === "g" && previous !== "g") onsets.push(Number(row[0]));
      if (Number(row[1]) > 0) previous = state; // zero-length rows are phase-boundary markers
    }
    const gaps = onsets.slice(1).map((t, i) => t - onsets[i]);
    result[columns[index]] = { green_onsets: onsets.length, complete_cycles: gaps.length, cycle_s_min: gaps.length ? Math.min(...gaps) : null, cycle_s_max: gaps.length ? Math.max(...gaps) : null };
  }
  const last = rows[rows.length - 1];
  return { columns: columns.slice(2), duration_s: Number(last[0]) + Number(last[1]), by_column: result };
}

export async function a01Feasibility({ root = ROOT, ledger = loadLedger() } = {}) {
  assertUsable(ledger, "amit-A01", "develop");
  await assertVerified(ledger, "amit-A01", "develop", root);
  const row = ledger.datasets.find(d => d.id === "amit-A01");
  const archive = `${root}/${row.files[0].path}`;
  const clips = A01_CLIPS.map(clip => {
    const text = execFileSync("unzip", ["-p", archive, `A01/${clip}_signal.csv`], { encoding: "utf8" });
    const structure = cycleStructure(text);
    const through = Object.fromEntries(Object.entries(structure.by_column).filter(([name]) => name.endsWith("T")));
    const best = Math.max(...Object.values(structure.by_column).map(c => c.complete_cycles));
    const worstThrough = Math.min(...Object.values(through).map(c => c.complete_cycles));
    return { clip, duration_s: structure.duration_s, by_column: structure.by_column, max_complete_cycles: best, min_through_complete_cycles: worstThrough,
      meets_k507: worstThrough >= MIN_CYCLES };
  });
  return { schema: "v09-a01-feasibility-v1", ledger: LEDGER_PATH.replace(`${ROOT}/`, ""), min_cycles: MIN_CYCLES, clips,
    all_clips_meet_k507: clips.every(c => c.meets_k507), total_complete_cycles_through_min: clips.reduce((s, c) => s + c.min_through_complete_cycles, 0) };
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const at = process.argv.indexOf("--out");
  const text = `${JSON.stringify(await a01Feasibility(), null, 1)}\n`;
  if (at > 0) writeFileSync(process.argv[at + 1], text); else process.stdout.write(text);
}
