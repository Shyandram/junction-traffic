import { buildAmitThroughGeometry } from "./amit-corridor-geometry.mjs";
import { createFilteringObserver } from "./filtering-observer.mjs";
import { ReplayWorld } from "./replay.mjs";
import { requireValid } from "./road-map.mjs";

function prepareObserver(source, { length_m, approach, includeKinematics, returnObservation }) {
  requireValid(Number.isFinite(length_m) && length_m > 0, "Expected a positive AMIT filtering strip length in metres");
  const { map, observation } = buildAmitThroughGeometry(source.map, { approach });
  const end = map.lanes[0].centerline_m.at(-1);
  const [east, north] = observation.stop.direction_xy;
  const [[x1, y1], [x2, y2]] = observation.stop.line_m;
  const width_m = Math.abs((x2 - x1) * north - (y2 - y1) * east);
  const start = [end[0] - length_m * east, end[1] - length_m * north, end[2]];
  const analysis_strip = { centerline_m: [start, end], width_m, length_m, width_source: "transverse-projection-of-stop-line" };
  const { entry_label: entry, exit_label: exit } = observation;
  const detector = createFilteringObserver(analysis_strip, {
    include: agent => agent.source_entry_label === entry && agent.source_exit_label === exit,
    includeKinematics, returnObservation,
  });
  return { entry, exit, analysis_strip, detector, returnObservation };
}

export async function measureAmitFilteringWindows(source, settings) {
  const windows = settings.map(row => prepareObserver(source, row));
  requireValid(windows.length > 0, "Expected at least one filtering observation strip");
  const world = new ReplayWorld();
  const observe = observation => windows.forEach(({ detector }) => detector.observe(observation));
  try {
    observe(await world.reset(source));
    let result;
    do {
      result = await world.step();
      observe(result.observation);
    } while (!result.done);
    return windows.map(({ entry, exit, analysis_strip, detector, returnObservation }) => {
      const measurement = detector.result();
      const outcome_observed_pairs = measurement.passes + measurement.nonpasses;
      return {
        method: "amit-filtering-strip-v1", source: source.manifest.source, entry, exit, analysis_strip,
        duration_seconds: result.observation.time_ns / 1e9,
        ...(returnObservation && { return_observation: returnObservation }),
        outcome_observed_pairs,
        pass_fraction_among_observed_outcomes: outcome_observed_pairs ? measurement.passes / outcome_observed_pairs : null,
        measurement,
      };
    });
  } finally {
    await world.close();
  }
}

export async function measureAmitFiltering(source, length_m) {
  const [report] = await measureAmitFilteringWindows(source, [{ length_m }]);
  return report;
}
