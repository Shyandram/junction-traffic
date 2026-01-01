import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { loadCorridorScenario } from "./corridor-world.mjs";
import { auditGeneratedCorridor, generateCorridorScenario, GENERATOR_VERSION, SCENARIO_FAMILIES } from "./scenario-generator.mjs";
import { corridorRunReport } from "./corridor-run-report.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const usage = [
  "Usage: node research/generate-scenario-cli.mjs <family> <new-directory> --seed <integer> [--variant <integer>]",
  "The output directory may also be supplied as --export <new-directory>.",
  "Add --seed-count <count> and/or --variant-count <count> for a validated sweep starting at those coordinates.",
  "Use --rain-fog-sensors to add rain, tunnel fog and range sensors to mountain-parking-surge.",
  `Families: ${SCENARIO_FAMILIES.join(", ")}`,
].join("\n");

function readIndex(value, name) {
  if (!/^\d+$/.test(value ?? "") || !Number.isSafeInteger(Number(value))) {
    throw new Error(`Expected a nonnegative safe integer for --${name}`);
  }
  return Number(value);
}

function readCount(value, start, name) {
  if (value === undefined) return 1;
  const count = readIndex(value, name);
  if (count === 0 || !Number.isSafeInteger(start + (count - 1))) {
    throw new Error(`Expected a positive --${name} with a safe final index`);
  }
  return count;
}

async function exportCase(settings, directory) {
  const item = { generation: { version: GENERATOR_VERSION, ...settings } };
  try {
    const scenario = generateCorridorScenario(settings);
    const { scenario_id, generation } = scenario.manifest;
    Object.assign(item, { scenario_id, generation });
    const path = await writeCorridorPackage(scenario, join(directory, scenario_id));
    item.manifest = `${scenario_id}/manifest.json`;
    return { ...item, ...auditGeneratedCorridor(await loadCorridorScenario(path)) };
  } catch (error) {
    if (error.code || error.cause?.code) throw error;
    return { ...item, status: "rejected", reason: error.message };
  }
}

async function exportBatch({ family, directory, seed, variant, seedCount, variantCount, rainFogSensors }) {
  if (!SCENARIO_FAMILIES.includes(family)) throw new Error("Unknown scenario family");
  const destination = resolve(directory);
  await mkdir(destination).catch(error => {
    if (error.code === "EEXIST") throw new Error(`Scenario batch destination already exists: ${destination}`, { cause: error });
    throw error;
  });
  const cases = [];
  for (let seedOffset = 0; seedOffset < seedCount; seedOffset++) {
    for (let variantOffset = 0; variantOffset < variantCount; variantOffset++) {
      cases.push(await exportCase({ family, seed: seed + seedOffset, variant: variant + variantOffset,
        ...(rainFogSensors && { rainFogSensors }) }, destination));
    }
  }
  const report = {
    version: GENERATOR_VERSION,
    family, seed, variant, seed_count: seedCount, variant_count: variantCount,
    hashes: {
      scenario_sha256: "SHA-256 of the loaded scenario serialized as compact JSON",
      replay_sha256: "SHA-256 of corridor-cli.mjs JSONL output for the exported manifest",
    },
    cases,
  };
  const path = join(destination, "batch.json");
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
  console.log(path);
  const rejected = cases.filter(item => item.status === "rejected").length;
  if (rejected) {
    console.error(`${rejected} of ${cases.length} scenarios rejected. See batch.json for details.`);
    process.exitCode = 1;
  }
}

try {
  const { positionals, values, tokens } = parseArgs({ allowPositionals: true, tokens: true, options: {
    help: { type: "boolean" }, seed: { type: "string" }, variant: { type: "string" }, export: { type: "string" },
    "seed-count": { type: "string" }, "variant-count": { type: "string" }, "rain-fog-sensors": { type: "boolean" }, ...resultJsonOption,
  } });
  if (values.help && tokens.length === 1) console.log(usage);
  else {
    if (values.help || positionals.length !== (values.export === undefined ? 2 : 1)) throw new Error(usage);
    for (const name of ["seed", "variant", "seed-count", "variant-count", "export", "rain-fog-sensors"]) {
      if (tokens.filter(token => token.kind === "option" && token.name === name).length > 1) {
        throw new Error(`Duplicate --${name}`);
      }
    }
    const [family, directory = values.export] = positionals;
    const rainFogSensors = values["rain-fog-sensors"];
    if (rainFogSensors && family !== "mountain-parking-surge") throw new Error("Rain and fog sensors require mountain-parking-surge");
    const seed = readIndex(values.seed, "seed");
    const variant = readIndex(values.variant ?? "0", "variant");
    if (values["seed-count"] === undefined && values["variant-count"] === undefined) {
      const scenario = generateCorridorScenario({ family, seed, variant, rainFogSensors });
      console.log(await writeCorridorPackage(scenario, directory));
      // One generated scene: its result is that scene run the way corridor-cli streams it (seed and variant are inputs).
      await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
        report: () => corridorRunReport({ scenario, actions: scenario.actions ?? null }) });
    } else {
      if (values["result-json"] !== undefined) throw new Error("--result-json describes one scene; omit --seed-count and --variant-count");
      const seedCount = readCount(values["seed-count"], seed, "seed-count");
      const variantCount = readCount(values["variant-count"], variant, "variant-count");
      await exportBatch({ family, directory, seed, variant, seedCount, variantCount, rainFogSensors });
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
