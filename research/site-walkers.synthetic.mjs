// The synthetic map of the pedestrian tests: two two-way streets crossing at a signal at the origin, zebras on every arm, a
// mid-block zebra east, an unmarked crossing west, footways along the north side of the east-west street, buildings beside the
// north-south street, which has none.
const LAT = 25, LON = 121;
export function synthetic() {
  const elements = [];
  let next = 1;
  const node = (x, y, tags, id = next++) => {
    elements.push({ type: "node", id, lat: LAT + y / 110750, lon: LON + x / 100950, ...(tags && { tags }) });
    return id;
  };
  const way = (nodes, tags) => elements.push({ type: "way", id: next++, nodes, tags });
  const centre = node(0, 0, { highway: "traffic_signals" });
  const zebra = { highway: "crossing", crossing: "traffic_signals" };
  const marked = { highway: "crossing", crossing: "zebra" };
  const w = node(-140, 0), unmarked = node(-80, 0, { highway: "crossing", crossing: "unmarked" }), wz = node(-12, 0, zebra);
  const ez = node(12, 0, zebra), mid = node(70, 0, marked), e = node(140, 0);
  way([w, unmarked, wz, centre, ez, mid, e], { highway: "residential", name: "a" });
  const s = node(0, -140), sz = node(0, -12, { highway: "traffic_signals" }), nz = node(0, 12, zebra), n = node(0, 140);
  way([s, sz, centre, nz, n], { highway: "residential", name: "b" });
  // Footways north of street a, joined to the zebra ways' north ends; a south footway for the arm zebras' other ends.
  const north = [node(-130, 8), node(-12, 8), node(12, 8), node(70, 8), node(130, 8)];
  way(north, { highway: "footway", footway: "sidewalk" });
  // The south one runs on out of the selection in a single long segment, as a block's footway often does.
  const south = [node(-130, -8), node(-12, -8), node(12, -8), node(70, -8), node(260, -8)];
  way(south, { highway: "footway", footway: "sidewalk" });
  const cross = (top, middle, bottom, kind) => way([bottom, middle, top], { highway: "footway", footway: "crossing", crossing: kind });
  cross(north[1], wz, south[1], "traffic_signals");
  cross(north[2], ez, south[2], "traffic_signals");
  cross(north[3], mid, south[3], "zebra");
  // A cycle track's own crossing, closed to people on foot.
  way([node(-40, 8), node(-40, -8)], { highway: "cycleway", cycleway: "crossing", crossing: "marked", foot: "no" });
  way([node(-8, 12), nz, node(8, 12)], { highway: "footway", footway: "crossing", crossing: "traffic_signals" });
  // Tagged only as marked: the signal is on the road node.
  way([node(-8, -12), sz, node(8, -12)], { highway: "footway", footway: "crossing", crossing: "marked" });
  for (const [x, y] of [[12, 40], [12, 90], [-24, 40], [-24, -90], [12, -60]]) {
    const ring = [node(x, y), node(x + 12, y), node(x + 12, y + 20), node(x, y + 20)];
    way([...ring, ring[0]], { building: "yes" });
  }
  return new TextEncoder().encode(JSON.stringify({ version: 0.6, elements,
    bounds: { minlat: LAT - 0.0015, maxlat: LAT + 0.0015, minlon: LON - 0.0017, maxlon: LON + 0.0017 } }));
}
