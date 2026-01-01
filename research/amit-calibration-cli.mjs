import { parseArgs } from "node:util";

import { calibrateAmitThrough } from "./amit-calibration.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { readJson } from "./scene-input.mjs";

const usage = "Usage: node research/amit-calibration-cli.mjs <training-prefix> <holdout-prefix> [additional-holdout-prefix...] [--release ID] [--red-entry-behavior FILE] [--yellow-commitment FILE [--yellow-admission-audit]] [--export-holdout new-directory]";

try {
  const { positionals, values, tokens } = parseArgs({ allowPositionals: true, tokens: true, options: {
    help: { type: "boolean" }, release: { type: "string" }, "export-holdout": { type: "string" }, "red-entry-behavior": { type: "string" },
    "yellow-commitment": { type: "string" },
    "yellow-admission-audit": { type: "boolean" },
  } });
  if (values.help && tokens.length === 1) console.log(usage);
  else {
    const options = tokens.filter(token => token.kind === "option").map(token => token.name);
    if (values.help || positionals.length < 2 || new Set(options).size !== options.length) throw new Error(usage);
    const [redEntryBehavior, yellowCommitment] = await Promise.all(["red-entry-behavior", "yellow-commitment"].map(option =>
      values[option] === undefined ? undefined : readJson(values[option])));
    const { report, firstHoldoutScenario } = await calibrateAmitThrough(positionals, { release: values.release, redEntryBehavior, yellowCommitment,
      yellowAdmissionAudit: values["yellow-admission-audit"] === true });
    if (values["export-holdout"] !== undefined) {
      report.exported_manifest = await writeCorridorPackage(firstHoldoutScenario, values["export-holdout"]);
    }
    console.log(JSON.stringify(report, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
