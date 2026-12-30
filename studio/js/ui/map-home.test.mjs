import assert from "node:assert/strict";
import { test } from "node:test";

import { missingPlaces } from "../../../research/private-places.mjs";
import { PLACES } from "../places.js";
import { contrastRatio } from "./map-core.js";
import { pinOrder, readTheme, saveTheme, searchPlaces, showsStartLayout, THEMES, THEME_KEY, zoomForBounds } from "./map-home.js";

test("map-home: pins are ordered north to south, then west to east, then by id", () => {
  assert.deepEqual(pinOrder(PLACES).map(place => place.id), [
    "place-oxford-the-plain", "place-st-albans", "place-london-bloomsbury", "place-london-hammersmith", "place-oak-park",
    "place-chicago-pilsen", "place-tokyo-ginza", "place-taipei-songjiang", "place-a05", "place-hsinchu-station", "place-bridge-tunnel",
    "place-taichung-route300", "place-taichung-yingcai", "place-cishan"].filter(id => !missingPlaces().includes(id)));
  // Latitudes within 0.01 degrees count as one row; inside a row the west comes first, equal places fall back to id.
  const rows = pinOrder([
    { id: "b", lat: 10.004, lon: 5 }, { id: "a", lat: 10.0, lon: 5 }, { id: "w", lat: 10.009, lon: -3 }, { id: "n", lat: 20, lon: 90 }]);
  assert.deepEqual(rows.map(row => row.id), ["n", "w", "a", "b"]);
  assert.deepEqual(pinOrder([]), []);
});

test("map-home: pinOrder does not mutate its input", () => {
  const before = PLACES.map(place => place.id);
  pinOrder(PLACES);
  assert.deepEqual(PLACES.map(place => place.id), before);
});

test("map-home: local search ranks name matches before other matches and never calls the network", () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error("search must not use the network"); };
  try {
    assert.deepEqual(searchPlaces(PLACES, "london").map(place => place.id).sort(), ["place-london-bloomsbury", "place-london-hammersmith"]);
    assert.deepEqual(searchPlaces(PLACES, "桃園").map(place => place.id), ["place-a05"]);
    assert.deepEqual(searchPlaces(PLACES, "  "), []);
    assert.deepEqual(searchPlaces(PLACES, "zzzz"), []);
    // "台中" is in two names; "路口" is in a name for one and in a summary for others: name matches first.
    const ranked = searchPlaces(PLACES, "路口").map(place => place.id);
    assert.equal(ranked[0], "place-taichung-yingcai");
    assert.ok(ranked.length > 1, "summary matches follow the name match");
  } finally { globalThis.fetch = originalFetch; }
});

test("map-home: ink theme text and pin colours meet 4.5:1 against their backgrounds", () => {
  const ink = THEMES.ink;
  for (const [foreground, background] of [["text", "paper"], ["text", "panel"], ["muted", "panel"], ["muted", "paper"],
    ["pin", "paper"], ["pin", "panel"], ["onAccent", "accent"], ["text", "veil"]]) {
    const ratio = contrastRatio(ink[foreground], ink[background]);
    assert.ok(ratio >= 4.5, `${foreground} on ${background} is ${ratio.toFixed(2)}`);
  }
  assert.match(ink.tileFilter, /grayscale\(1\) sepia\(0\.18\) contrast\(1\.05\) brightness\(1\.04\)/u, "the filter from the spec, section 4.3");
  assert.equal(ink.paper, "#f4f1ea");
});

test("map-home: zoomForBounds fits a bounding box in the viewport and falls back to street level for a point", () => {
  const box = { minlat: -0.05, maxlat: 0.05, minlon: -0.05, maxlon: 0.05 };
  assert.equal(zoomForBounds(box, 1000, 800), 13);
  assert.equal(zoomForBounds({ minlat: -80, maxlat: 80, minlon: -179, maxlon: 179 }, 1000, 800), 2);
  assert.equal(zoomForBounds({ minlat: 1, maxlat: 1, minlon: 2, maxlon: 2 }, 1000, 800), 15);
  assert.equal(zoomForBounds(undefined, 1000, 800), 15);
  assert.ok(zoomForBounds(box, 300, 200) < 13, "a smaller viewport zooms out");
});

