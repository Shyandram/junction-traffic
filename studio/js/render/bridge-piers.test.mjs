import assert from "node:assert/strict";
import test from "node:test";
import { readSiteSnapshot, planSiteScenario } from "../../../research/site-scenario.mjs";
import { selectSite } from "../../../research/site-selection.mjs";
import { buildScenery, originOf } from "../scenery/osm-scenery.js";
import { FOOT_M, planPiers } from "./bridge-piers.js";
import { nearestStation } from "./geometry.js";
import { buildScene } from "./scene-builder.js";

const deck = (id, y) => ({ id, center: [[0, y, 7], [120, y, 7]], width: 3.5 });
const roadAt = (x0, x1) => x => x > x0 && x < x1;

test("lanes side by side stand on one row of piers, and a pier moves along the deck off a road below", () => {
  const clear = planPiers([deck("a", 0), deck("b", 3.5)], { groundZ: 0, road: () => false });
  assert(clear.piers.length >= 4 && clear.piers.every(pier => Math.abs(pier.at[1] - 1.75) < 1e-6 && !pier.beam));
  const moved = planPiers([deck("a", 0)], { groundZ: 0, road: (x) => roadAt(24, 34)(x) });
  assert(moved.piers.every(pier => !(pier.at[0] > 24 && pier.at[0] < 34) && !pier.beam) && moved.omitted.length === 0);
});

test("a frame stands astride a road that runs along under the deck, and a pier with no spot is listed", () => {
  const along = planPiers([deck("a", 0)], { groundZ: 0, road: (x, y, margin, top, from) => from === undefined && Math.abs(y) < 2 + margin });
  assert(along.piers.length && along.piers.every(pier => pier.beam && pier.columns.every(([, y]) => Math.abs(y) > 2)) && !along.omitted.length);
  const full = planPiers([deck("a", 0)], { groundZ: 0, road: () => true });
  assert(!full.piers.length && full.omitted.length >= 3);
});

for (const [site, half] of [["24.8037,120.9750", 50], ["24.8042956,120.9752485", 150]]) test(`${site}: no column stands on a road, a trench or a track`, async () => {
  const bytes = await readSiteSnapshot(new URL("../../fixtures/hsinchu-station-800x600.json", import.meta.url));
  const map = planSiteScenario(bytes, selectSite(site, half).area, {}).map, { railways } = buildScenery(JSON.parse(bytes), originOf({ map }));
  const built = buildScene({ map }, { railways });
  assert(built.piers.piers.length > 0);
  const roads = [...map.lanes.map(lane => [lane.centerline_m, lane.width_m]), ...map.movements.map(move => [move.path_m, move.width_m ?? 3.25])];
  for (const pier of built.piers.piers) for (const column of pier.columns) {
    for (const [path, width] of roads) {
      const near = nearestStation(path, column), a = path[0], b = path.at(-1);
      if (Math.max(...path.map(p => p[2])) < pier.at[2] - 1) assert(near.distance >= width / 2 + FOOT_M, `${column} in a road ${near.distance} ${a} ${b}`);
    }
    for (const hole of built.holes) assert(!hole.every((a, i) => { const b = hole[(i + 1) % 4]; return (b[0] - a[0]) * (column[1] - a[1]) - (b[1] - a[1]) * (column[0] - a[0]) > 0; }), `${column} in a trench`);
    for (const rail of railways.filter(r => !r.tunnel && !r.bridge)) assert(nearestStation(rail.line, column).distance >= 1.7 + FOOT_M, `${column} on a track`);
  }
});

test("a pier of the bridge alongside does not count for a deck it does not reach, and no column stands in a building", () => {
  const apart = planPiers([deck("a", 0), deck("b", 10)], { groundZ: 0, road: () => false });
  for (const y of [0, 10]) assert(apart.piers.some(pier => Math.abs(pier.at[1] - y) < 1e-6), `${y}`);
  const built = planPiers([deck("a", 0)], { groundZ: 0, road: () => false, walls: [[[20, -5], [40, -5], [40, 5], [20, 5]]] });
  assert(built.piers.every(pier => pier.columns.every(([x, y]) => !(x > 20 && x < 40 && Math.abs(y) < 5))));
});
