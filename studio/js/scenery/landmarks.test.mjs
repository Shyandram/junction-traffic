// The buildings with a model of their own: where the list comes from, what the page says, and that every other building stays as it was.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { PLACES } from "../places.js";
import { Shape } from "../render/landmarks/shape.js";
import { buildScenery as draw } from "../render/scenery.js";
import { attachLandmarks, landmarkWords } from "./landmarks.js";
import { loadScenery } from "./osm-scenery.js";
import { landmarksFor } from "./surroundings.js";

const root = new URL("../../../", import.meta.url), read = path => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const house = (id, x) => ({ id, footprint: [[x, 0], [x + 12, 0], [x + 12, 10], [x, 10]], height: 9, min_height: 0, levels: 2, kind: "yes", variation: 0.3 });
const bytes = array => Buffer.from(array.buffer, array.byteOffset, array.byteLength);

test("the list names buildings by their number on the map; without a list, or for a model that is not there, nothing changes", () => {
  const plain = draw({ buildings: [house(1, 0), house(2, 40)] });
  const buildings = [house(1, 0), house(2, 40)];
  attachLandmarks(buildings, null);
  assert.deepEqual(buildings, [house(1, 0), house(2, 40)]);
  attachLandmarks(buildings, { landmarks: [{ osm: "way/2", model: "no such model", name: "x" }, { osm: "way/9", model: "x", name: "y" }] });
  assert.equal(buildings[0].landmark, undefined);
  assert.equal(buildings[1].landmark.name, "x");
  const drawn = draw({ buildings });
  assert.ok(bytes(drawn.solids).equals(bytes(plain.solids)) && bytes(drawn.walls).equals(bytes(plain.walls)));
});

test("parts that the map has as buildings of their own are drawn by the one model, and no house type is claimed for either", () => {
  const buildings = [{ ...house(1, 0), house: "terrace" }, { ...house(2, 40), house: "terrace" }, { ...house(3, 80), house: "terrace" }];
  attachLandmarks(buildings, { landmarks: [{ osm: "way/1", also: ["way/2"], model: "no such model", name: "x" }] });
  assert.deepEqual(buildings.map(b => b.house), [undefined, undefined, "terrace"]);
  const alone = draw({ buildings: [buildings[0], buildings[2]] }), all = draw({ buildings });
  assert.equal(all.solids.length, alone.solids.length);
  assert.equal(landmarkWords(buildings).split("依公開")[0], "x");
});

test("the page names them and says that what the map does not give is estimated", () => {
  assert.equal(landmarkWords([house(1, 0)]), "");
  const words = landmarkWords([house(1, 0), { ...house(2, 40), landmark: { name: "鐘樓" } }]);
  assert.match(words, /^鐘樓.*推定/);
  const both = landmarkWords([{ ...house(2, 40), landmark: { name: "鐘樓" } }, { ...house(3, 80), landmark: { name: "小廟", look: "assumed" } }]);
  assert.match(readFileSync(new URL("studio/js/main.js", root), "utf8"), /\+ landmarkWords\(data\.buildings\)/);
  assert.match(both, /^鐘樓依公開.*。小廟沒有可用的公開照片.*假設的。$/);
});

test("a colour that is lit at night stays solid, and gives off nothing by day", () => {
  const seen = [], w = { vertex(...v) { seen.push(v); } };
  new Shape(w, { origin: [0, 0], u: [1, 0] }).paint("plain", "#ffffff", 0.5).plate([[0, 0, 0], [1, 0, 0], [1, 0, 1]], { out: [0, 1, 0] });
  const alpha = seen[0][7];
  assert.ok(alpha > 1 && alpha < 1.5, "between solid (1) and lamps, which shine by day too (over 1.5)");
  const shader = readFileSync(new URL("studio/js/render/gl.js", root), "utf8");
  assert.match(shader, /min\(vColor\.a, 1\.0\)/);
  assert.match(shader, /max\(vColor\.a - 1\.0, 0\.0\).*uNight/);
});

const listed = PLACES.filter(place => place.landmarks && existsSync(new URL(place.landmarks, root)));

test("every listed building says where each number comes from, and names open sources", () => {
  for (const place of listed) for (const row of read(place.landmarks).landmarks) {
    for (const [name, { value, basis, how }] of Object.entries({ front: row.front_bearing_deg, ...row.dimensions })) {
      assert.ok([value].flat().every(Number.isFinite) && ["map", "documented", "assumed"].includes(basis) && how, `${row.name} ${name}`);
    }
    for (const part of row.also ?? []) assert.match(part, row.building ? /^bldg_[-0-9a-f]{36}$/ : /^way\/\d+$/);
    assert.ok(row.sources.some(source => source.author) || row.look === "assumed", `${row.name}: no photograph`);
    for (const source of row.sources) {
      assert.match(source.url, /^https:/);
      if (source.author) assert.match(source.licence, /^(CC BY(-SA)? \d\.\d|CC0|Public domain)$/, source.url);
    }
  }
});

