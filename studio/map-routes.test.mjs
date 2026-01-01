import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";

import { PLACES } from "./js/places.js";
import { createMapRoutes, tileConfig } from "./map-routes.mjs";

const OSM_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";

test("map-routes: default tile config is the OSM standard URL with the attribution", () => {
  const config = tileConfig({});
  assert.deepEqual(config, { url: OSM_URL, attribution: "© OpenStreetMap contributors", maxZoom: 19 });
});

test("map-routes: environment variables override the tile source", () => {
  const config = tileConfig({ JUNCTION_TILE_URL: "https://tiles.example.org/{z}/{x}/{y}.png", JUNCTION_TILE_ATTRIBUTION: "© Example", JUNCTION_TILE_MAXZOOM: "17" });
  assert.deepEqual(config, { url: "https://tiles.example.org/{z}/{x}/{y}.png", attribution: "© Example", maxZoom: 17 });
});

test("map-routes: a URL missing {z}, {x} or {y}, or not http(s), is rejected", () => {
  for (const url of ["https://tiles.example.org/{x}/{y}.png", "https://tiles.example.org/{z}/{y}.png", "https://tiles.example.org/{z}/{x}.png", "ftp://t/{z}/{x}/{y}", "not a url"]) {
    assert.throws(() => tileConfig({ JUNCTION_TILE_URL: url }), /JUNCTION_TILE_URL/u, url);
  }
  assert.throws(() => tileConfig({ JUNCTION_TILE_MAXZOOM: "40" }), /JUNCTION_TILE_MAXZOOM/u);
});

test("map-routes: JUNCTION_TILE_URL=none means no basemap (the public default)", () => {
  assert.equal(tileConfig({ JUNCTION_TILE_URL: "none" }).url, null);
});

async function withServer(env, work) {
  const handler = createMapRoutes({ root: new URL("../", import.meta.url).pathname, env });
  const send = (response, status, body) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(body)); };
  const server = createServer((request, response) => {
    const route = new URL(request.url, "http://x").pathname.slice("/studio-api".length);
    handler(request, response, route, send).then(done => { if (!done) send(response, 404, { error: "nope" }); }, error => send(response, 500, { error: error.message }));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  try {
    await work(async (path, method = "GET") => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/studio-api${path}`, { method });
      return { status: response.status, body: await response.json() };
    });
  } finally { await new Promise(done => server.close(done)); }
}

test("map-routes: GET /map/config returns the tile config and ignores other routes", async () => {
  await withServer({}, async get => {
    const { status, body } = await get("/map/config");
    assert.equal(status, 200);
    assert.deepEqual(body.tiles, { url: OSM_URL, attribution: "© OpenStreetMap contributors", maxZoom: 19 });
    assert.equal((await get("/status")).status, 404, "other routes fall through");
    assert.equal((await get("/map/config", "POST")).status, 404, "GET only");
  });
});

test("map-routes: GET /map/places lists the places with snapshotAvailable per snapshot", async () => {
  await withServer({}, async get => {
    const { body } = await get("/map/places");
    assert.equal(body.places.length, PLACES.length);
    const a05 = body.places.find(place => place.id === "place-a05");
    assert.deepEqual(a05.snapshots.map(snapshot => snapshot.available), [true, true]);
    assert.equal(body.places.find(place => place.id === "place-taichung-yingcai").snapshots.length, 0);
  });
});

test("map-routes: createMapRoutes fails fast on a bad tile URL", () => {
  assert.throws(() => createMapRoutes({ root: "/", env: { JUNCTION_TILE_URL: "https://x/{z}" } }), /JUNCTION_TILE_URL/u);
});

test("map-routes: GET /map/snapshot serves only the manifest's known snapshot paths", async () => {
  await withServer({}, async get => {
    const known = PLACES.find(place => place.id === "place-a05").snapshots[0].path;
    const ok = await get(`/map/snapshot?path=${encodeURIComponent(known)}`);
    assert.equal(ok.status, 200);
    assert.ok(Array.isArray(ok.body.elements), "the OSM snapshot JSON comes back as it is");
    for (const path of ["../../etc/passwd", "research/fixtures/place-a05/sources.json", "research/fixtures/place-a05/osm.json/../README.md", "/etc/passwd",
      "studio/server.mjs", "research/fixtures/place-taichung-yingcai/osm.json", "", "research/fixtures/place-a05/osm.json "]) {
      const refused = await get(`/map/snapshot?path=${encodeURIComponent(path)}`);
      assert.equal(refused.status, 404, `refused: ${JSON.stringify(path)}`);
    }
    assert.equal((await get("/map/snapshot")).status, 404, "no path at all");
    assert.equal((await get(`/map/snapshot?path=${encodeURIComponent(known)}`, "POST")).status, 404, "GET only");
  });
});

test("map-routes: GET /map/interchanges reports the registry when the branch has one and says so when it does not", async () => {
  const registry = { listTemplates: () => [{ type: "diamond", gated: true, status: "pass", status_note: "ok" }, { type: "spui", gated: false, status: "structure-only", status_note: "n" }] };
  const run = async (loadRegistry, check) => {
    const handler = createMapRoutes({ root: new URL("../", import.meta.url).pathname, env: {}, loadRegistry });
    const send = (response, status, body) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(body)); };
    const server = createServer((request, response) => handler(request, response, new URL(request.url, "http://x").pathname.slice("/studio-api".length), send)
      .then(done => { if (!done) send(response, 404, {}); }));
    await new Promise(done => server.listen(0, "127.0.0.1", done));
    try { await check(await (await fetch(`http://127.0.0.1:${server.address().port}/studio-api/map/interchanges`)).json()); }
    finally { await new Promise(done => server.close(done)); }
  };
  await run(async () => registry, body => {
    assert.equal(body.registry, true);
    assert.deepEqual(body.types.map(type => [type.type, type.status]), [["diamond", "pass"], ["spui", "structure-only"]]);
    assert.deepEqual(body.runnable, [], "no Studio entry runs an interchange type yet");
  });
  await run(async () => null, body => assert.deepEqual(body, { registry: false, types: [], runnable: [] }));
  await run(async () => { throw new Error("broken module"); }, body => assert.equal(body.registry, false, "a registry that fails to load is reported as absent, not a 500"));
});