test("map-home: the full-screen start layout shows only before a scene loads, outside ?home=0, until the workbench is asked for", () => {
  assert.equal(showsStartLayout({ compact: false, sceneLoaded: false, workbench: false }), true);
  assert.equal(showsStartLayout({ compact: true, sceneLoaded: false, workbench: false }), false, "?home=0 keeps the workbench");
  assert.equal(showsStartLayout({ compact: false, sceneLoaded: true, workbench: false }), false, "a loaded scene brings the workbench back");
  assert.equal(showsStartLayout({ compact: false, sceneLoaded: false, workbench: true }), false, "the scene library or a drawer brings the workbench back");
});

test("map-home: night and blueprint themes meet 4.5:1 for text and pins, and night has the section 4.3 filter and colours", () => {
  for (const name of ["night", "blueprint"]) {
    const theme = THEMES[name];
    for (const [foreground, background] of [["text", "paper"], ["text", "panel"], ["muted", "panel"], ["muted", "paper"],
      ["pin", "paper"], ["pin", "panel"], ["onAccent", "accent"], ["text", "veil"]]) {
      const ratio = contrastRatio(theme[foreground], theme[background]);
      assert.ok(ratio >= 4.5, `${name}: ${foreground} on ${background} is ${ratio.toFixed(2)}`);
    }
  }
  assert.equal(THEMES.night.paper, "#0f141a");
  assert.equal(THEMES.night.pin, "#ffb454");
  assert.equal(THEMES.night.text, "#cdd6df");
  assert.equal(THEMES.night.tileFilter, "invert(1) hue-rotate(180deg) grayscale(0.55) brightness(0.82) contrast(0.95)");
  assert.equal(THEMES.blueprint.paper, "#12355b");
  assert.deepEqual(Object.keys(THEMES.ink).sort(), Object.keys(THEMES.night).sort(), "every theme sets the same variables");
  assert.deepEqual(Object.keys(THEMES.ink).sort(), Object.keys(THEMES.blueprint).sort());
});

function fakeStorage(initial = {}, { failGet = false, failSet = false } = {}) {
  const data = new Map(Object.entries(initial));
  return { data, getItem: key => { if (failGet) throw new Error("blocked"); return data.has(key) ? data.get(key) : null; },
    setItem: (key, value) => { if (failSet) throw new Error("quota"); data.set(key, String(value)); } };
}

test("map-home: the chosen theme is remembered in localStorage, and a missing, blocked or odd store falls back to ink without throwing", () => {
  const storage = fakeStorage();
  assert.equal(readTheme(storage), "ink", "nothing saved yet");
  assert.equal(saveTheme("night", storage), true);
  assert.equal(storage.data.get(THEME_KEY), "night");
  assert.equal(readTheme(storage), "night");
  assert.equal(readTheme(fakeStorage({ [THEME_KEY]: "blueprint" })), "ink", "blueprint is the atlas's own theme, never a saved choice");
  assert.equal(readTheme(fakeStorage({ [THEME_KEY]: "neon" })), "ink");
  assert.equal(readTheme(fakeStorage({ [THEME_KEY]: "night" }, { failGet: true })), "ink", "a blocked read does not throw");
  assert.equal(saveTheme("night", fakeStorage({}, { failSet: true })), false, "a blocked write does not throw");
  assert.equal(saveTheme("blueprint", storage), false, "only ink and night are saved");
  assert.equal(readTheme(null), "ink");
  assert.equal(readTheme(undefined), "ink");
  assert.equal(THEME_KEY, "junction-studio.map-theme");
});
