import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { comparePedestrianPassages, createPedestrianComparisonObserver, observeRecordedPedestrians, pedestrianScenario } from "./amit-pedestrian-study.mjs";
import { loadA05Crosswalk, loadAmitCrosswalk } from "./amit-a05-crosswalk.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createCrosswalkEncounterObserver } from "./crosswalk-encounter-observer.mjs";
import { readJsonLines } from "./replay.mjs";
import { requireValid } from "./road-map.mjs";
import { readJson } from "./scene-input.mjs";

async function scoreSumo(casePath, directory) {
  const [bytes, summary] = await Promise.all([readFile(casePath), readJson(join(directory, "summary.json"))]);
  const caseHash = createHash("sha256").update(bytes).digest("hex");
  requireValid(summary.case_sha256 === caseHash, "SUMO output must reference the same comparison case");
  const comparison = JSON.parse(bytes);
  requireValid(comparison.schema === "amit-pedestrian-passage-v1", "Expected a pedestrian comparison case");
  const observer = createPedestrianComparisonObserver(comparison);
  for await (const observation of readJsonLines(join(directory, "observations.jsonl"))) observer.observe(observation);
  return { reference: summary, source: comparison.source, sumo: observer.result() };
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    "export-case": { type: "string" }, "export-scene": { type: "string" }, "score-sumo": { type: "boolean" },
    "crosswalk-binding": { type: "string" }, "observe-mixed": { type: "boolean" },
  } });
  if (values["score-sumo"]) {
    requireValid(positionals.length === 2 && !values["export-case"] && !values["export-scene"] &&
      !values["crosswalk-binding"] && !values["observe-mixed"],
      "Usage: node research/amit-pedestrian-cli.mjs --score-sumo CASE.json SUMO_DIRECTORY");
    return scoreSumo(...positionals);
  }
  requireValid(positionals.length === 1,
    "Usage: node research/amit-pedestrian-cli.mjs AMIT/CLIP [--crosswalk-binding FILE] [--observe-mixed] [--export-case FILE] [--export-scene DIRECTORY]");
  const [prefix] = positionals;
  const { recording, geometry, labels } = values["crosswalk-binding"] ?
    await loadAmitCrosswalk(prefix, await readJson(values["crosswalk-binding"])) : await loadA05Crosswalk(prefix);
  const mixed = values["observe-mixed"] ? createCrosswalkEncounterObserver({
    path_m: geometry.crosswalk_path_m, width_m: geometry.crosswalk_width_m,
  }) : null;
  const measured = await observeRecordedPedestrians(recording, geometry, labels, mixed?.observe);
  const report = comparePedestrianPassages(recording, geometry, measured);
  if (values["export-case"]) await writeFile(values["export-case"], JSON.stringify(report.case, null, 2) + "\n", { flag: "wx" });
  if (values["export-scene"]) await writeCorridorPackage(pedestrianScenario(recording, report.case, report.flow), values["export-scene"]);
  const { field_pairs, ...input } = report.case;
  return { ...report, case: input, ...(mixed && { field_mixed: mixed.result() }) };
}

try {
  const report = await main();
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
} catch (error) {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
}
