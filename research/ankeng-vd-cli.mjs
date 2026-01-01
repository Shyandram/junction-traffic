import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { createAnkengModel, parseAnkengMileMarkers } from "./ankeng-corridor.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { loadFreewayVdStudy } from "./freeway-vd-input.mjs";
import { requireValid } from "./road-map.mjs";
import { readJson } from "./scene-input.mjs";
import { compareAnkengAdmission, compareAnkengDropHold, compareAnkengEsAlignment, compareAnkengFollowing, compareAnkengLaneChangeCommitment, compareAnkengLaneDistribution, compareAnkengMergePolicies, compareAnkengPathConflicts, compareAnkengRampCapacity,
  compareAnkengProtectedHeadway, createAnkengProtectedHeadwayScenario,
  compareAnkengClassHolds, createAnkengClassHoldScenario,
  compareAnkengProtectedMergeRelease, createAnkengProtectedMergeReleaseScenario,
  compareAnkengOutletClearances, createAnkengOutletClearanceScenario,
  compareAnkengStopSafeZipper, createAnkengStopSafeZipperScenario,
  compareAnkengCorridorStopSafe, createAnkengCorridorStopSafeScenario,
  compareAnkengCapacityTransfer, createAnkengCapacityTransferScenario,
  compareAnkengUpstreamLaneDistribution, createAnkengUpstreamLaneDistributionScenario,
  compareAnkengUpstreamBrakingGap, createAnkengUpstreamBrakingGapScenario,
  compareAnkengRampConfluenceRelease, createAnkengRampConfluenceReleaseScenario,
  compareAnkengRampArrivalTiming, createAnkengRampArrivalTimingScenario,
  compareAnkengProtectedZipperTurns, createAnkengProtectedZipperTurnScenario,
  compareAnkengProtectedZipperPacing, createAnkengProtectedZipperPacingScenario,
  compareAnkengQueueTransfers, createAnkengQueueTransferScenario,
  compareAnkengWarmup, createAnkengWarmupScenario,
  compareAnkengCapacityWarmup, createAnkengCapacityWarmupScenario,
  compareAnkengDetectorEntry, createAnkengDetectorEntryScenario,
  compareAnkengTransferChain, compareAnkengVehicleClasses, compareAnkengZipper, createAnkengAdmissionScenario, createAnkengCapacityScenario, createAnkengDropHoldScenario, createAnkengEsAlignmentScenario,
  createAnkengLaneChangeCommitmentScenario, createAnkengLaneDistributionScenario, createAnkengPathConflictScenario, createAnkengTransferChainScenario, createAnkengVehicleClassScenario, createAnkengZipperScenario, createConditionalVdScenario,
  evaluateAnkengRampStudy, runConditionalVdStudy, scoreAnkengSumoBaseline,
  withAnkengApproachFollowing } from "./vd-conditional-trial.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

// research/freeway-vd-study.mjs pairedMetric: paired / field_only / sim_only / neither count detector bins; its
// mae, rmse and bias take the unit of the quantity they sit under (speed_kph, occupancy_pct, volume). A detector
// `volume` is the vehicles counted in one reading (the sum of its class counts, freeway-vd-study.mjs laneReading).
const ANKENG_UNITS = { paired: "count", field_only: "count", sim_only: "count", neither: "count", volume: "count" };

