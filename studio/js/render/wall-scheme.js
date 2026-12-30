// How a large British or American wall is composed, where the building has no type of house or is one of the large types
// (scenery/house-types.js gives houses their own forms): without this every block is one window repeated. One scheme to a building, the same on every face.
// All of it is INFERRED from the country and a fixed draw per building, typical and NOT the real building; the forms are
// ordinary ones of brick and rendered blocks, the shares ASSUMED. Drawn by the wall shader (wall-textures.js SCHEME).
import { countryData } from "../countries/index.js";
import { MATERIAL } from "./geometry.js";
import { FACADE_BASE, random } from "./wall-looks.js";

// Bits of the scheme. rhythm: 0 one window to a bay, 1 windows in pairs, 2 a blank bay every few (stairs and services, with a
// service door at its foot), 3 tall narrow windows.
export const SCHEME = { rhythm: 3, pilasters: 4, courses: 8, attic: 16, base: 32 }, SCHEME_STEP = 32768;
const SHEDS = new Set(["garage", "garages", "shed", "roof", "greenhouse", "carport", "hut", "service", "construction", "industrial", "warehouse", "church", "cathedral"]);

// The large types that are composed too, and what each may take: their bands and cornices stay the type's.
const BLOCKS = {
  us_block: SCHEME.rhythm | SCHEME.pilasters | SCHEME.base,
  us_court: SCHEME.rhythm | SCHEME.pilasters | SCHEME.base | SCHEME.attic,
  us_corner: SCHEME.rhythm | SCHEME.pilasters,
};

// look: wallLook's (a photographed facade keeps its own composition).
export function wallScheme(country, building, look, storeys, type = null) {
  const shares = countryData(country).abroad?.facades, // rhythm, then the share of buildings with each of the others
    allowed = type ? BLOCKS[building.house] : -1;
  if (!shares || !allowed || storeys < (type ? 2 : 3) || SHEDS.has(building.kind) || look.layer >= FACADE_BASE) return 0;
  const draw = k => random(look.seed, 60 + k);
  let value = draw(0), rhythm = 0;
  while (rhythm < 3 && value >= shares.rhythm[rhythm]) value -= shares.rhythm[rhythm++];
  let scheme = rhythm;
  ["pilasters", "courses", "attic", "base"].forEach((key, k) => { if (draw(k + 1) < shares[key]) scheme |= SCHEME[key]; });
  return type ? scheme & allowed || SCHEME.pilasters : scheme || SCHEME.courses;
}

// Rainwater pipes down the wall from a to b, where two window bays meet, about every PIPE_M (assumed). run: { from, total } of
// the edge (wall-looks.js wallRuns); bay: the drawn bay width. over(x, y): nothing may stand there.
const PIPE_M = 13;
export function addDownpipes(w, a, b, base, top, over, run, bay) {
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (l < 8) return;
  const t = [(b[0] - a[0]) / l, (b[1] - a[1]) / l], at = (s, out) => [a[0] + t[0] * s + t[1] * out, a[1] + t[1] * s - t[0] * out];
  w.face = null;
  w.material = MATERIAL.metal;
  const wide = run.total / Math.max(1, Math.round(run.total / bay)), step = Math.max(1, Math.round(PIPE_M / wide)) * wide;
  for (let s = (wide - run.from % wide) % wide; s < l - 0.2; s += step) {
    if (s < 0.2 || over(...at(s, 0.2))) continue;
    const ring = [at(s - 0.055, 0), at(s - 0.055, 0.11), at(s + 0.055, 0.11), at(s + 0.055, 0)];
    for (let i = 0; i < 3; i++) {
      const p = ring[i], q = ring[i + 1], n = Math.hypot(q[0] - p[0], q[1] - p[1]);
      w.quad([p[0], p[1], base], [q[0], q[1], base], [q[0], q[1], top], [p[0], p[1], top], [0.09, 0.09, 0.1], [(q[1] - p[1]) / n, (p[0] - q[0]) / n, 0]);
    }
  }
}
