import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { compareAmitLearnedSpeed } from "./amit-calibration.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { readJson } from "./scene-input.mjs";

const usage = "Usage: node research/amit-speed-policy-cli.mjs <training-prefix> <holdout-prefix> [more...] --speeds-mps CAR,MOTORCYCLE [--release ID] [--upstream-gates FILE] [--export-holdout NEW_DIR]";

try {
  const { positionals, values, tokens } = parseArgs({ allowPositionals: true, tokens: true, options: {
    help: { type: "boolean" }, "speeds-mps": { type: "string" }, release: { type: "string" },
    "upstream-gates": { type: "string" }, "export-holdout": { type: "string" },
  } });
  if (values.help && tokens.length === 1) console.log(usage);
  else {
    const options = tokens.filter(row => row.kind === "option").map(row => row.name);
    const speeds = values["speeds-mps"]?.split(",").map(Number);
    if (values.help || positionals.length < 2 || speeds?.length !== 2 || new Set(options).size !== options.length) throw new Error(usage);
    const [car, motorcycle] = speeds;
    const destination = values["export-holdout"];
    const { report, firstHoldout } = await compareAmitLearnedSpeed(positionals, { release: values.release, speeds: { car, motorcycle },
      upstreamGates: values["upstream-gates"] === undefined ? undefined : await readJson(values["upstream-gates"]),
      exportHoldout: destination !== undefined });
    if (firstHoldout) {
      report.exported_manifest = await writeCorridorPackage(firstHoldout.scenario, destination);
      report.exported_actions_log = join(destination, "actions.jsonl");
      await writeFile(report.exported_actions_log,
        firstHoldout.actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
    }
    console.log(JSON.stringify(report, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
