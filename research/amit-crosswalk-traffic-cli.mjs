import { parseArgs } from "node:util";

import { loadA05Crosswalk } from "./amit-a05-crosswalk.mjs";
import { calibrateA05RightTurn, studyA05CrosswalkTraffic } from "./amit-crosswalk-traffic.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { requireValid } from "./road-map.mjs";
import { readJson } from "./scene-input.mjs";

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { "export-bands": { type: "string" },
    "compare-followers": { type: "boolean" }, "export-followers": { type: "string" },
    "compare-turn-protection": { type: "boolean" }, "export-protected": { type: "string" },
    "compare-adaptive-entry": { type: "boolean" }, "export-adaptive-entry": { type: "string" },
    "compare-leader-braking": { type: "boolean" }, "export-leader-braking": { type: "string" },
    "through-pedestrian-approach-m": { type: "string" }, "through-cruise-speed-factor": { type: "string" },
    "through-leader-headway-s": { type: "string" },
    "straight-cruise-floor-mps": { type: "string" },
    "right-turn-calibration": { type: "string" }, "through-motorcycle-sublanes": { type: "boolean" },
    "through-outer-motorcycle-sublane": { type: "boolean" },
    "export-through-yield": { type: "string" },
    "right-turn-pedestrian-approach-m": { type: "string" }, "export-right-turn-approach": { type: "string" },
    "compare-sublanes": { type: "boolean" }, "export-sublanes": { type: "string" },
    "pedestrian-entry-speed-model": { type: "string" } } });
  const approach = values["right-turn-pedestrian-approach-m"];
  const throughApproach = values["through-pedestrian-approach-m"];
  const calibrationPrefix = values["right-turn-calibration"];
  requireValid(values["export-through-yield"] === undefined || throughApproach !== undefined,
    "--export-through-yield requires --through-pedestrian-approach-m METRES");
  requireValid(calibrationPrefix === undefined || throughApproach !== undefined,
    "--right-turn-calibration requires --through-pedestrian-approach-m METRES");
  requireValid(positionals.length === 1 && (values["export-right-turn-approach"] === undefined || approach !== undefined), [
    "Usage: node research/amit-crosswalk-traffic-cli.mjs A05/A05-04",
    "  [--compare-followers] [--compare-turn-protection] [--compare-adaptive-entry] [--compare-leader-braking] [--compare-sublanes]",
    "  [--export-bands DIRECTORY] [--export-followers DIRECTORY] [--export-protected DIRECTORY] [--export-adaptive-entry DIRECTORY]",
    "  [--export-leader-braking DIRECTORY] [--export-sublanes DIRECTORY]",
    "  [--pedestrian-entry-speed-model A05_PACE_JSON]",
    "  [--right-turn-pedestrian-approach-m METRES [--export-right-turn-approach DIRECTORY]]",
    "  [--through-pedestrian-approach-m METRES [--through-cruise-speed-factor FACTOR] [--through-leader-headway-s SECONDS]",
    "    [--right-turn-calibration A05/A05-01] [--through-motorcycle-sublanes] [--through-outer-motorcycle-sublane]",
    "    [--straight-cruise-floor-mps METRES_PER_SECOND]",
    "    [--export-through-yield DIRECTORY]]",
  ].join("\n"));
  const target = await loadA05Crosswalk(positionals[0]);
  const { recording, geometry, labels, stations } = target;
  const pace = values["pedestrian-entry-speed-model"] && await readJson(values["pedestrian-entry-speed-model"]);
  requireValid(pace === undefined || (pace?.study === "amit-a05-walking-pace-v1" && pace.model),
    "Expected an A05 walking pace calibration report");
  let rightTurnCalibration;
  if (calibrationPrefix !== undefined) {
    const calibration = calibrationPrefix === positionals[0] ? target : await loadA05Crosswalk(calibrationPrefix);
    rightTurnCalibration = await calibrateA05RightTurn(calibration.recording, calibration.geometry, calibration.stations);
  }
  const { report, scenario, followers, protectedScenario, splitScenario, pedestrianApproachScenario, adaptiveEntryScenario, leaderBrakingScenario,
    throughYieldScenario } =
    await studyA05CrosswalkTraffic(recording, geometry, labels, stations,
    { compareFollowers: values["compare-followers"] || Boolean(values["export-followers"]),
      compareTurnProtection: values["compare-turn-protection"] || Boolean(values["export-protected"]),
      compareAdaptiveEntry: values["compare-adaptive-entry"] || Boolean(values["export-adaptive-entry"]),
      compareLeaderBraking: values["compare-leader-braking"] || Boolean(values["export-leader-braking"]),
      throughPedestrianApproachM: throughApproach === undefined ? undefined : Number(throughApproach),
      throughCruiseSpeedFactor: values["through-cruise-speed-factor"] === undefined ? undefined : Number(values["through-cruise-speed-factor"]),
      throughLeaderHeadwayS: values["through-leader-headway-s"] === undefined ? undefined : Number(values["through-leader-headway-s"]),
      straightCruiseFloorMps: values["straight-cruise-floor-mps"] === undefined ? undefined : Number(values["straight-cruise-floor-mps"]),
      rightTurnCalibration,
      pedestrianEntrySpeedModel: pace?.model,
      throughMotorcycleSublanes: values["through-motorcycle-sublanes"],
      outerRoadMarginM: values["through-outer-motorcycle-sublane"] ? target.outerRoadMarginM : undefined,
      compareSublanes: values["compare-sublanes"] || Boolean(values["export-sublanes"]),
      rightTurnPedestrianApproachM: approach === undefined ? undefined : Number(approach) });
  if (values["export-bands"]) report.manifest = await writeCorridorPackage(scenario, values["export-bands"]);
  if (values["export-followers"]) report.followers_manifest = await writeCorridorPackage(followers, values["export-followers"]);
  if (values["export-protected"]) report.protected_manifest = await writeCorridorPackage(protectedScenario, values["export-protected"]);
  if (values["export-adaptive-entry"]) report.adaptive_entry_manifest =
    await writeCorridorPackage(adaptiveEntryScenario, values["export-adaptive-entry"]);
  if (values["export-leader-braking"]) report.leader_braking_manifest =
    await writeCorridorPackage(leaderBrakingScenario, values["export-leader-braking"]);
  if (values["export-through-yield"]) report.through_yield_manifest =
    await writeCorridorPackage(throughYieldScenario, values["export-through-yield"]);
  if (values["export-sublanes"]) report.sublanes_manifest = await writeCorridorPackage(splitScenario, values["export-sublanes"]);
  if (values["export-right-turn-approach"]) report.pedestrian_approach_manifest =
    await writeCorridorPackage(pedestrianApproachScenario, values["export-right-turn-approach"]);
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
