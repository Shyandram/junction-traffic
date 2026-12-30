// Heights of the drivable roads of a snapshot. OSM has no ground heights, so a street is level (0) and only a mapped bridge or
// underpass leaves it, along a ramp inside its own tagged ways. `layer` orders ways that cross and is not a height by itself.
const marked = value => value !== undefined && value !== "no";
// A way through a building or an avalanche shed is a roof over a road at street level (OSM wiki, key tunnel).
const ROOFED = new Set(["building_passage", "avalanche_protector"]);
const CLEARANCE_M = 4.6;  // 市區道路及附屬工程設計標準 §14 (立體交叉處淨高); applied abroad too (assumed)
const RIDER_CLEARANCE_M = 2.5; // the same §14 for a restricted road: tallest vehicle + 0.5 m; a rider taken as 2 m (assumed)
const DECK_M = 1.4;       // assumed: structure between a road and the clearance under it
// 公路路線設計規範 (2019) 表 3.10.2: the recommended maximum grade at 50 km/h, and the steepest the table allows at all
// (25 km/h). Applied abroad too (assumed).
const RAMP_GRADE = 0.08, STEEPEST_GRADE = 0.12;
const LANDING_M = 15;     // assumed: level road past the junction before a ramp starts, so that stop lines and crossings stay level

const layerOf = tags => {
  const declared = /^-?\d+$/.test(tags.layer ?? "") ? Number(tags.layer) : null;
  return declared ?? (marked(tags.bridge) ? 1 : marked(tags.tunnel) ? -1 : 0);
};
// What one layer of this way is worth: a bridge clears a road; an underpass is as deep as its own traffic needs, or as
// its mapped headroom says.
const stepOf = tags => {
  const mapped = Number.parseFloat(tags["maxheight:physical"] ?? tags.maxheight);
  const riders = tags.motorcycle === "yes" && (tags.vehicle === "no" || tags.motorcar === "no");
  return DECK_M + (!marked(tags.tunnel) ? CLEARANCE_M : mapped > 0 ? mapped : riders ? RIDER_CLEARANCE_M : CLEARANCE_M);
};
const heightOf = tags => Math.abs(layerOf(tags)) * stepOf(tags);
const side = tags => !(marked(tags.bridge) || marked(tags.tunnel) && !ROOFED.has(tags.tunnel)) ? 0 : Math.sign(layerOf(tags));

// The station on a->b where it crosses c->d, as a fraction of a->b, or null.
function crossAt(a, b, c, d) {
  const turn = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const first = turn(c, d, a), last = turn(c, d, b);
  return first * last < 0 && turn(a, b, c) * turn(a, b, d) < 0 ? first / (first - last) : null;
}