test("the seven private records retain the identity and declared terms of each Commons reference",
  { skip: !listed.length && "no local landmark inventories" }, () => {
    const sources = listed.flatMap(place => {
      const file = read(place.landmarks), refs = file.landmarks.flatMap(row => row.sources);
      if (refs.some(s => s.commons_page_id)) assert.match(file.commons_licences_checked, /^\d{4}-\d{2}-\d{2}$/);
      return refs;
    });
    const photos = sources.filter(s => s.url.startsWith("https://commons.wikimedia.org/wiki/File:"));
    assert.equal(listed.length, 7);
    assert.equal(sources.length, 62);
    assert.equal(photos.length, 47);
    for (const source of photos) {
      assert.ok(Number.isSafeInteger(source.commons_page_id) && source.commons_page_id > 0, source.url);
      assert.ok(source.author && source.licence && source.used_for, source.url);
    }
  });

test("a listed building is drawn as its model, on its outline; its neighbours keep every vertex", async t => {
  for (const place of listed) {
    t.mock.method(globalThis, "fetch", async url => ({ ok: true, json: async () => read(decodeURIComponent(String(url).split("/osm-file/")[1])) }));
    const origin = { lat: place.lat, lon: place.lon };
    assert.equal(landmarksFor(origin), place.landmarks);
    const { buildings } = await loadScenery(`/studio-api/osm-file/${encodeURIComponent(place.snapshots[0].path)}`, { map: { lanes: [], coordinate_frame: { origin } } });
    for (const row of read(place.landmarks).landmarks) {
      const own = buildings.find(b => b.landmark?.name === row.name);
      assert.equal(row.building ? own.id : `way/${own.id}`, row.building ?? row.osm); // of the city model, or of the map
      assert.deepEqual(buildings.filter(b => b.landmark?.drawn_with === (row.osm ?? row.building)).map(b => row.osm ? `way/${b.id}` : b.id), row.also ?? []);
      const without = { ...own, landmark: undefined }, [x, y] = own.footprint[0], other = { ...house(1, 0), footprint: house(1, 0).footprint.map(([a, b]) => [a + x + 90, b + y]) };
      const [before, after, alone] = [[other, without], [other, own], [other]].map(list => draw({ buildings: list }).solids);
      assert.ok(!bytes(before).equals(bytes(after)), row.name);
      assert.equal(draw({ buildings: [own] }).lightBuildings[0].min_height, row.dimensions.open_below?.value ?? 0, `${row.name}: street light passes only where it is open below`);
      const rows = solids => { const out = []; for (let i = 0; i < solids.length; i += 10) out.push(solids.subarray(i, i + 10).join()); return out; };
      const all = new Set(rows(after));
      assert.ok(rows(alone).every(v => all.has(v)), `${row.name}: a neighbour changed`);
      const box = k => [Math.min(...own.footprint.map(p => p[k])) - 3.5, Math.max(...own.footprint.map(p => p[k])) + 3.5], [xs, ys] = [box(0), box(1)];
      let count = 0; // with the measured building behind it, where the model is only its front
      for (let i = 0; i < after.length; i += 10) {
        const p = after.subarray(i, i + 10);
        assert.ok(p.every(Number.isFinite), row.name);
        if (p[0] < x + 80) { assert.ok(p[0] > xs[0] && p[0] < xs[1] && p[1] > ys[0] && p[1] < ys[1] && p[2] > -0.1, `${row.name} reaches ${p.slice(0, 3)}`); count++; }
      }
      assert.ok(count / 3 > 500 && count / 3 < (row.building ? 32_000 : 25_000), `${row.name}: ${count / 3} triangles`);
    }
  }
});

test("a place opens without its landmarks file, as in the public copy: every building plain, and no word of a model", async t => {
  const info = t.mock.method(console, "info", () => {});
  const privateList = PLACES.some(row => row.landmarks);
  const maps = PLACES.filter(row => row.snapshots.length && (!privateList || row.landmarks) &&
    existsSync(new URL(row.snapshots[0].path, root)));
  assert.ok(maps.length, "expected at least one map");
  for (const place of maps) {
    const asked = [], open = async missing => {
      t.mock.method(globalThis, "fetch", async url => {
        const path = decodeURIComponent(String(url).split("/osm-file/")[1]);
        asked.push(path);
        return path === place.landmarks && missing ? { ok: false, status: 404, json: async () => ({ error: "not found" }) }
          : { ok: true, json: async () => path === place.landmarks ? { landmarks: [] } : read(path) };
      });
      return loadScenery(`/studio-api/osm-file/${encodeURIComponent(place.snapshots[0].path)}`, { map: { lanes: [], coordinate_frame: { origin: { lat: place.lat, lon: place.lon } } } });
    };
    const without = await open(true);
    if (!privateList) {
      // A filtered public list never asks for a private inventory, even a missing one.
      assert.ok(landmarksFor({ lat:place.lat, lon:place.lon }) == null, place.id);
      assert.equal(asked.some(path => path.endsWith("/landmarks.json")), false, place.id);
      assert.ok(without.buildings.every(building => !building.landmark), place.id);
      assert.equal(landmarkWords(without.buildings), "", place.id);
      continue;
    }
    const none = await open(false);
    assert.ok(asked.includes(place.landmarks), place.id);
    assert.ok(without.buildings.length > 50 && without.buildings.every(b => !b.landmark), place.id);
    assert.deepEqual(without.buildings, none.buildings, `${place.id}: as if no building were listed`);
    assert.equal(landmarkWords(without.buildings), "", place.id);
  }
  if (privateList) assert.ok(info.mock.callCount() > 0);
});
