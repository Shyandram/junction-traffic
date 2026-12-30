// What makes each landmark known on sight, measured on the drawn model.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { drawLandmark, frameOf } from "./landmarks/index.js";

const file = place => new URL(`../../../research/fixtures/${place}/landmarks.json`, import.meta.url);
const list = place => JSON.parse(readFileSync(file(place), "utf8")).landmarks;
const needs = (...places) => ({ skip: places.every(place => existsSync(file(place))) ? false : "the public copy has no landmarks.json" });

// The model of `osm` on a rectangle `long` by `deep`: its triangles in the building's own frame [s, o, z] and their colours.
function model(place, osm, long, deep) {
  const landmark = list(place).find(row => row.osm === osm), a = landmark.front_bearing_deg.value * Math.PI / 180, n = [Math.sin(a), Math.cos(a)], u = [-n[1], n[0]];
  const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s, o]) => [0, 1].map(k => u[k] * s * long / 2 + n[k] * o * deep / 2));
  const at = [], w = { vertex(x, y, z, nx, ny, nz, rgb, alpha) { at.push({ s: x * u[0] + y * u[1], o: x * n[0] + y * n[1], z, up: nz, rgb, alpha }); } };
  assert.ok(drawLandmark(w, { landmark, variation: 0.5 }, ring, 0), "it has a model");
  const triangles = Array.from({ length: at.length / 3 }, (_, i) => at.slice(3 * i, 3 * i + 3));
  return { at, d: Object.fromEntries(Object.entries(landmark.dimensions).map(([k, v]) => [k, v.value])), triangles,
    // does anything stand in the box?
    inside: ([s0, s1], [o0, o1], [z0, z1]) => triangles.some(t => { const c = ["s", "o", "z"].map(k => (t[0][k] + t[1][k] + t[2][k]) / 3); return c[0] > s0 && c[0] < s1 && c[1] > o0 && c[1] < o1 && c[2] > z0 && c[2] < z1; }) };
}

test("the frame of an outline: s runs to the right as one looks at the front", () => {
  const f = frameOf([[0, 0], [10, 0], [10, 4], [0, 4]], 180); // its front faces south
  assert.deepEqual([f.long, f.deep, ...f.origin].map(v => Math.round(v * 1000) / 1000), [5, 2, 5, 2]);
  assert.ok(f.u[0] > 0.999); // east is on the right of someone who looks north at it
});

test("新竹車站: the clock tower stands over the porch, clear of the roofs, and the porch before the wall", needs("place-hsinchu-station"), () => {
  const { at, d, inside } = model("place-hsinchu-station", "way/293504390", 143, 17.5);
  const top = Math.max(...at.map(p => p.z)), tower = at.filter(p => p.z > d.middle_roof_height + 1);
  assert.ok(Math.abs(top - d.clock_tower_height) < 0.05);
  assert.ok(tower.every(p => Math.abs(p.s - d.porch_from_centre) < d.clock_tower_width), "nothing else is as high");
  assert.ok(Math.max(...at.map(p => p.o)) > 17.5 / 2, "the porch stands out");
  assert.ok(!inside([d.porch_from_centre - 1.2, d.porch_from_centre + 1.2], [17.5 / 2 - 1, 17.5 / 2 + 1], [1, 4]), "and is open");
  const wing = at.filter(p => p.s > 45);
  assert.ok(Math.max(...wing.map(p => p.z)) <= d.wing_height + 0.01, "the later wings are lower");
  const roof = at.filter(p => p.s > d.porch_from_centre + 5 && p.s < 0).reduce((a, p) => p.z > a.z ? p : a), [r, g, b] = roof.rgb;
  assert.ok(r > g && g > b && (g - b) / (r - b) < 0.95 && (r - b) / r < 0.3, "the roof is straw rather than yellow-green, and dull");
});

test("迎曦門: one can see through the gate and through the pavilion; two roofs with corners that turn up", needs("place-hsinchu-station"), () => {
  const { at, d, inside } = model("place-hsinchu-station", "way/288147742", 12.3, 9.4);
  assert.ok(!inside([-1.2, 1.2], [-4.2, 4.2], [0.1, 1.4]), "the way through");
  assert.ok(!inside([-1.2, 1.2], [-4.7, 4.7], [d.base_height + 0.8, d.lower_eaves_height - 0.5]), "the pavilion");
  for (const eaves of [d.lower_eaves_height, d.upper_eaves_height]) {
    const edge = at.filter(p => p.o > 0 && Math.abs(p.z - eaves) < 0.02), corner = Math.max(...edge.map(p => Math.abs(p.s)));
    assert.ok(at.some(p => Math.abs(p.s) >= corner && p.z > eaves + 0.6 && p.z < eaves + 1.6), "corner");
  }
  assert.ok(Math.max(...at.map(p => Math.abs(p.s))) > 12.3 / 2 + d.lower_overhang - 0.1);
});

