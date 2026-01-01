import { parseArgs } from "node:util";

import { calibrateAmitAcrossSites } from "./amit-calibration.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { readJson } from "./scene-input.mjs";

const usage = "Usage: node research/amit-cross-site-cli.mjs <training-prefix> <holdout-prefix> [additional-holdout-prefix...] --training-movement A:C --holdout-movement B:D [--release ID] [--signal-audit [--queue-start-response FILE] [--signal-stop-setback-m METRES]] [--export-holdout NEW_DIRECTORY]";

function movement(value, option) {
  const match = /^([ABCD]):([ABCD])$/.exec(value ?? "");
  if (!match) throw new Error(`Expected --${option} APPROACH:OPPOSITE_EXIT`);
  return { approach: match[1], exit: match[2] };
}

try {
  const { positionals, values, tokens } = parseArgs({ allowPositionals: true, tokens: true, options: {
    help: { type: "boolean" }, release: { type: "string" }, "training-movement": { type: "string" },
    "holdout-movement": { type: "string" }, "signal-audit": { type: "boolean" },
    "queue-start-response": { type: "string" }, "signal-stop-setback-m": { type: "string" }, "export-holdout": { type: "string" },
  } });
  if (values.help && tokens.length === 1) console.log(usage);
  else {
    const options = tokens.filter(token => token.kind === "option").map(token => token.name);
    if (values.help || positionals.length < 2 || new Set(options).size !== options.length) throw new Error(usage);
    const { report, firstHoldoutScenario } = await calibrateAmitAcrossSites(positionals, { release: values.release,
      signalAudit: values["signal-audit"] === true,
      signalSetback: values["signal-stop-setback-m"] === undefined ? undefined : Number(values["signal-stop-setback-m"]),
      queueStartResponse: values["queue-start-response"] ? await readJson(values["queue-start-response"]) : undefined,
      trainingMovement: movement(values["training-movement"], "training-movement"),
      holdoutMovement: movement(values["holdout-movement"], "holdout-movement") });
    if (values["export-holdout"] !== undefined) {
      report.exported_manifest = await writeCorridorPackage(firstHoldoutScenario, values["export-holdout"]);
    }
    console.log(JSON.stringify(report, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
