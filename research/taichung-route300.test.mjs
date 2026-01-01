import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compareRoute300, createRoute300Scene, pairRoute300Timetable } from "./taichung-route300.mjs";
import { createLaneNetwork } from "./road-map.mjs";
import { selectSite } from "./site-selection.mjs";

const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/place-taichung-route300/${name}.json`, import.meta.url), "utf8"));
const data = { stops: fixture("stops"), timetable: fixture("timetable"), osm: fixture("osm-axis") };
const area = selectSite("24.15635,120.6610", 245).area;

test("pairs the official route 300 timetable by direction, stop and run despite differing source sequence numbers", () => {
  const result = pairRoute300Timetable(data.stops, data.timetable);
  assert.deepEqual(result.map(direction => direction.stops.map(stop => [stop.citySequence, stop.timetableSequence])),
    [[[31, 16], [33, 17]], [[13, 8], [15, 9]]]);
  assert.deepEqual(result.map(direction => direction.journeys.length), [6, 7]);
  assert.deepEqual(result.map(direction => [...new Set(direction.journeys.map(row => row.scheduledSegmentSeconds))]), [[80], [96]]);
  const reversed = structuredClone(data.timetable);
  const east = reversed.filter(row => row["方向"] === "去程");
  east[0]["站序"] = "18";
  assert.throws(() => pairRoute300Timetable(data.stops, reversed), /station order/i);
});

test("an evidence-bound section carries both directions with bus-only lanes and replays a fixed timetable", () => {
  const result = createRoute300Scene(data, area, "green");
  const { scenario, reference } = result;
  assert.equal(scenario.map.transit_stops.length, 4);
  assert.equal(scenario.arrivals.filter(row => row.type === "bus").length, 13);
  const network = createLaneNetwork(scenario.map);
  for (const trip of scenario.arrivals.filter(row => row.type === "bus")) {
    assert.equal(network.allowsRoute(trip.route_lane_ids, "bus"), true);
    assert.equal(network.allowsRoute(trip.route_lane_ids, "motorcycle"), false);
  }
  assert(reference.stations.every(row => row.snap_distance_m < 20));
  assert.deepEqual(createRoute300Scene(data,
    selectSite("https://www.google.com/maps/search/?api=1&query=24.15635%2C120.6610", 245).area, "green"), result);
  const report = compareRoute300(result);
  assert.equal(report.matched_bus_segments, 13);
  assert.equal(report.footprint_overlap_steps, 0);
  assert.equal(report.journeys.filter(row => row.model_seconds > 0).length, 13);
});

test("a phase-only control change preserves the imported demand, station geometry and scheduled comparator", () => {
  const timed = createRoute300Scene(data, area, "timed");
  const shifted = createRoute300Scene(data, area, "timed-shifted");
  assert.deepEqual(timed.reference, shifted.reference);
  assert.deepEqual(timed.scenario.map, shifted.scenario.map);
  assert.deepEqual(timed.scenario.arrivals, shifted.scenario.arrivals);
  const reports = [timed, shifted].map(compareRoute300);
  assert(reports.every(report => report.matched_bus_segments === 13 && report.completed_trips === 109 &&
    report.footprint_overlap_steps === 0));
  assert.notDeepEqual(reports[0].by_direction, reports[1].by_direction);
});

test("the same eastbound lane-drop probes can merge early or continue through the original junction connector", () => {
  const scene = createRoute300Scene(data, area, "timed");
  const scenarios = ["junction", "early", "temporary-marking"].map(mergeCase =>
    createRoute300Scene(data, area, "timed", { mergeCase }));
  const [junction, early, temporary] = scenarios;
  assert.deepEqual(early.scenario.arrivals, junction.scenario.arrivals);
  assert.deepEqual(temporary.scenario.arrivals, junction.scenario.arrivals);
  assert.deepEqual(early.scenario.signalIntervals, scene.scenario.signalIntervals);
  assert.deepEqual(early.reference.journeys, scene.reference.journeys);

  const baselineReport = compareRoute300(junction);
  const earlyReport = compareRoute300(early);
  const temporaryReport = compareRoute300(temporary);
  const [baselineProbe] = baselineReport.lane_drop.probes;
  const [earlyProbe] = earlyReport.lane_drop.probes;
  const [temporaryProbe, laterProbe] = temporaryReport.lane_drop.probes;
  assert.equal(baselineProbe.transfer_end, null);
  assert.equal(baselineProbe.first_movement, "join-eastbound-fast3-0");
  assert(earlyProbe.transfer_start.source_s_m < earlyProbe.transfer_end.source_s_m);
  assert.equal(earlyProbe.transfer_end.target_lane_id, "eastbound-fast2-0");
  assert.equal(earlyProbe.first_movement, "join-eastbound-fast2-0");
  assert(temporaryProbe.blocked.some(event => event.reason === "temporary_marking"));
  assert.equal(temporaryProbe.transfer_end, null);
  assert.equal(temporaryProbe.first_movement, "join-eastbound-fast3-0");
  assert.equal(laterProbe.transfer_end.target_lane_id, "eastbound-fast2-0");
  for (const report of [baselineReport, earlyReport, temporaryReport]) {
    assert.equal(report.completed_trips, report.requested_trips);
    assert.equal(report.matched_bus_segments, 13);
    assert.deepEqual(report.journeys, baselineReport.journeys);
    assert(report.lane_drop.probes.every(probe => probe.completed_tick !== null));
    assert.equal(report.lane_drop.footprints.overlapping_frames, 0);
    assert.equal(report.lane_drop.footprints.swept_lane_changes.overlapping_intervals, 0);
    assert.equal(report.lane_drop.footprints.swept_lane_changes.inconclusive_intervals, 0);
    assert(report.lane_drop.footprints.swept_actors.intervals_with_selected_actor > 0);
    assert.equal(report.lane_drop.footprints.swept_actors.overlapping_intervals, 0);
    assert.equal(report.lane_drop.footprints.swept_actors.inconclusive_intervals, 0);
  }
  assert(earlyReport.lane_drop.footprints.swept_lane_changes.intervals_with_transfer > 0);
});