test("Victoria Fountain: a roof on columns with street light beneath, on the traffic island and not in the lane", needs("place-oxford-the-plain"), () => {
  const landmark = list("place-oxford-the-plain")[0], { at, d, inside } = model("place-oxford-the-plain", landmark.osm, 3.1, 3.1);
  const from = p => Math.hypot(p.s - d.moved_along, p.o - d.moved_out);
  assert.ok(Math.max(...at.filter(p => p.z < 0.5).map(from)) < 2.75, "its steps stay on the island as it is drawn (measured on a picture from above)");
  assert.ok(Math.max(...at.map(p => p.z)) > 9 && Math.max(...at.filter(p => p.z > d.roof_top_height + 0.1).map(from)) < 1.1, "a slender turret on top");
  const a = Math.PI / 4; // between two columns
  assert.ok(!inside([d.moved_along + Math.cos(a) * 2 - 0.3, d.moved_along + Math.cos(a) * 2 + 0.3], [d.moved_out + Math.sin(a) * 2 - 0.3, d.moved_out + Math.sin(a) * 2 + 0.3], [0.8, 2.6]));
  assert.ok(d.open_below < d.eaves_height && d.open_below > 2.5);
});

test("旗山武德殿: hipped below and gabled above, wide eaves, a porch in front with a gable of its own", needs("place-cishan"), () => {
  const { at, d } = model("place-cishan", "way/398855669", 25.2, 22.9);
  const roof = at.filter(p => p.z > d.eaves_height + 0.1), wide = z => Math.max(...roof.filter(p => Math.abs(p.z - z) < 0.5).map(p => Math.abs(p.s)));
  assert.ok(wide(d.eaves_height + 0.4) > 12 && wide(d.ridge_height) < 9.6 && wide(d.ridge_height) > 8, "the ridge is much shorter than the eaves");
  const walls = at.filter(p => p.z > 2 && p.z < d.window_head_height && p.o < 0);
  assert.ok(Math.max(...walls.map(p => Math.abs(p.s))) < 12.6 - d.eaves_overhang + 1.5);
  const front = 22.9 / 2 - d.porch_projection;
  assert.ok(at.some(p => p.o > front + 2 && Math.abs(p.s) < 0.3 && p.z > d.eaves_height + 2), "the porch's gable");
});

test("旗山天后宮: a sagging ridge whose ends rise to points, in three parts, over an open front", needs("place-cishan"), () => {
  const { at, d, inside } = model("place-cishan", "way/608178064", 27.9, 22.8), c = (d.hall_from + d.hall_to) / 2, half = (d.hall_to - d.hall_from) / 2;
  const front = at.filter(p => p.o > 22.8 / 2 - d.front_hall_depth && p.o < 22.8 / 2 && Math.abs(p.s - c) < half + 1.5), high = (from, to) => Math.max(...front.filter(p => Math.abs(p.s - c) > from && Math.abs(p.s - c) < to).map(p => p.z));
  assert.ok(high(half + 0.5, half + 1.5) > high(half - 0.6, half - 0.2) + 0.5, "the ends of the ridge");
  assert.ok(high(half * 0.47 + 0.4, half * 0.47 + 0.9) > d.ridge_height + 1, "the ends of its middle part");
  assert.ok(!inside([c - 1.5, c + 1.5], [22.8 / 2 - d.porch_depth + 0.3, 22.8 / 2 - 0.8], [0.6, 3]), "the porch is open");
  assert.ok(at.some(p => p.alpha > 1.2 && p.z > 2 && p.z < 3.1 && Math.abs(p.s - c) < 0.9), "lit inside at night");
});

test("St Albans Clock Tower: as high as documented, narrower stage by stage, battlemented, one clock, towards High Street", needs("place-st-albans"), () => {
  const { at, d } = model("place-st-albans", "way/43055173", 6.9, 6.9), wide = (z0, z1) => Math.max(...at.filter(p => p.z > z0 && p.z < z1 && p.o > 2.9 && p.s < 0).map(p => -p.s));
  assert.equal(d.parapet_height, 19.6);
  assert.ok(at.some(p => Math.abs(p.z - 19.6) < 0.01 && Math.abs(p.s) > 2.8));
  const stages = [0, d.stage_1, d.stage_2, d.stage_3, d.stage_4].map((z, k, all) => k ? wide(all[k - 1] + 0.2, z - 0.2) : null).slice(1);
  assert.ok(stages.every((w, k) => !k || w < stages[k - 1] - 0.05), stages.join());
  const top = at.filter(p => Math.abs(p.z - 19.6) < 0.01 && p.o > 2.5).map(p => p.s);
  assert.ok(!top.some(s => Math.abs(Math.abs(s) - 1.79) < 0.3), "gaps between the battlements");
  const dial = at.filter(p => p.rgb[2] > p.rgb[0] * 1.3 && p.z > d.stage_2 && p.z < d.stage_3 && Math.hypot(p.s, 0) < 1.2);
  assert.ok(dial.length > 30 && dial.every(p => p.o > 3), "the dark blue dial is on the front only");
});

