import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { drain, Job, JOB_BUDGET_MS, NEXT_FRAME } from "./deferred.js";
import { buildScenery } from "./scenery.js";
import { Renderer } from "./renderer.js";
import { uploadSteps, UPLOAD_PIECE } from "./upload-steps.js";
import { STRIDE } from "./geometry.js";
import { pocketSteps, pockets } from "../scenery/pockets.js";

// Two halves of a road 2 m apart with their kerbs, and a pavement mapped apart beside one of them.
const road = (y0, y1) => ({ id: y0, highway: "primary", surface: "asphalt", left: [[0, y1], [200, y1]], right: [[0, y0], [200, y0]], centre: [[0, (y0 + y1) / 2], [200, (y0 + y1) / 2]] });
const kerb = (inner, outer) => ({ inner: [[0, inner], [200, inner]], outer: [[0, outer], [200, outer]] });
const carriageway = () => ({ roads: [road(0, 6), road(8, 14)], joins: [], discs: [], areas: [], paint: [], kerbs: [kerb(6, 6.15), kerb(8, 7.85)], contains: () => false });
const town = () => ({ sidewalks: [{ line: [[0, -3], [100, -3], [200, -3]], width: 2 }] });
const count = (data, at) => { let n = 0; for (let o = 0; o < data.length; o += STRIDE) if (at(data[o], data[o + 1], data[o + 2])) n++; return n; };
const bytes = a => Buffer.from(a.buffer, a.byteOffset, a.byteLength);

test("what follows the first picture ends in the same buffers, byte for byte, as building at once", () => {
  const whole = buildScenery(town(), { carriageway: carriageway() });
  const first = buildScenery(town(), { carriageway: carriageway(), later: true });
  const made = drain(first.laterSteps());
  for (const key of ["flat", "solids", "walls"]) assert.ok(bytes(made[key]).equals(bytes(whole[key])), key);
  assert.deepEqual(made.chunks, whole.chunks);
  assert.equal(made.medianStrips, 1);
  assert.equal(first.counts.medianStrips, 1);
});

test("the first picture has the road, its kerb and a plain surface where the pavement will be; the rest follows", () => {
  const first = buildScenery(town(), { carriageway: carriageway(), later: true });
  const asphalt = (x, y, z) => Math.abs(z - 0.004) < 1e-4 && y >= 0 && y <= 6;
  assert.ok(count(first.flat, asphalt) > 0, "the road");
  assert.ok(count(first.solids, (x, y, z) => z > 0.05 && y >= 6 && y <= 6.2) > 0, "its kerb line");
  assert.ok(count(first.flat, (x, y, z) => Math.abs(z - 0.0033) < 1e-5 && y >= -4 && y <= -2) > 0, "plain surface under the pavement to come");
  assert.equal(count(first.solids, (x, y) => y >= -4.1 && y <= -1.9), 0, "no pavement yet");
  assert.equal(count(first.solids, (x, y, z) => z > 0.05 && y > 6.5 && y < 7.5), 0, "no strip yet");
  const made = drain(first.laterSteps());
  assert.ok(count(made.solids, (x, y) => y >= -4.1 && y <= -1.9) > 0, "the pavement");
  assert.equal(count(made.flat, (x, y, z) => Math.abs(z - 0.0033) < 1e-5), 0, "the plain surface is gone");
});

test("the slow pieces are made in many small steps", () => {
  const steps = it => { let n = 0; while (!it.next().done) n++; return n; };
  const many = Array.from({ length: 600 }, (_, i) => [[i * 3, 0], [i * 3 + 2.5, 0], [i * 3 + 2.5, 600], [i * 3, 600]]);
  assert.ok(steps(pocketSteps(many)) > 30, "the slot grid");
  assert.deepEqual(drain(pocketSteps(many)).length, pockets(many).length);
  const long = { sidewalks: [{ line: [[0, -3], [2000, -3]], width: 2 }] };
  assert.ok(steps(buildScenery(long, { later: true, carriageway: carriageway() }).laterSteps()) > 100, "a long pavement");
});

// A graphics context that keeps what each buffer was given.
function fakeGl() {
  const held = new Map(), sizes = [];
  let bound = null;
  return { held, sizes, ARRAY_BUFFER: 1, STATIC_DRAW: 2,
    bindBuffer: (_, buffer) => { bound = buffer; },
    bufferData: (_, size) => { held.set(bound, new Float32Array(size / 4)); },
    bufferSubData: (_, at, array, from, length) => { sizes.push(length); held.get(bound).set(array.subarray(from, from + length), at / 4); } };
}

