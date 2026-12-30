// Where the time of opening a real place goes: buildPlace (port/place.mjs), a first opening and one from a stored plan.
//   node open-stages.mjs [--runs N] [--traffic LEVEL] [--profile DIR] [PLACE ...]   every place when none is named; one JSON line per opening
//   node open-stages.mjs --summary FILE.cpuprofile [ROWS]        a profile's functions: time of their own, and with what they call
// Every opening is a process of its own. --profile writes a V8 profile of each beside the times (it slows the opening by a few per cent).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { runs: { type: "string", default: "3" }, profile: { type: "string" },
  traffic: { type: "string", default: "normal" }, one: { type: "string" }, summary: { type: "string" } } });

async function open(id) {
  const began = performance.now(); // since the process started
  const { buildPlace } = await import("../place.mjs");
  const parts = { place: id, node_ms: began, modules_ms: performance.now() - began };
  let from = performance.now();
  const { scenarioSha256: sha256 } = buildPlace({ id, traffic: values.traffic }, { mark: part => {
    const now = performance.now();
    parts[`${part}_ms`] = now - from;
    from = now;
  } });
  console.log(JSON.stringify({ ...parts, all_ms: performance.now(),
    peak_mb: process.resourceUsage().maxRSS / 1024, sha256 })); // the most memory this process had resident
}

function summary(path, rows) {
  const { nodes, samples, timeDeltas } = JSON.parse(readFileSync(path, "utf8"));
  const byId = new Map(nodes.map(node => [node.id, node])), parent = new Map(nodes.flatMap(node => (node.children ?? []).map(child => [child, node.id])));
  const own = new Map(), all = new Map();
  const name = ({ callFrame: { functionName, url, lineNumber } }) => `${functionName || "(unnamed)"} ${url.split("/").slice(-2).join("/")}:${lineNumber + 1}`;
  const add = (map, key, ms) => map.set(key, (map.get(key) ?? 0) + ms);
  samples.forEach((id, i) => {
    const ms = timeDeltas[i] / 1000, seen = new Set();
    add(own, name(byId.get(id)), ms);
    for (let at = id; at !== undefined; at = parent.get(at)) seen.add(name(byId.get(at)));
    for (const key of seen) add(all, key, ms);
  });
  for (const [title, map] of [["own", own], ["with callees", all]]) {
    console.log(title);
    for (const [key, ms] of [...map].sort((a, b) => b[1] - a[1]).slice(0, rows)) console.log(`${ms.toFixed(0).padStart(8)} ms  ${key}`);
  }
}

if (values.one) await open(values.one);
else if (values.summary) summary(values.summary, Number(positionals[0] ?? 40));
else {
  const { PLACES } = await import("../../studio/js/places.js");
  const places = positionals.length ? positionals : PLACES.filter(row => row.snapshots.length).map(row => row.id);
  console.log(JSON.stringify({ node: process.version, cpu: cpus()[0].model, cpus: cpus().length }));
  for (let run = 0; run < Number(values.runs); run++) for (const place of places) {
    const plans = mkdtempSync(join(tmpdir(), "junction-open-"));
    try {
      for (const opening of ["first", "second"]) {
        const line = execFileSync(process.execPath, [...(values.profile ? ["--cpu-prof", "--cpu-prof-dir", values.profile, "--cpu-prof-name", `${place}-${opening}.cpuprofile`] : []),
          fileURLToPath(import.meta.url), "--one", place, "--traffic", values.traffic], { env: { ...process.env, JUNCTION_PLAN_CACHE: plans }, maxBuffer: 1 << 26 });
        console.log(JSON.stringify({ opening, run, ...JSON.parse(line) }));
      }
    } finally {
      rmSync(plans, { recursive: true, force: true });
    }
  }
}
