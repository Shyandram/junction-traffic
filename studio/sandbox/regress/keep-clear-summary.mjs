// keep-clear-summary.mjs <file.jsonl>...
// Per setting, one row for the tuned seeds (1 2 3 5 7 11) and one for the held-out seeds (4 6 8 9 10 12), in the
// columns of the studio/README.md 「斑馬線淨空與行人等候」 table: locks, completions, pedestrian contacts per 100
// completions (vehicle moving | standing), vehicle-seconds at rest on a crosswalk, pedestrian-seconds off the crossing.
// Rows with director fields also show director violations and simultaneous conflicting-release steps (simultaneous_go_steps).
import { readFileSync } from "node:fs";

const TUNED = [1, 2, 3, 5, 7, 11], HELD = [4, 6, 8, 9, 10, 12];
const ORDER = ["default", "user", "heavy15", "heavy30"];
const rows = process.argv.slice(2).flatMap(file => readFileSync(file, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)));
const sum = (list, key) => list.reduce((total, row) => total + (row[key] ?? 0), 0);
const labels = [...new Set(rows.map(row => row.label))].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
for (const label of labels) for (const [name, seeds] of [["tuned", TUNED], ["held-out", HELD]]) {
  const group = rows.filter(row => row.label === label && seeds.includes(row.seed)).sort((a, b) => a.seed - b.seed);
  if (!group.length) continue;
  const done = sum(group, "done");
  const per100 = key => (done ? 100 * sum(group, key) / done : 0).toFixed(2);
  let line = `${label.padEnd(8)} ${name.padEnd(8)} seeds ${group.map(row => row.seed).join(" ")} locks ${group.filter(row => row.lock !== null).length}/${group.length}` +
    ` done ${done} ped/100 moving|standing ${per100("moving")}|${per100("standing")} onCrosswalk-s ${sum(group, "onCrosswalk")} offCrossing-s ${sum(group, "offCrossing")}`;
  if (group.some(row => "director_violations" in row)) {
    // A missing count (null) is shown as n/a, never as 0.
    const missing = group.some(row => !Number.isFinite(row.simultaneous_go_steps));
    line += ` director_violations ${sum(group, "director_violations")} simultaneous_go_steps ${missing ? "n/a" : sum(group, "simultaneous_go_steps")}`;
  }
  console.log(line);
  console.log(`   per seed (lock s/done) ${group.map(row => `${row.seed}:${row.lock === null ? "-" : Math.round(row.lock)}/${row.done}`).join(" ")}`);
  const roots = {};
  for (const row of group) for (const [key, n] of Object.entries(row.roots ?? {})) roots[key] = (roots[key] ?? 0) + n;
  if (Object.keys(roots).length) console.log(`   roots ${JSON.stringify(roots)}`);
}
