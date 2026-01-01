import assert from "node:assert/strict";
import test from "node:test";
import { loadCorridorClassCounts, prepareMixedYingcai, runMixedYingcai } from "./yingcai-mixed-traffic.mjs";
import { prepareGreenDischarge } from "./yingcai-green-discharge.mjs";
import { createLaneNetwork } from "./road-map.mjs";
import { loadYingcaiInputs } from "./yingcai-turn-demand.mjs";

const data = await loadYingcaiInputs(), fleet = await loadCorridorClassCounts();

function unitsBy(values, key) {
  const grouped = new Map();
  for (const row of values) grouped.set(key(row), (grouped.get(key(row)) ?? 0) + (row.type === "motorcycle" ? 1 : 2));
  return grouped;
}

test("preserves exact PCU per movement and lane pair and uses motorcycles only on eligible routes", () => {
  for (const period of ["am", "pm"]) {
    const baseline = prepareGreenDischarge(data, period, "geometric-clearance");
    for (const station of ["tai12-1", "tai12-2"]) {
      const input = prepareMixedYingcai(data, fleet, period, station);
      assert.deepEqual(prepareMixedYingcai(data, fleet, period, station), input);
      const { scenario } = input;
      const network = createLaneNetwork(scenario.map);
      assert.deepEqual(scenario.signalIntervals, baseline.scenario.signalIntervals);
      for (const key of [row => row.id.split("#")[0], row => row.route_lane_ids.join(">")]) {
        assert.deepEqual(unitsBy(scenario.arrivals, key), unitsBy(baseline.scenario.arrivals, key));
      }
      assert.equal(new Set(scenario.arrivals.map(row => row.id)).size, scenario.arrivals.length);
      assert(scenario.arrivals.length > baseline.scenario.arrivals.length);
      assert(scenario.arrivals.every(row => row.tick >= 1 && row.tick < 36000 && network.allowsRoute(row.route_lane_ids, row.type)));
      assert(scenario.arrivals.filter(row => row.type === "motorcycle").every(row => row.start_lane_id.includes("-slow:") &&
        !row.route_lane_ids.some(id => id.includes("-fast:"))));
      for (const [group, direction] of [["a-", "westbound"], ["c-", "eastbound"]]) {
        const subset = scenario.arrivals.filter(row => row.start_lane_id.startsWith(group));
        const fraction = subset.filter(row => row.type === "motorcycle").length / subset.length;
        const source = fleet.stations[station][direction];
        assert(Math.abs(fraction - source.motorcycle / (source.motorcycle + source.light_vehicle)) < 0.001);
      }
    }
  }
});

test("refuses infeasible motorcycle shares and a missing fast-lane exclusion", () => {
  const overloaded = structuredClone(fleet);
  overloaded.stations["tai12-1"].westbound.motorcycle *= 10;
  assert.throws(() => prepareMixedYingcai(data, overloaded, "am", "tai12-1"), /exceeds eligible C01 PCU/);
  const changed = structuredClone(data);
  const fast = changed.osm.elements.find(row => row.type === "way" && row.id === 271086447);
  delete fast.tags.motorcycle;
  assert.throws(() => prepareMixedYingcai(changed, fleet, "am", "tai12-1"), /motorcycle access evidence/);
  const missingRequest = prepareMixedYingcai(data, fleet, "am", "tai12-1");
  missingRequest.scenario.arrivals.pop();
  assert.throws(() => runMixedYingcai(missingRequest), /PCU differs from survey/);
});

test("keeps vehicle and PCU ledgers separate through the full mixed replay", { timeout: 120_000 }, () => {
  const input = prepareMixedYingcai(data, fleet, "am", "tai12-1");
  const result = runMixedYingcai(input);
  assert.equal(result.requested_pcu, 5957);
  assert.equal(result.requested_vehicles, input.scenario.arrivals.length);
  const { requested_pcu, crossed_during_window_pcu, crossed_after_window_pcu, not_crossed_at_end_pcu } = result;
  assert.equal(requested_pcu, crossed_during_window_pcu + crossed_after_window_pcu + not_crossed_at_end_pcu);
  assert(result.by_type.motorcycle.crossed_during_window > 0 && result.by_type.car.crossed_during_window > 0);
  assert.equal(result.footprints.overlapping_frames, 0);
  assert.equal(result.footprints.swept_actors.overlapping_intervals, 0);
});