const fixtures = new URL("./fixtures/", import.meta.url);
const path = name => new URL(name, fixtures);
const geometry = "ankeng-vd/field-map-source";
const april14 = "ankeng-vd-holdout-20250414";
const april21 = "ankeng-vd-holdout-20250421";
const sumoFixtures = new Map([["2025-04-14", april14], ["2025-04-21", april21]]);
const pairedStudies = {
  "compare-capacity": { fixture: april14, compare: compareAnkengRampCapacity, scenario: createAnkengCapacityScenario },
  "compare-following": { fixture: april14, compare: compareAnkengFollowing, scenario: createAnkengCapacityScenario },
  "compare-zipper": { fixture: april14, compare: compareAnkengZipper, scenario: createAnkengZipperScenario },
  "compare-admission": { fixture: april21, compare: compareAnkengAdmission, scenario: createAnkengAdmissionScenario },
  "compare-drop-hold": { fixture: april21, compare: compareAnkengDropHold, scenario: createAnkengDropHoldScenario },
  "compare-vehicle-classes": { fixture: april21, compare: compareAnkengVehicleClasses, scenario: createAnkengVehicleClassScenario },
  "compare-es-alignment": { fixture: april21, compare: compareAnkengEsAlignment, scenario: createAnkengEsAlignmentScenario },
  "compare-path-conflicts": { fixture: april21, compare: compareAnkengPathConflicts, scenario: createAnkengPathConflictScenario },
  "compare-protected-headway": { fixture: april21, compare: compareAnkengProtectedHeadway, scenario: createAnkengProtectedHeadwayScenario, twoDays: true },
  "compare-class-holds": { fixture: april21, compare: compareAnkengClassHolds, scenario: createAnkengClassHoldScenario, twoDays: true },
  "compare-protected-release": { fixture: april21, compare: compareAnkengProtectedMergeRelease, scenario: createAnkengProtectedMergeReleaseScenario, twoDays: true },
  "compare-outlet-clearance": { fixture: april21, compare: compareAnkengOutletClearances, scenario: createAnkengOutletClearanceScenario, twoDays: true },
  "compare-stop-safe-zipper": { fixture: april21, compare: compareAnkengStopSafeZipper, scenario: createAnkengStopSafeZipperScenario, twoDays: true },
  "compare-corridor-stop-safe": { fixture: april21, compare: compareAnkengCorridorStopSafe, scenario: createAnkengCorridorStopSafeScenario, twoDays: true },
  "compare-capacity-transfer": { fixture: april21, compare: compareAnkengCapacityTransfer, scenario: createAnkengCapacityTransferScenario, twoDays: true },
  "compare-upstream-lane-distribution": { fixture: april21, compare: compareAnkengUpstreamLaneDistribution,
    scenario: createAnkengUpstreamLaneDistributionScenario, twoDays: true },
  "compare-upstream-braking-gap": { fixture: april21, compare: compareAnkengUpstreamBrakingGap,
    scenario: createAnkengUpstreamBrakingGapScenario, twoDays: true },
  "compare-ramp-confluence-release": { fixture: april21, compare: compareAnkengRampConfluenceRelease, scenario: createAnkengRampConfluenceReleaseScenario, twoDays: true },
  "compare-ramp-arrival-timing": { fixture: april21, compare: compareAnkengRampArrivalTiming, scenario: createAnkengRampArrivalTimingScenario, twoDays: true },
  "compare-zipper-turns": { fixture: april21, compare: compareAnkengProtectedZipperTurns, scenario: createAnkengProtectedZipperTurnScenario, twoDays: true },
  "compare-zipper-pacing": { fixture: april21, compare: compareAnkengProtectedZipperPacing, scenario: createAnkengProtectedZipperPacingScenario, twoDays: true },
  "compare-queue-transfers": { fixture: april21, compare: compareAnkengQueueTransfers, scenario: createAnkengQueueTransferScenario, twoDays: true },
  "compare-warmup": { fixture: april21, compare: compareAnkengWarmup, scenario: createAnkengWarmupScenario, twoDays: true },
  "compare-capacity-warmup": { fixture: april21, compare: compareAnkengCapacityWarmup, scenario: createAnkengCapacityWarmupScenario, twoDays: true },
  "compare-detector-entry": { fixture: april21, compare: compareAnkengDetectorEntry, scenario: createAnkengDetectorEntryScenario, twoDays: true },
  "compare-inward-transfer-chain": { fixture: april21, compare: compareAnkengTransferChain, scenario: createAnkengTransferChainScenario },
  "compare-hypothetical-lane-distribution": { fixture: april21, compare: compareAnkengLaneDistribution, scenario: createAnkengLaneDistributionScenario },
  "compare-lane-change-commitment": { fixture: april21, compare: compareAnkengLaneChangeCommitment, scenario: createAnkengLaneChangeCommitmentScenario },
};
const usage = "Usage: node research/ankeng-vd-cli.mjs [--compare-merge | --with-ramps | " +
  Object.keys(pairedStudies).map(flag => "--" + flag).join(" | ") + "] [--export-holdout NEW_DIRECTORY [--window INDEX]]\n" +
  "       node research/ankeng-vd-cli.mjs --score-sumo REPORT_JSON\n" +
  "Use --evaluation-dir DIRECTORY to supply a three-inlet study.json and its VD.xml and live snapshots.\n" +
  "A paired study export requires --variant\n" +
  "Zipper export variants: exclusive-14, predictive-zipper-14\n" +
  "Admission export variants: exclusive-14, adaptive-entry-14\n" +
  "Drop hold export variants: exclusive-14, geometry-hold-14\n" +
  "Vehicle classes export variants: exclusive-14, heavy-classes-14\n" +
  "ES alignment export variants: legacy-es-14, aligned-es-14\n" +
  "Cross-path conflict export variants: aligned-es-14, cross-path-foes-14\n" +
  "Protected headway accepts --recording-date 2025-04-14|2025-04-21 and exports protected-legacy-14, protected-headway-1s-14, protected-headway-0.5s-14\n" +
  "Class holds accepts the same --recording-date and exports protected-fixed-hold-14, protected-drop-class-hold-14, protected-all-class-holds-14\n" +
  "Protected merge release exports protected-exclusive-14, protected-following-14, protected-zipper-14 for either --recording-date\n" +
  "Outlet clearance exports protected-exclusive-14, protected-short-final-outlet-14 and protected-short-all-outlets-14 for either --recording-date\n" +
  "Stop-safe zipper exports protected-short-final-outlet-14, short-ready-rival-14 and short-stop-safe-14 for either --recording-date\n" +
  "Corridor stop-safe exports short-stop-safe-14, stop-safe-ramp-confluence-14, stop-safe-mainline-connector-14 and stop-safe-all-merges-14\n" +
  "Capacity and transfer exports capacity-fixed-14, capacity-short-14, capacity-transfer-14 and capacity-short-transfer-14 for either --recording-date\n" +
  "Upstream lane distribution exports capacity-fixed-14, upstream-mainline-14 and upstream-mainline-and-ramp-14\n" +
  "Upstream braking gap exports upstream-mainline-and-ramp-14 and upstream-relative-braking-14\n" +
  "Ramp confluence release exports ramp-confluence-exclusive-14 and ramp-confluence-ready-rival-14 for either --recording-date\n" +
  "Ramp arrival timing exports ramp-even-14, ramp-stratified-42-14 and ramp-stratified-137-14 for either --recording-date\n" +
  "Protected zipper turns exports protected-zipper-14 and protected-ready-rival-14 for either --recording-date\n" +
  "Protected zipper pacing exports protected-ready-rival-14 and protected-steady-approach-14 for either --recording-date\n" +
  "Queue transfers exports protected-queue-legacy-14, protected-queue-keep-clear-14 and protected-queue-compact-14 for either --recording-date\n" +
  "Warmup comparison exports warmup-4 and warmup-15 for either --recording-date\n" +
  "Fixed-capacity warmup comparison exports capacity-warmup-4 and capacity-warmup-15\n" +
  "Detector entry exports original-entry and detector-entry for either --recording-date\n" +
  "Protected inward transfer export variants: protected-fixed-14, protected-postdrop-14, protected-full-chain-14\n" +
  "Hypothetical lane distribution export variants: fixed-lanes-14, upstream-2to1-14, downstream-2to1-14\n" +
  "Hypothetical lane change commitment variants: upstream-legacy-14, upstream-progress-14";

