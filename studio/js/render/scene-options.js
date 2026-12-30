// What of a place's surroundings (scenery/osm-scenery.js) its roads are built with.
import { ownBuildings } from "../scenery/footprints.js";

// What the surroundings' map says about paint on the road: [crossings, cycle crossings, ways without lane lines], null when it says nothing.
export const mappedPaint = scenery => [...[scenery?.crossings, scenery?.cycle_crossings, scenery?.unmarked_ways].map(list => list?.length ? list : null),
  scenery?.marks && Object.values(scenery.marks).some(list => list.length) ? scenery.marks : null,
  scenery?.road_data?.streets.length ? scenery.road_data : null];

export function roadOptions(scenery) {
  const [crossings, cycleCrossings, unmarkedWays, marks, streets] = mappedPaint(scenery);
  return { crossings, cycleCrossings, unmarkedWays: unmarkedWays && new Set(unmarkedWays), marks, streets, buildings: ownBuildings(scenery?.buildings ?? null),
    railways: scenery?.railways, passages: scenery?.passages, islands: scenery?.islands, land: scenery?.elevation ? scenery : null };
}