test("a large buffer goes to the graphics card in pieces, a break after each, and arrives whole", () => {
  const gl = fakeGl(), array = Float32Array.from({ length: UPLOAD_PIECE * 2 + 7 }, (_, i) => i % 1000);
  let breaks = 0;
  for (const _ of uploadSteps(gl, "buffer", array)) breaks++;
  assert.deepEqual(gl.sizes, [UPLOAD_PIECE, UPLOAD_PIECE, 7]);
  assert.ok(breaks >= 3);
  assert.ok(bytes(gl.held.get("buffer")).equals(bytes(array)));
  assert.ok(UPLOAD_PIECE * 4 <= 1 << 20, "no piece over a megabyte");
});

test("one piece a frame goes to the graphics card while frames are quick; a picture asked for now waits for them all", () => {
  let done = 0;
  const job = () => new Job((function* () { for (let i = 0; i < 3; i++) yield* uploadSteps(fakeGl(), "buffer", new Float32Array(4)); })(), () => done++, () => 0);
  const framed = job();
  let frames = 1;
  while (!framed.step(JOB_BUDGET_MS)) frames++;
  assert.equal(frames, 7); // each of the six calls ends its frame
  assert.equal(job().step(JOB_BUDGET_MS + 1), true, "slow frames take several (deferred.test.mjs)");
  assert.equal(job().step(Infinity), true);
  assert.equal(done, 3);
  assert.equal(typeof NEXT_FRAME, "symbol");
});

// The renderer's part, with stand-in meshes.
function stand() {
  const drawn = [], mesh = name => ({ name, count: 100, gone: false, dispose() { this.gone = true; },
    upload: () => assert.fail(`${name}: uploaded again in one go`),
    draw() { drawn.push([name, "all"]); }, drawRange(first, count) { drawn.push([name, first, count]); } });
  const renderer = Object.create(Renderer.prototype);
  Object.assign(renderer, { sceneryFlat: mesh("flat"), scenerySolids: mesh("solids"), sceneryCounts: { medianStrips: 0 } });
  const made = name => ({ solids: mesh(name), chunks: [], medianStrips: 2, splice: { at: 30 * STRIDE, skip: 10 * STRIDE, pieces: mesh(`${name} pieces`) } });
  return { renderer, drawn, made };
}

test("the finished pieces replace the first ones, and until then the scenery counts as unfinished", () => {
  const { renderer, drawn, made } = stand(), old = renderer.scenerySolids, done = made("new");
  let told = 0;
  renderer.onGround = () => told++;
  renderer.groundJob = new Job((function* () { yield; yield; return done; })(), result => renderer.showGround(result));
  assert.equal(renderer.finishing, true);
  renderer.drawSceneryFlat();
  assert.deepEqual(drawn.splice(0), [["flat", "all"]]);
  renderer.finishScenery(); // what a picture asked for now does
  assert.equal(renderer.finishing, false);
  assert.equal(renderer.scenerySolids, done.solids);
  assert.equal(old.gone, true);
  assert.equal(renderer.sceneryCounts.medianStrips, 2);
  assert.equal(told, 1);
  // The flat layer is not sent again: what was under the road meanwhile is passed over, the pieces drawn in its place.
  renderer.drawSceneryFlat();
  assert.deepEqual(drawn, [["flat", 0, 30], ["new pieces", "all"], ["flat", 40, 60]]);
});

test("a change of place midway leaves nothing of the old place's pieces", () => {
  const code = readFileSync(new URL("./renderer.js", import.meta.url), "utf8");
  // Every build of the scenery layer, and clearing it, first drops what was waiting to be shown.
  assert.equal(code.match(/this\.dropGround\(\);/g).length, 2);
  const { renderer, made } = stand(), half = made("old");
  renderer.staged = [half.solids, half.splice.pieces];
  renderer.sceneryFlatSplice = made("shown").splice;
  const shown = renderer.sceneryFlatSplice.pieces;
  renderer.groundJob = new Job((function* () { yield; })(), () => {});
  renderer.dropGround();
  assert.ok(half.solids.gone && half.splice.pieces.gone && shown.gone);
  assert.equal(renderer.sceneryFlatSplice, null);
  assert.equal(renderer.groundJob, null);
});

test("a picture is not counted as finished, to a script or in the loading note, while pieces are still to come", () => {
  const page = readFileSync(new URL("../main.js", import.meta.url), "utf8");
  assert.match(page, /scenery: [^\n]*!renderer\.finishing/);
  assert.match(page, /lookLoading[^\n]*!renderer\.finishing/);
});
