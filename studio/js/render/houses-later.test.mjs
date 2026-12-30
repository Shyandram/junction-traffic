// The houses far from where the camera looks are made after the first picture, and end where they would have been.
import assert from "node:assert/strict";
import test from "node:test";
import { drain } from "./deferred.js";
import { buildScenery } from "./scenery.js";
import { readFileSync } from "node:fs";
import { Job } from "./deferred.js";
import { Renderer } from "./renderer.js";

const bytes = a => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
const house = (id, x, y, extra = {}) => ({ id, kind: "yes", variation: (id % 10) / 10, levels: 2 + id % 4, ...extra,
  footprint: [[x, y], [x + 9, y], [x + 9, y + 12], [x, y + 12]] });
// Streets of houses from the middle out, listed so that near and far alternate.
const houses = Array.from({ length: 60 }, (_, i) => house(i + 1, (i % 2 ? 1 : -1) * (i % 3 ? 20 : 340) + i * 11, (i % 5) * 16 + 8));
const place = country => ({ buildings: houses, sidewalks: [], street: { country },
  road_data: { streets: [{ highway: "primary", name: "A", line: [[-400, 0], [1100, 0]] }] } });
const lists = data => JSON.stringify([data.fronts, data.lightBuildings, data.frontages]);

for (const country of ["TW", "GB"]) test(`${country}: near houses first, then the rest, and the same buffers as at once`, () => {
  const whole = buildScenery(place(country), { details: true });
  const first = buildScenery(place(country), { details: true, later: true, near: [0, 0] });
  assert.ok(first.solids.length > 0 && first.solids.length < whole.solids.length * 0.8, "only the near ones yet");
  assert.equal(first.counts.buildings, whole.counts.buildings);
  const houses_ = drain(first.housesSteps());
  for (const key of ["solids", "walls"]) assert.ok(bytes(houses_[key]).equals(bytes(whole[key])), key);
  for (const key of ["solids", "walls"]) assert.ok(bytes(houses_.holding[key]).equals(bytes(whole.holding[key])), `holding ${key}`);
  assert.equal(lists(first), lists(whole));
  const made = drain(first.laterSteps?.() ?? (function* () { return houses_; })());
  assert.ok(bytes(made.solids).equals(bytes(whole.solids)));
  // What waits for the shop signs comes out the same too.
  const a = first.finish(), b = whole.finish();
  assert.ok(bytes(a.front.solids).equals(bytes(b.front.solids)), "fronts");
  assert.deepEqual(a.detail.map(chunk => chunk.make().solids.length), b.detail.map(chunk => chunk.make().solids.length));
});

test("laid out at once from the later steps alone, nothing is missing", () => {
  const whole = buildScenery(place("TW"), { details: true });
  const first = buildScenery(place("TW"), { details: true, later: true, near: [0, 0] });
  const made = drain(first.laterSteps());
  assert.ok(bytes(made.solids).equals(bytes(whole.solids)));
  assert.equal(lists(first), lists(whole));
});

test("the far houses are made one in a step, nearest first", () => {
  const first = buildScenery(place("TW"), { details: true, later: true, near: [0, 0] });
  let steps = 0;
  for (const _ of first.housesSteps()) steps++;
  assert.ok(steps >= 20, `${steps} steps`);
  assert.equal(buildScenery(place("TW"), { details: true, later: true }).housesSteps, null);
});

// The renderer's part, with stand-in meshes.
function stand() {
  const mesh = name => ({ name, gone: false, dispose() { this.gone = true; } });
  const lit = [];
  const renderer = Object.create(Renderer.prototype);
  Object.assign(renderer, { scenerySolids: mesh("solids"), sceneryStreet: mesh("street"), built: { groundZ: 0 }, lightMaps: { setBuildings: list => lit.push(list.length) },
    groundStats: null });
  return { renderer, mesh, lit };
}

test("the far houses take their place, and the pieces beside the road follow them", () => {
  const { renderer, mesh, lit } = stand(), old = [renderer.scenerySolids, renderer.sceneryStreet];
  const made = { solids: mesh("all"), holding: mesh("shutters"), chunks: [{}, {}] };
  const data = { lightBuildings: [1, 2, 3], laterSteps: function* () { yield; return {}; } };
  renderer.stageGround = steps => steps;
  renderer.groundStage = "houses";
  renderer.groundJob = new Job((function* () { yield; return made; })(), result => renderer.showHouses(result, data));
  assert.equal(renderer.finishingWhat, "houses");
  renderer.groundJob.step(Infinity);
  assert.equal(renderer.scenerySolids, made.solids);
  assert.equal(renderer.sceneryStreet, made.holding);
  assert.ok(old.every(item => item.gone));
  assert.equal(renderer.sceneryChunks, made.chunks);
  assert.deepEqual(lit, [3]);
  assert.equal(renderer.finishing, true);
  assert.equal(renderer.finishingWhat, "ground");
});

test("the page says what is still to come", () => {
  const page = readFileSync(new URL("../main.js", import.meta.url), "utf8");
  for (const note of ["遠處的房子", "路邊的地面", "路牌與招牌"]) assert.match(page, new RegExp(`準備畫面：[^"]*${note}`));
});

test("the first picture's houses reach as far as the view does", () => {
  const renderer = Object.create(Renderer.prototype);
  Object.assign(renderer, { built: { bounds: { center: [5, 6], size: 1500 } }, camera: { mode: "orbit", target: [1, 2, 0], distance: 60 } });
  // A town seen whole: the camera not yet framed, so from what it will be framed to.
  renderer.look = { at: null };
  assert.deepEqual(renderer.nearHouses(), { near: [5, 6], reach: 1275 * 1.5 });
  // Held where it is, close in.
  renderer.look = undefined;
  assert.deepEqual(renderer.nearHouses(), { near: [1, 2, 0], reach: 150 });
  // From a seat or behind a car the view is down the street.
  renderer.look = { at: [9, 9], seat: true };
  assert.deepEqual(renderer.nearHouses(), { near: [9, 9], reach: 250 });
  renderer.look = undefined;
  renderer.camera.mode = "ego";
  assert.equal(renderer.nearHouses().reach, 250);
});

test("a reach that takes in every house leaves none to follow", () => {
  assert.equal(buildScenery(place("TW"), { details: true, later: true, near: [0, 0], reach: 5000 }).housesSteps, null);
});