// roads: every drivable way of the snapshot; others: its railways; paths: its other highways, which count only under a
// bridge whose mapper gave it a layer (a riverside path under an untagged bridge does not raise it); point: node id -> [x, y] or undefined; controls: nodes with
// a signal, a sign or a crossing, which stay level.
// Returns { heights: node id -> z, between(a, b): extra [fraction, z] on that edge, structures: way id -> { z, grade, short } | { level }, approaches: way ids that carry a ramp }.
export function roadHeights(roads, others, point, controls = new Set(), fixed = new Map(), paths = []) {
  const length = (a, b) => Math.hypot(point(b)[0] - point(a)[0], point(b)[1] - point(a)[1]);
  const raised = roads.filter(way => side(way.tags) && way.nodes.every(point));
  const obstacles = [...roads, ...others].filter(way => way.nodes.every(point));
  // Structure ways joined end to end, all up or all down, are one structure.
  const chains = [], chainOf = new Map();
  for (const way of raised) {
    const sign = side(way.tags);
    const joined = chains.filter(chain => chain.sign === sign && way.nodes.some(id => chain.nodes.has(id)));
    const chain = joined[0] ?? { sign, ways: [], nodes: new Set() };
    if (!joined.length) chains.push(chain);
    for (const other of joined.slice(1)) { chain.ways.push(...other.ways); for (const id of other.nodes) chain.nodes.add(id); chains.splice(chains.indexOf(other), 1); }
    chain.ways.push(way);
    for (const id of way.nodes) chain.nodes.add(id);
  }
  // What passes beneath a bridge (not something sunk), or over an underpass (not another tunnel).
  for (const chain of chains) {
    chain.crossings = [];
    for (const way of chain.ways) for (let i = 1; i < way.nodes.length; i++) {
      const [a, b] = [way.nodes[i - 1], way.nodes[i]];
      const under = chain.sign > 0 && way.tags.layer !== undefined ? [...obstacles, ...paths.filter(path => path.nodes.every(point))] : obstacles;
      for (const other of under) {
        if (chain.ways.includes(other) || other.nodes.some(id => way.nodes.includes(id))) continue;
        const layer = layerOf(other.tags);
        if (chain.sign > 0 ? layer < 0 || layer >= layerOf(way.tags) || side(other.tags) < 0 : layer <= layerOf(way.tags) || side(other.tags) < 0) continue;
        for (let j = 1; j < other.nodes.length; j++) {
          const at = crossAt(point(a), point(b), point(other.nodes[j - 1]), point(other.nodes[j]));
          if (at !== null) chain.crossings.push({ a, b, at });
        }
      }
    }
    for (const id of chain.nodes) chainOf.set(id, chainOf.has(id) ? null : chain); // where up meets down the node is street level
  }
  // A bridge over nothing but water has nothing to clear: it is its street's level.
  const keeps = chain => chain.sign < 0 || chain.crossings.length > 0;
  const level = new Set(roads.filter(way => !side(way.tags)).flatMap(way => way.nodes));
  for (const [id, chain] of chainOf) if (!chain || !keeps(chain)) level.add(id);
  const heights = new Map(), edges = new Map(), structures = new Map(), approaches = new Set();
  const beside = new Map();
  for (const way of obstacles) if (roads.includes(way)) for (let i = 1; i < way.nodes.length; i++) {
    for (const [from, to] of [[way.nodes[i - 1], way.nodes[i]], [way.nodes[i], way.nodes[i - 1]]]) {
      if (!beside.has(from)) beside.set(from, []);
      beside.get(from).push({ to, way });
    }
  }
  // The street leading on from a structure's end, as far as it is the only way on and at most `need` metres.
  const approach = (chain, start, need) => {
    const path = [];
    let at = start, before = null, total = 0;
    while (total < need) {
      const ways = beside.get(at);
      if (at !== start && (ways.length !== 2 || controls.has(at))) break;
      const step = ways.filter(row => row.to !== before && !chain.ways.includes(row.way));
      if (step.length !== 1 || (at === start && ways.length !== 2) || side(step[0].way.tags) || fixed.has(step[0].to)) break;
      const size = length(at, step[0].to);
      path.push({ a: at, b: step[0].to, way: step[0].way, size });
      [before, at, total] = [at, step[0].to, total + size];
    }
    return { path, total };
  };
  const keepLevel = (chain, why) => {
    for (const way of chain.ways) structures.set(way.id, { level: why });
    for (const id of chain.nodes) level.add(id);
  };
  for (const chain of chains) {
    if (!keeps(chain)) { keepLevel(chain, "nothing_mapped_beneath"); continue; }
    const nodeHeight = id => chain.ways.filter(way => way.nodes.includes(id)).reduce((sum, way, _, all) => sum + heightOf(way.tags) / all.length, 0);
    const full = Math.max(...chain.ways.map(way => heightOf(way.tags)));
    // How the structure's own ways carry it between the nodes where it is level with the street.
    const fit = () => {
      // Distance along the structure to where it leaves the street.
      const next = new Map(), far = new Map();
      for (const way of chain.ways) for (let i = 1; i < way.nodes.length; i++) {
        const [a, b] = [way.nodes[i - 1], way.nodes[i]], size = length(a, b);
        for (const [from, to] of [[a, b], [b, a]]) { if (!next.has(from)) next.set(from, []); next.get(from).push([to, size]); }
      }
      const open = [...chain.nodes].filter(id => level.has(id));
      for (const id of open) far.set(id, 0);
      while (open.length) {
        const from = open.pop();
        for (const [to, size] of next.get(from) ?? []) if (far.get(from) + size < (far.get(to) ?? Infinity)) { far.set(to, far.get(from) + size); open.push(to); }
      }
      // The room for the ramp: to the first thing crossed, else to the point farthest from the street.
      const out = id => far.get(id) ?? Infinity;
      const reach = chain.crossings.length
        ? Math.min(...chain.crossings.map(({ a, b, at }) => Math.min(out(a) + at * length(a, b), out(b) + (1 - at) * length(a, b))))
        : Math.max(0, ...chain.ways.flatMap(way => way.nodes.slice(1)
          .map((b, i) => (out(way.nodes[i]) + out(b) + length(way.nodes[i], b)) / 2).filter(Number.isFinite)));
      const room = far.size ? reach : Infinity, landing = Math.min(LANDING_M, 0.2 * room);
      // What is crossed needs the full height, on a steeper ramp if the room is short, up to the steepest.
      const grade = Math.min(STEEPEST_GRADE, Math.max(RAMP_GRADE, full / (room - landing)));
      const short = chain.crossings.length > 0 && grade * (room - landing) < full - 0.01;
      return { far, landing, grade, short, fits: RAMP_GRADE * (room - landing) >= full - 0.01 };
    };
    let fitted = fit();
    // With nothing mapped above it, an underpass that cannot reach its depth at the recommended grade shows nothing of how
    // deep it is: it stays at street level.
    if (!chain.crossings.length && !fitted.fits) { keepLevel(chain, "too_short_and_nothing_mapped_above"); continue; }
    // Where the mapped bridge is too short to reach the clearance even at the steepest grade, its ramp goes on along the
    // street beyond it, up to the next junction (assumed: OSM maps the span only).
    if (chain.sign > 0 && fitted.short) {
      const ends = [...chain.nodes].filter(id => level.has(id) && !roads.some(way => !chain.ways.includes(way) && side(way.tags) && way.nodes.includes(id)));
      const found = ends.map(id => ({ id, ...approach(chain, id, full / RAMP_GRADE + LANDING_M) }))
        .filter(row => row.total - LANDING_M >= full / STEEPEST_GRADE);
      for (const { id } of found) level.delete(id);
      for (const { path, total } of found) {
        const grade = Math.max(RAMP_GRADE, full / (total - LANDING_M)), at = s => chain.sign * Math.max(0, full - grade * s);
        let done = 0;
        for (const { a, b, way, size } of path) {
          if (done < full / grade) approaches.add(way.id);
          const head = full / grade - done;
          if (head > 0.01 && head < size - 0.01) edges.set(`${a}>${b}`, [[head / size, 0]]);
          done += size;
          if (at(done)) heights.set(b, at(done));
        }
      }
      if (found.length) fitted = fit();
    }
    const { far, landing, grade, short } = fitted;
    const z = (distance, height) => chain.sign * Math.min(height, far.size ? Math.max(0, distance - landing) * grade : Infinity);
    for (const id of chain.nodes) if (!level.has(id)) heights.set(id, z(far.get(id) ?? Infinity, nodeHeight(id)));
    for (const way of chain.ways) {
      structures.set(way.id, { z: chain.sign * full, grade, ...(short && { short }) });
      for (let i = 1; i < way.nodes.length; i++) {
        const [a, b] = [way.nodes[i - 1], way.nodes[i]], size = length(a, b);
        const [da, db] = [far.get(a) ?? Infinity, far.get(b) ?? Infinity];
        const [ha, hb] = [a, b].map(id => level.has(id) ? heightOf(way.tags) : nodeHeight(id));
        const at = s => z(Math.min(da + s, db + size - s), ha + (hb - ha) * s / size);
        // Where the slope changes: the foot and the head of each ramp, and where the two ramps meet.
        const stations = [(db + size - da) / 2];
        for (const [start, way_] of [[da, 1], [db + size, -1]]) {
          stations.push(way_ * (landing - start));
          const slope = way_ * grade - (hb - ha) / size;
          if (slope) stations.push((ha - (start - landing) * grade) / slope);
        }
        const extra = [...new Set(stations)].filter(s => s > 0.01 && s < size - 0.01).sort((p, q) => p - q).map(s => [s / size, at(s)]);
        if (extra.some(([, height]) => Math.abs(height) > 0)) edges.set(`${a}>${b}`, extra);
      }
    }
  }
  const between = (a, b) => edges.get(`${a}>${b}`) ?? edges.get(`${b}>${a}`)?.map(([f, height]) => [1 - f, height]).reverse() ?? [];
  return { heights, between: (a, b) => fixed.has(a) || fixed.has(b) ? [] : between(a, b), structures, approaches };
}
