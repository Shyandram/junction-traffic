// Where people queue at the ends of a crosswalk (pedestrian rule "avoid"): on ground Studio draws that is not carriageway.
// The carriageway is Studio's own: the mapped roads kerb to kerb (scenery/carriageway.js), lanes, paths and junction paving.
// kerb_room_m, per end of path_m: [room along the kerb left of one walking on, right, back beyond the first row, metres from the
// path's end back to that first row]. The core reads it (walker_footway.cpp).
import { buildScenery } from "../studio/js/scenery/osm-scenery.js";
import { mergeOsm } from "../studio/js/scenery/surroundings.js";
import { layCarriageway } from "../studio/js/scenery/carriageway.js";
import { laneGeometry, laneWidth } from "../studio/js/render/scene-builder.js";
import { carriageway } from "../studio/js/render/signal-places.js";
import { countryOf } from "../studio/js/render/signal-styles.js";

const BODY = 0.25;    // half a walker (site-walkers.mjs)
const BACK_M = 5;     // [assumption] no kerb within this: an island or a paved-over mouth; they wait at the path's end as before
const QUEUE_M = 2.4;  // how far a kerb queue reaches along the kerb and back (register K-811)
const STEP = 0.1;

// Whether a point is on the drawn carriageway.
export function drawnCarriageway(map, origin, roads, around) {
  // Without the pavements widened to their kerb (scenery/footway-widths.js): the core's input stays as it was. The road drawn is only
  // narrower than this one, so nobody waits on it.
  const scenery = buildScenery(around ? mergeOsm(roads, around) : roads, origin, { country: countryOf(map), footwaysToKerb: false });
  const geometries = new Map((map.lanes ?? []).flatMap(lane => { const g = laneGeometry(lane); return g ? [[lane.id, g]] : []; }));
  const laid = scenery.road_data.streets.length ? layCarriageway(scenery.road_data, map, geometries, { draw: false }) : null;
  const paved = carriageway(map, laneWidth, laid?.strips ?? []);
  const inside = ([x, y], ring) => ring.reduce((odd, [bx, by], i) => {
    const [ax, ay] = ring.at(i - 1);
    return (ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay) ? !odd : odd;
  }, false);
  const walls = (scenery.buildings ?? []).filter(b => !(b.min_height >= 0.5)).map(b => b.footprint);
  const road = p => !paved([p[0], p[1], 0], BODY) || (laid?.contains(p, BODY) ?? false);
  return { road, free: p => !road(p) && !walls.some(ring => inside(p, ring)) };
}

export function kerbQueues(map, { road, free }) {
  const along = (from, unit, m) => [from[0] + unit[0] * m, from[1] + unit[1] * m];
  const reach = (from, unit) => {
    let room = 0;
    while (room + 0.2 <= QUEUE_M && free(along(from, unit, room + 0.2))) room += 0.2;
    return Math.round(room * 10) / 10;
  };
  return { ...map, crosswalks: map.crosswalks.map(crossing => ({ ...crossing, kerb_room_m: [0, 1].map(end => {
    const at = crossing.path_m[end], over = crossing.path_m[1 - end], length = Math.hypot(over[0] - at[0], over[1] - at[1]) || 1;
    const back = [(at[0] - over[0]) / length, (at[1] - over[1]) / length], left = [back[1], -back[0]];
    let setback = 0;
    while (setback <= BACK_M && road(along(at, back, setback))) setback += STEP;
    if (setback > BACK_M) return [0, 0, 0, 0];
    const first = along(at, back, setback);
    return [reach(first, left), reach(first, [-left[0], -left[1]]), reach(first, back), Math.round(setback * 10) / 10];
  }) })) };
}
