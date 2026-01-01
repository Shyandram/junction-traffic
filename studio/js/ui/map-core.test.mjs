import assert from "node:assert/strict";
import { test } from "node:test";

import { contrastRatio, createTileLayer, geographic, mercator, PLANE_EXTENT, planeToUnit, tileUrl, unitToPlane, visibleTiles, ZOOM_MS, zoomTransition } from "./map-core.js";

const OSM = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";

// A stand-in for an <img>: records the URL it was given and lets the test decide how each request ends.
function fakeImages() {
  const made = [];
  const createImage = () => {
    const listeners = new Map();
    const image = {
      style: {}, parentNode: null, naturalWidth: 0, requested: null,
      addEventListener(type, handler) { listeners.set(type, handler); },
      remove() { image.parentNode = null; },
      finish(type) { listeners.get(type)?.(); },
    };
    Object.defineProperty(image, "src", { set(value) { image.requested = value; }, get: () => image.requested });
    made.push(image);
    return image;
  };
  const host = { append(node) { node.parentNode = host; } };
  return { made, createImage, host, requested: () => made.filter(image => image.requested) };
}

test("mercator and geographic round-trip within 1e-9, poles clamped", () => {
  for (const [lon, lat] of [[0, 0], [121.312167, 25.006206], [-87.6612638, 41.8560622], [179.9, 85], [-179.9, -85], [-0.1295, 51.5238]]) {
    const [x, y] = mercator(lon, lat);
    assert.ok(x >= 0 && x <= 1 && y >= 0 && y <= 1);
    const [lon2, lat2] = geographic(x, y);
    assert.ok(Math.abs(lon2 - lon) < 1e-9, `lon ${lon}`);
    assert.ok(Math.abs(lat2 - lat) < 1e-9, `lat ${lat}`);
  }
  const [, top] = mercator(0, 90);
  assert.ok(top >= 0 && top < 0.01, "latitude is clamped to the web-mercator limit");
});

test("tile url template substitutes z x y and wraps x around the world", () => {
  assert.equal(tileUrl(OSM, 3, 5, 2), "https://tile.openstreetmap.org/3/5/2.png");
  assert.equal(tileUrl(OSM, 3, -1, 2), "https://tile.openstreetmap.org/3/7/2.png");
  assert.equal(tileUrl(OSM, 3, 8, 2), "https://tile.openstreetmap.org/3/0/2.png");
  assert.equal(tileUrl("https://t.example/{z}/{y}/{x}.jpg", 4, 1, 2), "https://t.example/4/2/1.jpg");
});

test("visibleTiles covers the viewport and nothing else", () => {
  // At zoom 2 the world is 1024 px square; a 600x400 window at the origin needs 3 columns x 2 rows.
  const tiles = visibleTiles(2, 0, 0, 600, 400);
  assert.deepEqual(tiles.map(tile => tile.key).sort(), ["2/0/0", "2/0/1", "2/1/0", "2/1/1", "2/2/0", "2/2/1"]);
  assert.deepEqual(visibleTiles(2, 0, 0, 0, 0), []);
  // Rows beyond the poles never exist; columns beyond the date line wrap.
  const wrapped = visibleTiles(2, -300, -100, 600, 400);
  assert.ok(wrapped.every(tile => tile.row >= 0 && tile.row < 4));
  assert.ok(wrapped.every(tile => /\/[0-3]\/\d\.png$/u.test(tileUrl(OSM, 2, tile.column, tile.row))), "columns past the date line wrap in the url");
  assert.ok(wrapped.some(tile => tile.key.startsWith("2/-")));
  // Nearest to the centre first, so the middle of the screen fills in first.
  assert.ok(tiles[0].distance <= tiles.at(-1).distance);
});

test("tile layer requests only visible tiles and never exceeds the concurrency limit", () => {
  const { made, createImage, host, requested } = fakeImages();
  const layer = createTileLayer(host, { urlTemplate: OSM, createImage, maxInFlight: 3 });
  layer.update(2, 0, 0, 600, 400); // 6 tiles visible
  assert.equal(requested().length, 3, "only maxInFlight requests at once");
  made[0].finish("load");
  assert.equal(requested().length, 4, "one slot freed, one more request");
  // Pan far away: the queue holds only tiles of the new view, so nothing off screen is fetched later.
  layer.update(2, 400, 0, 600, 400);
  for (let i = 0; i < 12; i++) requested().filter(image => !image.done).forEach(image => { image.done = true; image.finish("load"); });
  const urls = new Set(requested().map(image => image.requested));
  assert.ok(urls.size <= 6 + 3, `no prefetch beyond the two views (${urls.size})`);
  for (const url of urls) assert.match(url, /^https:\/\/tile\.openstreetmap\.org\/2\/[0-3]\/[01]\.png$/u);
});

