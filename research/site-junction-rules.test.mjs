// Which imported places get the two junction rules of 2026-12-23, and for which lanes.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { PLACES, placeById } from "../studio/js/places.js";
import { caseInput } from "./site-demand-case.mjs";
import { junctionRules } from "./site-junction-rules.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { selectSite } from "./site-selection.mjs";

const behaviour = async (name, coords, half, drivingSide) => {
  const plan = planSiteScenario(await readFile(`research/fixtures/${name}/osm.json`), selectSite(coords, half).area, { drivingSide, trafficProfile: "peak" });
  return createApproximateSiteScenario(plan, { seed: 42 }).manifest.closed_loop.behaviour;
};

test("Oxford: the short links on both sides of a junction, and the right-hand lane of the two-lane entry first", async () => {
  const { short_link: link, roundabout_entry: entry } = await behaviour("place-oxford-the-plain", "51.7500,-1.2440", 100, "left");
  assert.deepEqual([link.model, link.lane_ids.toSorted()], ["wait-before-first-junction-v1",
    ["osm:1290431097:4:0:backward:0", "osm:1290431097:4:0:forward:0"]], "a lane nothing leads into has no junction to wait before");
  assert.match(link.basis, /rule 176/);
  assert.match(entry.basis, /our reading of Highway Code rule 185/);
  assert.equal(entry.model, "inside-lane-first-v1");
  assert.equal(entry.entries.length, 1);
  assert.match(entry.entries[0].movement_id, /30450403:0:0:forward:0>.*30491240/);
  assert.match(entry.entries[0].priority_movement_ids.join(), /^[^,]*30450403:0:0:forward:1>[^,]*30491240[^,]*$/);
});

test("places without a case carry neither block", async () => {
  for (const [name, coords, half, side] of [["place-a05", "25.006206,121.312167", 150, "right"], ["place-chicago-pilsen", "41.8560622,-87.6612638", 65, "right"]]) {
    assert.deepEqual(Object.keys(await behaviour(name, coords, half, side)), ["yellow_decision", "yield_sight", "full_exit", "follow_in_junction", "yield_approach", "yield_at_crossing"], name);
  }
});

test("of two abreast the one behind makes room at the three places the user named (2026-12-26), nowhere else", async () => {
  assert.deepEqual(PLACES.filter(place => place.abreastTurn).map(place => place.id), ["place-a05", "place-taipei-songjiang", "place-hsinchu-station"]);
  const [{ bytes, area }, place] = [await caseInput("place-a05", "normal"), placeById("place-a05")];
  const plan = planSiteScenario(bytes, area, {}), turn = settings => createApproximateSiteScenario(plan, settings).manifest.closed_loop.abreast_turn;
  assert.deepEqual(turn({ mixPlace: place }), { clearance_m: 0.15, model: "behind-yields-swept-v1" });
  assert.equal(turn({ mixPlace: place, abreastTurn: false }), undefined);
  assert.equal(turn({ mixPlace: placeById("place-cishan") }), undefined);
  assert.equal(turn({}), undefined);
});

test("right-hand traffic: lane 0 is the inside one, and the basis outside Britain and Taiwan is assumed", () => {
  const lane = index => ({ id: `in${index}`, source_segment_id: "s", source_direction: "forward", source_lane_index: index, source_lane_count: 2 });
  const map = { import_metadata: { area: { origin: { lat: 40, lon: -100 } }, driving_side: "right" }, lanes: [lane(0), lane(1)],
    movements: [0, 1].map(index => ({ id: `m${index}`, incoming_lane_id: `in${index}`, outgoing_lane_id: "ring" })),
    yield_rules: [0, 1].map(index => ({ movement_id: `m${index}`, source_osm_roundabout: {} })) };
  const { roundabout_entry: entry } = junctionRules(map, []);
  assert.deepEqual([entry.basis, entry.entries], ["assumed", [{ movement_id: "m1", priority_movement_ids: ["m0"] }]]);
});
