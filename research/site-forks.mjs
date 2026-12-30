// Where one one-way road divides into one-way branches, OSM joins their centrelines at one node, so the branches' lanes start
// where the middle of the road was and not ahead of the lanes that feed them: the connectors swerve in an S and lanes that stay side
// by side are drawn across each other. Each branch's line is moved aside at the node to start ahead of the lanes turn:lanes gives it,
// or else the leftmost on the road's left edge and the rightmost on its right edge, and the move runs out along the branch
// (2026-12-25: geometry only, no driving rule).
// Nothing crosses at such a node; which side is driven on does not enter.

const FORK_RAD = Math.PI / 3;  // ASSUMED: a branch that leaves at more than this is a turn at a junction, not a lane carried on
const TAPER = 10;              // ASSUMED: metres along the branch for each metre moved aside, where the branch is long enough
const SHORTEST = 4;            // ASSUMED: less than this per metre moved would kink the branch: the fork is left as mapped
const STEP_M = 2;              // sampling of the curve the move makes, not a model value

const distance = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const lengthOf = points => points.slice(1).reduce((sum, p, i) => sum + distance(points[i], p), 0);
const turn = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const oneWay = road => (road.forward > 0) !== (road.backward > 0);
const enters = (segment, node) => node === (segment.road.forward > 0 ? segment.last : segment.first);
// The segment's line in the direction of travel.
const driven = segment => segment.road.forward > 0 ? segment.points : segment.points.toReversed();
const lanesOf = segment => segment.road.forward || segment.road.backward;
// A road whose lanes the map or a review places for itself, or that goes round, is left alone.
const placed = road => road.crossSection || Object.keys(road.tags).some(key => key.startsWith("placement")) ||
  ["roundabout", "circular"].includes(road.tags.junction);

// Where turn:lanes parts the feeding lanes into one group for each branch: each group's middle, metres right of the road's, leftmost
// first. Else nothing, and the outer branches take the road's edges.
function fed(road, branches, laneWidthM) {
  const turns = (road.tags["turn:lanes"] ?? "").split("|"), lanes = road.forward || road.backward;
  const starts = turns.flatMap((turn, i) => i === 0 || turn !== turns[i - 1] ? [i] : []);
  if (turns.length !== lanes || starts.length !== branches) return undefined;
  return starts.map((start, i) => ((start + (starts[i + 1] ?? lanes)) / 2 - lanes / 2) * laneWidthM);
}

// points moved `aside` metres to the right of travel at their start, falling to nothing `taper` metres along; `from`: the metres of
// the branch before these points. The fall is a half cosine, so the branch keeps its own heading at both ends of it.
function shifted(points, aside, taper, from) {
  const along = [0];
  for (let i = 1; i < points.length; i++) along.push(along[i - 1] + distance(points[i - 1], points[i]));
  const length = along.at(-1), stations = [...along];
  for (let s = STEP_M - from % STEP_M; s < Math.min(length, taper - from); s += STEP_M) {
    if (along.every(a => Math.abs(a - s) > STEP_M / 4)) stations.push(s);
  }
  if (taper - from > 0 && taper - from < length && along.every(a => Math.abs(a - (taper - from)) > 1e-3)) stations.push(taper - from);
  stations.sort((a, b) => a - b);
  const at = s => {
    let i = 1;
    while (i < points.length - 1 && along[i] < s) i++;
    const t = (s - along[i - 1]) / (along[i] - along[i - 1] || 1);
    return points[i - 1].map((value, axis) => value + (points[i][axis] - value) * t);
  };
  const line = stations.map(at);
  return line.map((point, i) => {
    const s = from + stations[i];
    if (s >= taper) return point;
    const [a, b] = [line[Math.max(0, i - 1)], line[Math.min(line.length - 1, i + 1)]], long = distance(a, b) || 1;
    const move = aside * (1 + Math.cos(Math.PI * s / taper)) / 2;
    return [point[0] + (b[1] - a[1]) / long * move, point[1] - (b[0] - a[0]) / long * move, ...point.slice(2)];
  });
}

// segments: the road pieces between nodes ({ road, points, first, last }); their points are replaced where a fork moves them.
export function alignForks(segments, nodes, laneWidthM) {
  const arms = new Map();
  for (const segment of segments) for (const node of new Set([segment.first, segment.last])) {
    arms.set(node, [...arms.get(node) ?? [], segment]);
  }
  const lines = new Map(segments.map(segment => [segment, segment.points])); // as mapped: the forks are read from these
  for (const [node, here] of arms) {
    if (here.length < 3 || nodes.get(node)?.tags?.highway || here.some(s => !oneWay(s.road) || placed(s.road) || s.first === s.last)) continue;
    const into = here.filter(segment => enters(segment, node)), branches = here.filter(segment => !enters(segment, node));
    if (into.length !== 1 || branches.length < 2) continue;
    const before = driven({ ...into[0], points: lines.get(into[0]) });
    const came = Math.atan2(before.at(-1)[1] - before.at(-2)[1], before.at(-1)[0] - before.at(-2)[0]);
    const leaving = branches.map(segment => {
      const [a, b] = driven({ ...segment, points: lines.get(segment) });
      return { segment, angle: turn(came, Math.atan2(b[1] - a[1], b[0] - a[0])) };
    }).sort((a, b) => b.angle - a.angle); // leftmost first
    if (leaving.some(branch => Math.abs(branch.angle) > FORK_RAD)) continue;
    const groups = fed(into[0].road, leaving.length, laneWidthM);
    const moves = leaving.map(({ segment }, index) => {
      const aside = groups?.[index] ??
        Math.max(0, lanesOf(into[0]) - lanesOf(segment)) * laneWidthM * (index / (leaving.length - 1) - 0.5);
      // the branch and what carries it on where nothing else meets it, its lane count changing or not
      const chain = [segment];
      for (let at = segment; ;) {
        const end = at.road.forward > 0 ? at.last : at.first, next = (arms.get(end) ?? []).filter(other => other !== at);
        if (next.length !== 1 || chain.includes(next[0]) || !oneWay(next[0].road) || placed(next[0].road) || enters(next[0], end)) break;
        chain.push(at = next[0]);
      }
      const long = chain.reduce((sum, row) => sum + lengthOf(row.points), 0);
      return { chain, aside, taper: Math.min(Math.abs(aside) * TAPER, long) };
    });
    if (moves.some(({ aside, taper }) => aside && taper < Math.abs(aside) * SHORTEST)) continue;
    for (const { chain, aside, taper } of moves) {
      if (!aside) continue;
      let from = 0;
      for (const segment of chain) {
        const length = lengthOf(segment.points);
        if (from >= taper) break;
        const line = shifted(driven(segment), aside, taper, from);
        segment.mapped ??= segment.points; // turn markings are read against the roads as mapped (site-osm.mjs)
        segment.points = segment.road.forward > 0 ? line : line.toReversed();
        from += length;
      }
    }
  }
}
