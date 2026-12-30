// How wide a pavement is where the map gives its line and no width: a crossing begins at the kerb, and its kerb node lies half the
// pavement's width from the line. Only in countries whose pavements go up to the kerb (countries/, footwayToKerb).
// [假設] the line is the pavement's middle, and one width holds for the whole mapped way.
const LEAST_M = 1.25, MOST_M = 4.5;   // half widths taken from a node: nearer it is the line's own end, farther another street's kerb (assumed)

const foot = (p, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], long = Math.hypot(dx, dy) || 1, along = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / long;
  return { dx: dx / long, dy: dy / long, beyond: Math.max(0, -along, along - long), off: Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / long };
};

// sidewalks: [{ line, width, width_assumed }]. ends: [[kerb node, next point of its crossing]]. Returns the sidewalks with their widths,
// without the short pieces that only join a crossing to the line and now lie inside its pavement.
export function widthsFromKerbs(sidewalks, ends) {
  const half = new Map();
  for (const [node, next] of ends) {
    const long = Math.hypot(next[0] - node[0], next[1] - node[1]) || 1, out = [(node[0] - next[0]) / long, (node[1] - next[1]) / long];
    let best = null;
    for (const walk of sidewalks) if (walk.width_assumed) for (let i = 1; i < walk.line.length; i++) {
      const [a, b] = [walk.line[i - 1], walk.line[i]];
      if ([0, 1].some(k => Math.min(a[k], b[k]) > node[k] + MOST_M || Math.max(a[k], b[k]) < node[k] - MOST_M)) continue;
      const { dx, dy, beyond, off } = foot(node, a, b), square = out[1] * dx - out[0] * dy;
      // The line lies ahead, where the crossing leads, and runs across its way (within 45 degrees).
      const ahead = ((a[1] - node[1]) * dx - (a[0] - node[0]) * dy) * square > 0;
      if (!ahead || Math.abs(square) < Math.SQRT1_2 || beyond > 1 || off < LEAST_M || off > MOST_M) continue;
      if (!best || off < best.off) best = { walk, off };
    }
    // The widest of its nodes: a road is not narrowed where the pavement goes on straight.
    if (best) half.set(best.walk, Math.max(best.off, half.get(best.walk) ?? 0));
  }
  const crossed = new Set(half.keys());
  // A piece with no crossing of its own that joins two of these, as round a corner, is as wide as the narrower [假設].
  const known = p => Math.max(0, ...[...half].filter(([{ line }]) => [line[0], line.at(-1)].some(q => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.1)).map(([, value]) => value));
  for (let more = true; more;) {
    const found = sidewalks.filter(walk => walk.width_assumed && !half.has(walk)).map(walk => [walk, Math.min(known(walk.line[0]), known(walk.line.at(-1)))]).filter(([, value]) => value);
    for (const [walk, value] of found) half.set(walk, value);
    more = found.length > 0;
  }
  const inside = (p, walk) => [...half].some(([host, reach]) => host !== walk && host.line.some((b, i) => {
    if (!i) return false;
    const { beyond, off } = foot(p, host.line[i - 1], b);
    return beyond < 0.1 && off < reach + 0.1;
  }));
  // Asked every metre: the ends alone lie inside at a corner, where the piece itself is the only pavement.
  const joint = walk => !crossed.has(walk) && walk.line.slice(1).every((b, i) => {
    const a = walk.line[i], steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1])) || 1;
    return Array.from({ length: steps + 1 }, (_, k) => [a[0] + (b[0] - a[0]) * k / steps, a[1] + (b[1] - a[1]) * k / steps]).every(p => inside(p, walk));
  });
  return sidewalks.flatMap(walk => joint(walk) ? [] : half.has(walk) ? [{ ...walk, width: 2 * half.get(walk), to_kerb: true }] : [walk]);
}
