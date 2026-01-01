import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { parseArgs } from "node:util";

import { importLanelet2 } from "./import-lanelet2.mjs";
import { importOpenDrive } from "./import-opendrive.mjs";

const usage = [
  "Usage:",
  "  node research/import-map-cli.mjs lanelet2 <map.osm> [--origin lat,lon[,elevation_m]] [--derive-lane-changes] [--report]",
  "  node research/import-map-cli.mjs opendrive <map.xodr> [--sample-step metres] [--derive-lane-changes] [--report]",
].join("\n");

function readOrigin(value) {
  if (value === undefined) return undefined;
  const components = value.split(",").map(part => part.trim());
  if (components.length < 2 || components.length > 3 || components.some(part =>
    !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(part) || !Number.isFinite(Number(part)))) {
    throw new Error("Expected --origin lat,lon[,elevation_m]");
  }
  const [lat, lon, elevation_m = 0] = components.map(Number);
  return { lat, lon, elevation_m };
}

async function readSource(path) {
  const file = await open(path, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 96 * 1024 * 1024) throw new Error("Expected an XML map file up to 96 MiB");
    const bytes = await file.readFile();
    let xml;
    try {
      xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (error) {
      throw new Error("Expected a map file with valid UTF-8", { cause: error });
    }
    return { xml, sha256: createHash("sha256").update(bytes).digest("hex") };
  } finally {
    await file.close();
  }
}

try {
  const { positionals, values, tokens } = parseArgs({ allowPositionals: true, tokens: true, options: {
    help: { type: "boolean" }, report: { type: "boolean" }, origin: { type: "string" }, "sample-step": { type: "string" },
    "derive-lane-changes": { type: "boolean" },
  } });
  if (values.help && tokens.length === 1) console.log(usage);
  else {
    const [format, file] = positionals;
    if (values.help || positionals.length !== 2 || !["lanelet2", "opendrive"].includes(format)) throw new Error(usage);
    const optionNames = tokens.filter(token => token.kind === "option").map(token => token.name);
    if (new Set(optionNames).size !== optionNames.length) throw new Error("Duplicate map import option");
    if (format === "opendrive" && values.origin !== undefined) throw new Error("--origin is specific to Lanelet2");
    if (format === "lanelet2" && values["sample-step"] !== undefined) throw new Error("--sample-step is specific to OpenDRIVE");
    const origin = readOrigin(values.origin);
    const step = values["sample-step"] === undefined ? undefined : Number(values["sample-step"]);
    if (step !== undefined && (!Number.isFinite(step) || step <= 0)) throw new Error("Expected a positive --sample-step in metres");
    const { xml, sha256 } = await readSource(file);
    const derive_lane_changes = values["derive-lane-changes"];
    const { map, diagnostics } = format === "lanelet2" ? importLanelet2(xml, { origin, derive_lane_changes }) :
      importOpenDrive(xml, { sample_step_m: step, derive_lane_changes });
    map.import_metadata = { ...map.import_metadata, source_sha256: sha256 };
    if (!values.report) for (const item of diagnostics) console.error(JSON.stringify(item));
    console.log(JSON.stringify(values.report ? { map, diagnostics } : map, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
