// Lane counts for roads whose lanes are not tagged (design: docs/superpowers/specs/2026-12-24-place-demand-design.md). OSM's
// default of one lane each way is wrong where such a piece continues a wider road: the Taipei snapshot had one lane fed by four.
// Such a piece takes the count of the same road straight on from it; a mapped width bounds it. Every value is marked inferred.
const SKIPPED = new Set(["service"]); // a car park aisle does not continue the road it leaves
const STRAIGHT_RAD = Math.PI / 6; // ASSUMED: beyond 30 degrees it is a turn, not the same road going on
const LANE_MIN_M = 3; // the narrowest through lane of the Taiwanese and British design figures (studio/js/accident-accounting.js)
const LANE_M = 3.25; // the importer's lane width

const untagged = tags => !["lanes", "lanes:forward", "lanes:backward"].some(key => tags[key] !== undefined);
const count = (tags, key) => /^[1-9]\d*$/.test(tags[key] ?? "") && Number(tags[key]) <= 12 ? Number(tags[key]) : null;
const directions = tags => {
  const value = tags.oneway ?? (tags.highway === "motorway" || ["roundabout", "circular"].includes(tags.junction) ? "yes" : "no");
  return ["yes", "true", "1"].includes(value) ? ["forward"] : value === "-1" ? ["backward"] : ["forward", "backward"];
};

// Tagged lanes of one direction of travel, or null where the tags do not say.
function taggedCount(tags, direction) {
  const open = directions(tags);
  if (!open.includes(direction)) return null;
  const own = count(tags, `lanes:${direction}`), total = count(tags, "lanes");
  if (own !== null) return own;
  if (total === null) return null;
  if (open.length === 1) return total;
  const other = count(tags, `lanes:${direction === "forward" ? "backward" : "forward"}`);
  const rest = total - (count(tags, "lanes:both_ways") ?? 0);
  return Math.max(1, other !== null ? rest - other : Math.floor(rest / 2));
}

/** ways: every drivable way of the snapshot (tags as read at the run's time); nodes: id -> { lat, lon }.
 *  Returns way id -> { forward?, backward?, from_way_ids, width_m? } for the untagged ways that gain lanes. */
export function inferLaneCounts(ways, nodes) {
  const byNode = new Map();
  for (const way of ways) way.nodes.forEach((id, index) => (byNode.get(id) ?? byNode.set(id, []).get(id)).push([way, index]));
  const bearing = (from, to) => {
    const a = nodes.get(from), b = nodes.get(to);
    return Math.atan2(b.lat - a.lat, (b.lon - a.lon) * Math.cos(a.lat * Math.PI / 180));
  };
  const nameOf = tags => tags.name ?? tags.ref;
  const targets = ways.filter(way => untagged(way.tags) && !SKIPPED.has(way.tags.highway));
  // The same road going on from one end of `way`: [other way, towards forward?] of the straightest piece, or nothing.
  const onward = (way, atLast) => {
    const last = way.nodes.length - 1, end = way.nodes[atLast ? last : 0];
    const heading = bearing(way.nodes[atLast ? last - 1 : 1], end);
    let best;
    for (const [other, index] of byNode.get(end)) {
      if (other === way || other.tags.highway !== way.tags.highway) continue;
      if (nameOf(way.tags) && nameOf(other.tags) && nameOf(way.tags) !== nameOf(other.tags)) continue;
      for (const step of [-1, 1]) {
        const next = other.nodes[index + step];
        if (next === undefined || next === end) continue;
        const turn = bearing(end, next) - heading;
        const angle = Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn)));
        if (angle < STRAIGHT_RAD && (!best || angle < best.angle)) best = { other, forward: step === 1, angle };
      }
    }
    return best;
  };
  // Only from a tagged road directly: carried on piece by piece, one 14 m flare doubled a whole London square.
  const known = new Map(); // way id -> inferred row
  for (const way of targets) {
    const row = {}, from = new Set();
    for (const atLast of [false, true]) {
      const found = onward(way, atLast);
      if (!found) continue;
      // Travel that leaves `way` by this end goes on into the other; travel the opposite way comes from it.
      for (const [mine, theirs] of [[atLast ? "forward" : "backward", found.forward ? "forward" : "backward"],
        [atLast ? "backward" : "forward", found.forward ? "backward" : "forward"]]) {
        const lanes = directions(way.tags).includes(mine) ? taggedCount(found.other.tags, theirs) : null;
        if (lanes === null) continue;
        row[mine] = Math.min(row[mine] ?? Infinity, lanes); // between two, the narrower
        from.add(found.other.id);
      }
    }
    if (from.size) known.set(way.id, { ...row, from_way_ids: [...from] });
  }
  const result = new Map();
  for (const way of targets) {
    const open = directions(way.tags), row = known.get(way.id);
    const width = /^\d+(\.\d+)?( ?m)?$/.test(way.tags.width ?? "") ? parseFloat(way.tags.width) : null;
    const fitted = {};
    for (const direction of open) {
      let lanes = row?.[direction] ?? (width === null ? 1 : Math.max(1, Math.floor(width / LANE_M / open.length)));
      if (width !== null) lanes = Math.min(lanes, Math.max(1, Math.floor(width / LANE_MIN_M / open.length)));
      if (lanes > 1) fitted[direction] = lanes;
    }
    if (Object.keys(fitted).length) result.set(way.id, { ...fitted, from_way_ids: row?.from_way_ids ?? [], ...(width !== null && { width_m: width }) });
  }
  return result;
}
