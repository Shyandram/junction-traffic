// The two junction rules the user approved 2026-12-23 (docs/scenario-step-v0.md), as closed_loop.behaviour blocks of an imported place: each
// only where the place has a case for it, so other places keep their packages.
import { signalTimingFor } from "../studio/js/country-coarse.js";
import { countryData } from "../studio/js/countries/index.js";

export function junctionRules(map, diagnostics) {
  const { country } = signalTimingFor(map.import_metadata.area.origin);
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const out = {};
  // Lane ends the importer found no clear place to wait at, on lanes that lead from one junction to the next.
  const fed = new Set(map.movements.map(movement => movement.outgoing_lane_id)), leads = new Set(map.movements.map(movement => movement.incoming_lane_id));
  const links = diagnostics.filter(row => row.code === "stop_position_not_clear").flatMap(row => row.lane_ids).filter(id => fed.has(id) && leads.has(id));
  if (links.length) out.short_link = { model: "wait-before-first-junction-v1", basis: countryData(country).basis.shortLink ?? "assumed", lane_ids: links };
  // Lanes of one road that enter the same circulating lane. Lane 0 is the one by the road's middle where traffic keeps right, the last one
  // where it keeps left: the side the centre island is on.
  const inside = lane => map.import_metadata.driving_side === "left" ? lane.source_lane_count - 1 - lane.source_lane_index : lane.source_lane_index;
  const movements = new Map(map.movements.map(movement => [movement.id, movement]));
  const entering = (map.yield_rules ?? []).filter(rule => rule.source_osm_roundabout).map(rule => {
    const movement = movements.get(rule.movement_id), lane = lanes.get(movement.incoming_lane_id);
    return { id: movement.id, lane, to: movement.outgoing_lane_id };
  });
  const entries = [...Map.groupBy(entering, row => `${row.to} ${row.lane.source_segment_id} ${row.lane.source_direction}`).values()]
    .flatMap(rows => rows.map(row => ({ movement_id: row.id,
      priority_movement_ids: rows.filter(other => inside(other.lane) < inside(row.lane)).map(other => other.id) })))
    .filter(row => row.priority_movement_ids.length);
  if (entries.length) out.roundabout_entry = { model: "inside-lane-first-v1", basis: countryData(country).basis.insideFirst ?? "assumed", entries };
  return out;
}
