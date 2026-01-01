import { parseArgs } from "node:util";

import { compareAmitParallelThrough } from "./amit-calibration.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { readJson } from "./scene-input.mjs";

const usage = "Usage: node research/amit-parallel-cli.mjs <recording-prefix> [more-prefixes...] --movement A:C --bands FILE --speeds-mps CAR,MOTORCYCLE [--divider-survey FILE] [--motorcycle-crossing-probability P [--crossing-seed N] [--minimum-closing-speed-mps V] [--crossing-commitment keep-clear-v1|compact-keep-clear-v1] [--maximum-lateral-speed-mps V [--pace-lateral-entry]] | --split-outer-motorcycle] [--queue-start-response FILE] [--braking-audit [--leader-headway-s SECONDS]] [--adaptive-entry-audit] [--queue-audit] [--red-entry-behavior FILE] [--yellow-commitment FILE [--yellow-admission-audit]] [--shared-right-exit LEG [--right-turn-speed-training RECORDING_ID [--right-turn-observed-exit] [--right-turn-typed-conflicts]]] [--profile-source ID] [--release ID] [--export-parallel NEW_DIRECTORY]";

try {
  const { positionals, values, tokens } = parseArgs({ allowPositionals: true, tokens: true, options: {
    help: { type: "boolean" }, movement: { type: "string" }, bands: { type: "string" }, "speeds-mps": { type: "string" },
    "profile-source": { type: "string" }, release: { type: "string" }, "export-parallel": { type: "string" },
    "split-outer-motorcycle": { type: "boolean" }, "queue-start-response": { type: "string" },
    "divider-survey": { type: "string" },
    "motorcycle-crossing-probability": { type: "string" }, "crossing-seed": { type: "string" },
    "minimum-closing-speed-mps": { type: "string" },
    "crossing-commitment": { type: "string" },
    "maximum-lateral-speed-mps": { type: "string" },
    "pace-lateral-entry": { type: "boolean" }, "braking-audit": { type: "boolean" }, "leader-headway-s": { type: "string" },
    "adaptive-entry-audit": { type: "boolean" },
    "queue-audit": { type: "boolean" },
    "red-entry-behavior": { type: "string" },
    "yellow-commitment": { type: "string" },
    "yellow-admission-audit": { type: "boolean" },
    "shared-right-exit": { type: "string" },
    "right-turn-speed-training": { type: "string" },
    "right-turn-observed-exit": { type: "boolean" },
    "right-turn-typed-conflicts": { type: "boolean" },
  } });
  if (values.help && tokens.length === 1) console.log(usage);
  else {
    const options = tokens.filter(token => token.kind === "option").map(token => token.name);
    const movement = /^([ABCD]):([ABCD])$/.exec(values.movement ?? "");
    const speedTokens = values["speeds-mps"]?.split(",");
    const crossingProbability = values["motorcycle-crossing-probability"];
    const crossingSeed = values["crossing-seed"];
    const minimumClosingSpeed = values["minimum-closing-speed-mps"];
    const crossingCommitment = values["crossing-commitment"];
    const maximumLateralSpeed = values["maximum-lateral-speed-mps"];
    const headway = values["leader-headway-s"];
    if (values.help || !positionals.length || !movement || !values.bands || speedTokens?.length !== 2 ||
        speedTokens.some(value => !value.trim()) ||
        (crossingProbability !== undefined && (!crossingProbability.trim() || !values["divider-survey"])) ||
        (crossingSeed !== undefined && (!crossingSeed.trim() || crossingProbability === undefined)) ||
        (minimumClosingSpeed !== undefined && (!minimumClosingSpeed.trim() || crossingProbability === undefined)) ||
        (crossingCommitment !== undefined && crossingProbability === undefined) ||
        (maximumLateralSpeed !== undefined && (!maximumLateralSpeed.trim() || crossingCommitment === undefined)) ||
        (values["pace-lateral-entry"] && maximumLateralSpeed === undefined) ||
        new Set(options).size !== options.length) throw new Error(usage);
    const [car, motorcycle] = speedTokens.map(Number);
    const [bandsByRecording, queueStartResponse, dividersByRecording, redEntryBehavior, yellowCommitment] = await Promise.all([readJson(values.bands),
      values["queue-start-response"] === undefined ? undefined : readJson(values["queue-start-response"]),
      values["divider-survey"] === undefined ? undefined : readJson(values["divider-survey"]),
      values["red-entry-behavior"] === undefined ? undefined : readJson(values["red-entry-behavior"]),
      values["yellow-commitment"] === undefined ? undefined : readJson(values["yellow-commitment"])]);
    const { report, firstParallelScenario } = await compareAmitParallelThrough(positionals, {
      release: values.release, movement: { approach: movement[1], exit: movement[2] }, speeds: { car, motorcycle },
      profileSource: values["profile-source"], bandsByRecording, splitOuterMotorcycle: values["split-outer-motorcycle"] === true, queueStartResponse,
      redEntryBehavior, yellowCommitment, yellowAdmissionAudit: values["yellow-admission-audit"] === true,
      sharedRightExit: values["shared-right-exit"],
      rightTurnSpeedTraining: values["right-turn-speed-training"],
      rightTurnObservedExit: values["right-turn-observed-exit"] === true,
      rightTurnTypedConflicts: values["right-turn-typed-conflicts"] === true,
      dividersByRecording, brakingAudit: values["braking-audit"] === true, adaptiveEntryAudit: values["adaptive-entry-audit"] === true,
      queueAudit: values["queue-audit"] === true,
      ...(headway !== undefined && { leaderHeadwayS: Number(headway) }),
      ...(crossingProbability !== undefined && {
        motorcycleCrossing: { willingness_probability: Number(crossingProbability), seed: Number(crossingSeed ?? 37),
          ...(minimumClosingSpeed !== undefined && { minimum_closing_speed_mps: Number(minimumClosingSpeed) }),
          ...(crossingCommitment !== undefined && { commitment_policy: crossingCommitment }),
          ...(maximumLateralSpeed !== undefined && { maximum_lateral_speed_mps: Number(maximumLateralSpeed) }),
          ...(values["pace-lateral-entry"] && { pace_lateral_entry: true }) },
      }),
    });
    if (values["export-parallel"] !== undefined) {
      report.exported_manifest = await writeCorridorPackage(firstParallelScenario, values["export-parallel"]);
    }
    console.log(JSON.stringify(report, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
