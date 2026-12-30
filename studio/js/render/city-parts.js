// What stands on the roofs of a Japanese city centre where the city model gives only a block, and a subway stair's little house.
// All of it is ASSUMED: stair houses and plant by lot, not the real ones. Buildings with a measured roof get none.
import { addRoofUnits, unitPlan } from "./building-abroad.js";
import { CITY, CITY_BASE } from "./city-fronts.js";
import { MATERIAL } from "./geometry.js";
import { WALL_MATERIALS, random } from "./wall-looks.js";

const TANK = 0.45, FRAME = 0.35; // shares of the roofs with a tank on the stair house, and with a steel frame round the plant

function box(w, ring, z0, z1, colour) {
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    w.quad([...a, z0], [...b, z0], [...b, z1], [...a, z1], colour, [(b[1] - a[1]) / l, (a[0] - b[0]) / l, 0]);
  });
  w.quad(...ring.map(p => [...p, z1]), colour, [0, 0, 1]);
  w.quad(...[...ring].reverse().map(p => [...p, z0]), colour, [0, 0, -1]);
}
const rect = (x, y, t, wide, deep) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => [x + t[0] * i * wide / 2 - t[1] * j * deep / 2, y + t[1] * i * wide / 2 + t[0] * j * deep / 2]);

export function addCityRoof(w, ring, roofZ, { colour, seed }) {
  const parts = unitPlan(ring, seed), r = k => random(seed, 60 + k);
  addRoofUnits(w, parts, roofZ, colour);
  const stair = parts.find(part => part.type === "stair"), units = parts.filter(part => part.type === "unit");
  w.face = null;
  if (stair && r(0) < TANK) { // a panel tank on a low steel stand
    w.material = MATERIAL.metal;
    for (const [i, j] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) box(w, rect(stair.x + (stair.t[0] * i - stair.t[1] * j) * 0.65, stair.y + (stair.t[1] * i + stair.t[0] * j) * 0.65, stair.t, 0.1, 0.1), roofZ + stair.h + 0.15, roofZ + stair.h + 0.6, [0.4, 0.41, 0.41]);
    w.material = MATERIAL.generic;
    box(w, rect(stair.x, stair.y, stair.t, 1.6, 1.6), roofZ + stair.h + 0.6, roofZ + stair.h + 2, [0.72, 0.74, 0.7]);
  }
  if (units.length && r(1) < FRAME) { // posts and two rails about the first unit, as for a screen
    const { x, y, t, w: wide, d } = units[0], corners = rect(x, y, t, wide + 1, d + 1), top = roofZ + 2.1;
    w.material = MATERIAL.metal;
    corners.forEach((a, i) => {
      const b = corners[(i + 1) % 4], l = Math.hypot(b[0] - a[0], b[1] - a[1]), u = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
      box(w, rect(...a, t, 0.08, 0.08), roofZ, top, [0.5, 0.51, 0.5]);
      for (const z of [roofZ + 1.2, top - 0.08]) box(w, rect((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, u, l, 0.06), z, z + 0.08, [0.5, 0.51, 0.5]);
    });
  }
}

// Stone to the knee, glass in dark bars, and a flat roof with a metal edge.
export function addStationEntrance(w, ring, z, height, seed) {
  const stone = z + 0.9, eave = z + height - 0.28;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, t = [(b[0] - a[0]) / l, (b[1] - a[1]) / l, 0], n = [t[1], -t[0], 0];
    const face = (kind, from, tall, material) => ({ o: [a[0], a[1], from], t, b: [0, 0, 1], bayW: l / Math.max(1, Math.round(l / 1.3)), floorH: tall,
      look: [CITY_BASE + kind, 0, seed, 1 + 1024 + 2048 * WALL_MATERIALS.indexOf(material)] });
    w.material = MATERIAL.wall;
    w.face = { ...face(CITY.solid, z, 0.9, "stone"), look: [WALL_MATERIALS.indexOf("stone"), 0, seed, 1 + 1024] };
    w.quad([...a, z], [...b, z], [...b, stone], [...a, stone], [0.36, 0.35, 0.33], n);
    w.face = face(CITY.curtain, stone, eave - stone, "plaster");
    w.quad([...a, stone], [...b, stone], [...b, eave], [...a, eave], [0.2, 0.21, 0.22], n);
  });
  w.face = null;
  w.material = MATERIAL.metal;
  ring.forEach((a, i) => { const b = ring[(i + 1) % ring.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    w.quad([...a, eave], [...b, eave], [...b, z + height], [...a, z + height], [0.55, 0.56, 0.56], [(b[1] - a[1]) / l, (a[0] - b[0]) / l, 0]); });
}