test("St Paul's, Hammersmith: a tower with four pinnacles at the north-east corner, higher than the high nave roof; aisles below; the low hall in the west", needs("place-london-hammersmith"), () => {
  const { at, d } = model("place-london-hammersmith", "way/38338967", 73.9, 26.7), top = (s0, s1, o0, o1) => Math.max(...at.filter(p => p.s > s0 && p.s < s1 && p.o > o0 && p.o < o1).map(p => p.z));
  const tips = at.filter(p => p.z > d.pinnacle_height - 0.6 && p.z < d.pinnacle_height);
  assert.ok([-1, 1].every(s => [-1, 1].every(o => tips.some(p => Math.sign(p.s + 36.95 - d.tower_half) === s && Math.sign(p.o - 13.35 + d.tower_half) === o))), "four pinnacles");
  assert.ok(at.some(p => Math.abs(p.s - d.west_front + 0.2) < 0.02 && Math.abs(p.z - d.nave_ridge_height) < 0.02), "the nave's roof");
  assert.ok(top(-15, 12, 7.5, 13) < d.aisle_top_height + 0.1 && top(d.hall_from + 0.5, 40, -15, 13) < 7, "aisle and hall");
  assert.ok(d.tower_parapet_height > d.nave_ridge_height * 1.4);
});

test("新竹東寧宮: an open porch on its columns, roofs in steps with the name board's highest, swallowtail ridges, lit within at night", needs("place-hsinchu-station"), () => {
  const { at, d, inside } = model("place-hsinchu-station", "way/286898501", 16.2, 42.1), p = d.porch_front, near = at.filter(q => q.o > p - 2.6), c = d.column_from_centre;
  assert.ok(!inside([d.moved_along - c + 0.8, d.moved_along + c - 0.8], [p - 1.1, p + 1], [0.3, 3]), "one can walk in");
  const mid = d.moved_along, top = (s0, s1) => Math.max(...near.filter(q => Math.abs(q.s - mid) > s0 && Math.abs(q.s - mid) < s1).map(q => q.z));
  assert.ok(top(0, d.board_half_width) > d.upper_eaves_height + 1 && top(c + 1.2, 8.2) > d.side_upper_eaves_height + 0.7 && top(c + 1.2, 8.2) < top(0, 3), "the middle is highest");
  assert.ok(Math.max(...at.filter(q => q.z < 4.5).map(q => q.s)) < 7, "clear of the lane beside it, which the mapped outline reaches into (its side at 8.1)");
  assert.ok(at.some(q => q.alpha > 1.4 && q.o < p - 5 && q.z > 1), "lit within");
  assert.ok(Math.max(...at.filter(q => q.o < p - d.porch_depth).map(q => q.z)) < top(0, 3), "the halls behind do not show over it");
});

test("a temple nothing shows: a usual small one, fitted to its outline, its ridge with drawn-up ends", needs("place-hsinchu-station", "place-taipei-songjiang"), () => {
  for (const [place, osm, long, deep] of [["place-hsinchu-station", "way/340661731", 10.5, 14.4], ["place-taipei-songjiang", "way/390780644", 8.4, 12.8]]) {
    const { at, d, inside } = model(place, osm, long, deep), front = at.filter(q => q.o > deep / 2 - 4);
    assert.ok(at.every(q => Math.abs(q.s) < long / 2 + 0.7 && Math.abs(q.o) < deep / 2 + 0.7), "on its outline");
    const high = (a, b) => Math.max(...front.filter(q => Math.abs(q.s) > a && Math.abs(q.s) < b).map(q => q.z));
    assert.ok(high(long / 2 - 0.4, long / 2 + 0.7) > d.ridge_height + 1, "the ridge's ends");
    assert.ok(!inside([-1, 1], [deep / 2 - 1.8, deep / 2 - 0.9], [0.5, 2.3]), "the porch is open");
  }
});

test("the dragons lie low along the temples' ridges, about as long as they are tall or longer, and in line with them", needs("place-cishan", "place-hsinchu-station", "place-taipei-songjiang"), () => {
  const hex = colour => [1, 3, 5].map(k => parseInt(colour.slice(k, k + 2), 16)), scales = [hex("#4a5c4a"), hex("#44594a")];
  for (const [place, osm, long, deep] of [["place-hsinchu-station", "way/286898501", 16.2, 42.1], ["place-cishan", "way/608178064", 27, 27], ["place-hsinchu-station", "way/340661731", 10.5, 14.4], ["place-taipei-songjiang", "way/390780644", 8.4, 12.8]]) {
    const { at, d } = model(place, osm, long, deep), mid = d.moved_along ?? 0;
    const body = at.filter(p => scales.some(c => c.every((v, k) => Math.abs(p.rgb[k] - v / 255) < 0.004)));
    assert.ok(body.length > 600, `${osm}: dragons`);
    for (const side of [-1, 1]) {
      const one = body.filter(p => (p.s - mid) * side > 0), s = one.map(p => Math.abs(p.s - mid)), z = one.map(p => p.z);
      const span = Math.max(...s) - Math.min(...s), tall = Math.max(...z) - Math.min(...z);
      assert.ok(tall < 1.1 && span > 0.95 * tall, `${osm}: ${span.toFixed(2)} long, ${tall.toFixed(2)} tall`);
      assert.ok(Math.max(...one.map(p => p.o)) - Math.min(...one.map(p => p.o)) < 0.4, "in line with the ridge");
    }
  }
});
