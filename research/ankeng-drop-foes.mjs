import { hasSweptOverlap, sweptAnkengFootprints } from "./ankeng-drop-hold.mjs";
import { corridorVehicleFootprint } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";

const ROUTES = [["ankeng-before-1", "ankeng-after-drop-1"], ["ankeng-before-3", "ankeng-after-drop-2"]];
const BIN_M = 0.125;

function collisionHull(sections, opposingSweeps) {
  const hits = [];
  for (const [index, { route, envelope }] of sections.entries()) {
    function visit(start, end) {
      // Each clipped span sweeps a continuous rectangle, including its endpoints.
      if (!hasSweptOverlap(sweptAnkengFootprints(route, envelope, start, end), opposingSweeps)) return;
      if (end - start <= BIN_M) {
        hits.push({ index, start, end });
        return;
      }
      const middle = (start + end) / 2;
      visit(start, middle);
      visit(middle, end);
    }
    visit(0, route.length);
  }

  // Everything outside the first and last candidate bins was pruned using the
  // entire opposing route, so the hull covers every padded overlap.
  requireValid(hits.length > 0, "Expected a padded overlap at the Ankeng lane drop");
  const first = hits[0];
  const last = hits.at(-1);
  requireValid((first.index > 0 || first.start > 0) &&
    (last.index < sections.length - 1 || last.end < sections[last.index].route.length),
    "Ankeng lane-drop conflict extends to a screened route endpoint");
  const intervals = sections.slice(first.index, last.index + 1).map(({ laneId, route }, offset) => ({
    lane_id: laneId,
    start_s_m: offset === 0 ? first.start : 0,
    end_s_m: first.index + offset === last.index ? last.end : route.length,
  }));

  for (const { laneId, route, envelope } of sections) {
    const interval = intervals.find(row => row.lane_id === laneId);
    const outside = interval ? [[0, interval.start_s_m], [interval.end_s_m, route.length]] : [[0, route.length]];
    for (const [start, end] of outside) {
      if (start === end) continue;
      requireValid(!hasSweptOverlap(sweptAnkengFootprints(route, envelope, start, end), opposingSweeps),
        `Padded Ankeng overlap outside the conflict window on ${laneId}`);
    }
  }
  return { intervals, overlappingBins: hits.length };
}

export function createAnkengDropFoe(map) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const routeFor = compileRoutes(map);
  const paths = ROUTES.map(ids => {
    const [from, to] = ids;
    requireValid(lanes.get(from)?.successors.includes(to) && lanes.has(to),
      `Expected an Ankeng drop path from ${from} to ${to}`);
    const [transition] = routeFor(ids).transitions;
    requireValid(!transition.movementId && transition.entry === transition.exit,
      `Expected a continuous Ankeng drop seam at ${to}`);
    const sections = ids.map(laneId => {
      const types = lanes.get(laneId).allowed_types;
      requireValid(types?.length > 0, `Expected permitted vehicles on ${laneId}`);
      const shapes = new Map(types.map(type => [type, corridorVehicleFootprint(type)]));
      const footprints = [...shapes.values()];
      // A centered rectangle with the largest dimensions contains every allowed footprint.
      const envelope = { length_m: Math.max(...footprints.map(shape => shape.length_m)),
        width_m: Math.max(...footprints.map(shape => shape.width_m)) };
      const route = routeFor([laneId]);
      return { laneId, route, envelope, shapes };
    });
    const sweepsByType = new Map();
    for (const { route, shapes } of sections) {
      for (const [type, shape] of shapes) {
        const previous = sweepsByType.get(type) ?? [];
        sweepsByType.set(type, previous.concat(sweptAnkengFootprints(route, shape)));
      }
    }
    return { sections, sweepsByType, allTypeSweeps: [...sweepsByType.values()].flat(),
      sweeps: sections.flatMap(({ route, envelope }) => sweptAnkengFootprints(route, envelope)) };
  });
  const hulls = paths.map(({ sections }, index) => collisionHull(sections, paths[1 - index].sweeps));
  const participatingTypes = paths.map(({ sweepsByType }, index) => {
    const opposite = paths[1 - index].allTypeSweeps;
    return [...sweepsByType.keys()].filter(type => hasSweptOverlap(sweepsByType.get(type), opposite));
  });
  requireValid(participatingTypes.every(types => types.length > 0), "Expected conflicting vehicle types on both Ankeng drop paths");
  return {
    zone: { id: "ankeng-final-drop-foes", paths: hulls.map(hull => hull.intervals), vehicle_types: participatingTypes },
    diagnostics: {
      method: "Continuous padded oriented rectangle sweeps on both complete lane-drop paths",
      max_bin_length_m: BIN_M,
      no_overlap_outside_windows: true,
      screened_routes: paths.map(({ sections, sweepsByType }, index) => ({
        lane_ids: sections.map(section => section.laneId),
        lane_lengths_m: sections.map(section => section.route.length),
        footprint_envelopes_m: sections.map(section => section.envelope),
        overlapping_bins: hulls[index].overlappingBins,
        excluded_vehicle_types: [...sweepsByType.keys()].filter(type => !participatingTypes[index].includes(type)),
      })),
    },
  };
}