async function dataset(directory) {
  return loadFreewayVdStudy(join(directory, "study.json"), join(directory, "VD.xml"), directory);
}

try {
  const { values } = parseArgs({ options: { "export-holdout": { type: "string" }, "compare-merge": { type: "boolean" },
    "with-ramps": { type: "boolean" },
    ...Object.fromEntries(Object.keys(pairedStudies).map(flag => [flag, { type: "boolean" }])),
    "recording-date": { type: "string" }, "evaluation-dir": { type: "string" },
    "score-sumo": { type: "string" }, variant: { type: "string" }, window: { type: "string" }, help: { type: "boolean" },
    ...resultJsonOption } });
  let report;
  if (values.help) console.log(usage);
  else {
    const withRamps = values["with-ramps"] === true;
    const activePairedStudies = Object.keys(pairedStudies).filter(option => values[option] === true);
    const pairedStudy = pairedStudies[activePairedStudies[0]];
    const scoreSumo = values["score-sumo"];
    const compareMerge = values["compare-merge"] === true;
    const output = values["export-holdout"];
    const recordingDate = values["recording-date"];
    const evaluationDirectory = values["evaluation-dir"];
    const includeRamps = withRamps || Boolean(pairedStudy || scoreSumo);
    requireValid([withRamps, compareMerge, scoreSumo !== undefined].filter(Boolean).length + activePairedStudies.length <= 1 &&
      (scoreSumo === undefined || (scoreSumo.trim() !== "" && output === undefined)) &&
      (recordingDate === undefined || (pairedStudy?.twoDays && sumoFixtures.has(recordingDate))) &&
      (evaluationDirectory === undefined || (includeRamps && evaluationDirectory.trim() && recordingDate === undefined)) &&
      (values.window === undefined || (output && /^\d+$/.test(values.window))) &&
      Boolean(pairedStudy && output) === (values.variant !== undefined), usage);
    const sumoReport = scoreSumo ? await readJson(scoreSumo) : null;
    const sumoFixture = sumoFixtures.get(sumoReport?.recording_id);
    requireValid(!scoreSumo || sumoFixture || evaluationDirectory,
      "Expected a SUMO report for the April 14 or April 21 Ankeng benchmark, or --evaluation-dir");
    const heldName = sumoFixture ?? sumoFixtures.get(recordingDate) ?? pairedStudy?.fixture ?? (withRamps ? "ankeng-vd-holdout-20250407" :
      compareMerge ? "ankeng-vd-holdout-20250331" : "ankeng-vd-holdout");
    const [source, rawMarkers, topology, training, held] = await Promise.all([
      readJson(path(`${geometry}/corridor.json`)), readFile(path(`${geometry}/mileage-markers.csv`), "utf8"),
      readJson(path(`${geometry}/osm-topology.json`)), includeRamps ? null : dataset(fileURLToPath(path("ankeng-vd-calibration/"))),
      dataset(evaluationDirectory === undefined ? fileURLToPath(path(`${heldName}/`)) : resolve(evaluationDirectory)),
    ]);
    const model = createAnkengModel(source, parseAnkengMileMarkers(rawMarkers), (training ?? held).inventory, topology, { includeRamps });
    const index = Number(values.window ?? 0);
    if (scoreSumo) {
      console.log(JSON.stringify(report = scoreAnkengSumoBaseline(model, held.field, sumoReport), null, 2));
    } else if (pairedStudy) {
      const { compare, scenario } = pairedStudy;
      if (output) console.log(await writeCorridorPackage(scenario(model, held.field, values.variant, index), output));
      else console.log(JSON.stringify(report = compare(model, held.field), null, 2));
    } else {
      const study = withRamps ? evaluateAnkengRampStudy(model, held.field) :
        compareMerge ? compareAnkengMergePolicies(model, training.field, held.field) : runConditionalVdStudy(model, training.field, held.field);
      if (output) {
        const selection = (study.approach_following ?? study.holdout ?? study).accounting?.[index];
        requireValid(selection, "Requested holdout window does not exist");
        const { start_minute_index, minutes, first_label_utc } = selection;
        const exported = compareMerge ? withAnkengApproachFollowing(model) : model;
        const role = withRamps ? "three-inlet-holdout" : "holdout";
        const scenario = createConditionalVdScenario(exported, held.field, { start_minute_index, minutes, first_label_utc },
          study.selected_min_cruise_mps ?? study.min_cruise_mps, role);
        console.log(await writeCorridorPackage(scenario, output));
      } else console.log(JSON.stringify(report = study, null, 2));
    }
  }
  if (values["result-json"] !== undefined) {
    requireValid(report !== undefined, "--result-json writes a printed report; an exported package has no Ankeng measurement here");
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values, report: () => report, units: ANKENG_UNITS });
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
