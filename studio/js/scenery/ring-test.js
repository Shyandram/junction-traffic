// Point in ring by crossing count, as the plain loop over every edge gives it, but only the edges of the point's own slab of y
// are tried: a park or an underpass's opening has hundreds of them and is asked about at every step along every road.
export function ringTest(ring) {
  const ys = ring.map(p => p[1]), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const count = Math.max(1, Math.min(256, ring.length >> 1)), height = (y1 - y0) / count || 1, slabs = Array.from({ length: count }, () => []);
  const slab = y => Math.min(count - 1, Math.floor((y - y0) / height));
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[j];
    for (let k = slab(Math.min(ay, by)); k <= slab(Math.max(ay, by)); k++) slabs[k].push([ax, ay, bx, by]);
  }
  return ([x, y]) => {
    if (!(y >= y0 && y <= y1)) return false;
    let hit = false;
    for (const [ax, ay, bx, by] of slabs[slab(y)]) if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) hit = !hit;
    return hit;
  };
}