test("tile layer with an empty viewport requests nothing and a missing template is 'none'", () => {
  const { requested, createImage, host } = fakeImages();
  const states = [];
  const layer = createTileLayer(host, { urlTemplate: OSM, createImage, onStatus: state => states.push(state) });
  layer.update(5, 0, 0, 0, 0);
  assert.equal(requested().length, 0);
  const none = createTileLayer(host, { urlTemplate: null, createImage, onStatus: state => states.push(state) });
  none.update(2, 0, 0, 600, 400);
  assert.equal(requested().length, 0, "no basemap configured, no request");
  assert.equal(none.status(), "none");
});

test("tile layer reports offline when every tile fails and online once one loads", () => {
  const { made, createImage, host } = fakeImages();
  const states = [];
  const layer = createTileLayer(host, { urlTemplate: OSM, createImage, maxInFlight: 2, onStatus: state => states.push(state) });
  layer.update(2, 0, 0, 800, 600);
  assert.equal(layer.status(), "loading");
  let guard = 0;
  while (layer.status() === "loading" && guard++ < 50) made.filter(image => image.requested && !image.done).forEach(image => { image.done = true; image.finish("error"); });
  assert.equal(layer.status(), "offline");
  assert.deepEqual(states.filter((state, index) => state !== states[index - 1]), ["loading", "offline"]);
  // A failed tile is not retried while it stays visible (no request storm against a blocked server).
  const before = made.filter(image => image.requested).length;
  layer.update(2, 0, 0, 800, 600);
  assert.equal(made.filter(image => image.requested).length, before);

  const second = fakeImages();
  const online = createTileLayer(second.host, { urlTemplate: OSM, createImage: second.createImage, maxInFlight: 2 });
  online.update(2, 0, 0, 800, 600);
  second.made[0].naturalWidth = 256;
  second.made[0].finish("load");
  assert.equal(online.status(), "online");
});

test("contrastRatio follows the WCAG formula", () => {
  assert.equal(Math.round(contrastRatio("#000000", "#ffffff")), 21);
  assert.equal(contrastRatio("#777777", "#777777"), 1);
  assert.ok(Math.abs(contrastRatio("#767676", "#ffffff") - 4.54) < 0.02);
});

test("map-core: the zoom transition is 150 ms about the anchor, from the old scale to 1, and nothing under reduced motion", () => {
  assert.equal(ZOOM_MS, 150);
  assert.deepEqual(zoomTransition(1, [100, 40], false), { from: "scale(0.5)", origin: "100px 40px", ms: 150 });
  assert.deepEqual(zoomTransition(-1, [10, 20], false), { from: "scale(2)", origin: "10px 20px", ms: 150 });
  assert.deepEqual(zoomTransition(2, [0, 0], false), { from: "scale(0.25)", origin: "0px 0px", ms: 150 });
  assert.deepEqual(zoomTransition(1, [100, 40], true), { from: "", origin: "", ms: 0 }, "prefers-reduced-motion: reduce zooms instantly");
  assert.deepEqual(zoomTransition(0, [1, 1], false), { from: "", origin: "", ms: 0 }, "no zoom, no animation");
});

test("map-core: plane cells map into the unit square the engine pans and zooms, round-trip", () => {
  assert.deepEqual(planeToUnit(0, 0), [0.5, 0.5]);
  for (const [gx, gy] of [[0, 0], [37.5, -12], [-200, 90]]) {
    const [x, y] = planeToUnit(gx, gy);
    assert.ok(x > 0 && x < 1 && y > 0 && y < 1);
    const [bx, by] = unitToPlane(x, y);
    assert.ok(Math.abs(bx - gx) < 1e-9 && Math.abs(by - gy) < 1e-9);
  }
  assert.equal(PLANE_EXTENT, 1024);
});
