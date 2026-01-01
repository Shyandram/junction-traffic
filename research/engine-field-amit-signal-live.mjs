import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { nativeCore } from "../physics/native-core.js";
import { amitParallelPackageSha256 } from "./amit-calibration.mjs";
import { compareAmitPassages, summarizeAmitPassages, summarizeAmitRequestedPassages } from "./amit-holdout.mjs";
import { createAmitQueueAudit } from "./amit-queue-audit.mjs";
import { compareAmitFirstVehicleTrials, compareAmitSignalAcceptance, measureAmitSignalDischarge } from "./amit-signal-acceptance.mjs";
import { createAmitSignalMotionAudit } from "./amit-signal-motion.mjs";
import { loadCorridorScenario } from "./corridor-world.mjs";
import { createDirectedLineObserver } from "./directed-line-observer.mjs";
import { runFieldBoundary } from "./engine-field-a05-live.mjs";
import { requireValid } from "./road-map.mjs";
import { readJson } from "./scene-input.mjs";

function createSignalObserver({ manifest, signalIntervals, arrivals }) {
  const { step_ns, duration_ticks } = manifest;
  const { monitoring } = manifest.closed_loop.study;
  const detector = createDirectedLineObserver([
    { ...monitoring.upstream, id: "entry", signal_group_id: monitoring.signal_group_id },
    { ...monitoring.stop, id: "stop", signal_group_id: monitoring.signal_group_id },
    { ...monitoring.exit_line, id: "exit" },
  ]);
  const queue = createAmitQueueAudit(monitoring, step_ns, signalIntervals, { trackPending: true });
  const motion = createAmitSignalMotionAudit(monitoring, signalIntervals, step_ns);
  return {
    observe(frame) {
      if (frame.tick > duration_ticks) return;
      detector.observe(frame);
      queue.observe(frame);
      motion.observe(frame);
    },
    result() {
      const records = detector.result();
      const coverage = [{ start_ns: 0, end_ns: duration_ticks * step_ns }];
      return { records, discharge: measureAmitSignalDischarge(records, signalIntervals, step_ns, coverage),
        queue: queue.result(), motion: motion.result(records),
        passages: summarizeAmitPassages(records, step_ns, duration_ticks),
        from_request: summarizeAmitRequestedPassages(records, arrivals, step_ns, duration_ticks) };
    },
  };
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    "endpoint-admission": { type: "boolean" },
    "signal-candidate": { type: "boolean" },
    seed: { type: "string", default: "42" },
  } });
  const seed = Number(values.seed);
  requireValid(positionals.length === 4 && Number.isSafeInteger(seed) && seed >= 0 && seed <= 2147483647,
    "Usage: node research/engine-field-amit-signal-live.mjs MANIFEST FIELD_REPORT SUMO_REPORT OUTPUT [--endpoint-admission] [--signal-candidate] [--seed 42]");
  const [manifest, fieldReport, sumoReport, output] = positionals;
  const [source, fieldRun, standalone] = await Promise.all([
    loadCorridorScenario(manifest), readJson(fieldReport), readJson(sumoReport),
  ]);
  const id = source.manifest.source.recording_id;
  const field = fieldRun.holdouts.find(row => row.recording_id === id);
  const packageHash = amitParallelPackageSha256(source);
  requireValid(field?.signal_audit.package_sha256 === packageHash && standalone.parallel_package_sha256 === packageHash &&
    standalone.recording_id === id && standalone.seed === seed && standalone.sumo.default.loaded === source.arrivals.length &&
    source.manifest.source.derived === "single-through-boundary-demand-v1" && source.map.movements.length === 1,
  "Expected matching AMIT single-through demand, signal schedule, field report, and standalone SUMO seed");
  const response = values["signal-candidate"] ? field.signal_audit.signal_setback_with_response_trial : undefined;
  requireValid(!values["signal-candidate"] || response?.settings && response.signal_stop_setback_m > 0,
    "Expected a recorded signal setback and queue response candidate");
  const configured = { ...source, map: { ...source.map, lanes: source.map.lanes.map(row => ({ width_m: 3.2, ...row })) },
    manifest: { ...source.manifest, closed_loop: { ...source.manifest.closed_loop,
      ...(values["endpoint-admission"] && { admission_occupancy: "end-of-step" }),
      ...(response && { queue_start_response: response.settings, signal_stop_setback_m: response.signal_stop_setback_m }),
    } } };
  const mixed = await runFieldBoundary(configured, output, { createObserver: createSignalObserver, sumoDefaultVehicles: true, seed,
    drainS: 120, drainSignalGroups: [source.manifest.closed_loop.study.monitoring.signal_group_id] });
  const model = mixed.observer.result();
  const hybridSignal = compareAmitSignalAcceptance(field.signal_audit.field, model, source.manifest.step_ns);
  const standaloneSignal = standalone.sumo.default.signal_acceptance;
  const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const report = { recording_id: id, source_package_sha256: packageHash, demand_sha256: hash(source.arrivals),
    signal_schedule_sha256: hash(source.signalIntervals), junction_backend: nativeCore ? "cpp" : "js",
    seed, sumo: mixed.version.name, sumo_departure: "measured-speed",
    admission_occupancy: values["endpoint-admission"] ? "end-of-step" : "swept-step",
    signal_candidate: response ? { signal_stop_setback_m: response.signal_stop_setback_m, queue_start_response: response.settings } : null,
    clock: standalone.clock, transfer: mixed.transfer, measurements: model,
    hybrid_flow_comparison: compareAmitPassages(field.field, model.passages),
    hybrid_signal_acceptance: hybridSignal,
    paired_first_vehicle_improvement: compareAmitFirstVehicleTrials(standaloneSignal, hybridSignal),
    standalone_flow_comparison: standalone.sumo.default.comparison,
    standalone_signal_acceptance: standaloneSignal };
  await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
}

if (import.meta.main) await main();
