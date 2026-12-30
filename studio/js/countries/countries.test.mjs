import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { COUNTRIES, NONE, QUESTIONS, countryData, whichCountry } from "./index.js";
import { lineRules } from "../render/imported-lines.js";
import { houseWords } from "../scenery/house-types.js";
import { WeatherModel } from "../../../physics/weather.js";

const FILES = [...COUNTRIES, countryData("other"), NONE];

test("every country file answers every question, and no more", () => {
  for (const data of FILES) {
    assert.deepEqual(QUESTIONS.filter(key => !Object.hasOwn(data, key) || data[key] === undefined && key !== "arrowSetback_m"), [], `${data.name} leaves a question out`);
    assert.deepEqual(Object.keys(data).filter(key => !QUESTIONS.includes(key)), [], `${data.name} has an unknown key`);
  }
});

test("the parts of an answer are all there too", () => {
  const parts = ["signalPlan", "priority", "crossing", "basis", "cycleCrossing", "cycleLane", "cycleMarks", "road", "signs", "fleet", "beacon", "trees", "abroad", "bodies", "hoarding"];
  for (const key of parts) {
    const answered = FILES.filter(data => data[key] !== null);
    for (const data of answered) assert.deepEqual(Object.keys(data[key]).sort(), Object.keys(answered[0][key]).sort(), `${data.name}: ${key}`);
  }
});

test("one function says which country; its three answers differ where today's outlines did", () => {
  const at = (lat, lon, driving_side) => { const { code, inside, law, paint } = whichCountry({ lat, lon, driving_side }); return [code, inside, law, paint]; };
  assert.deepEqual(at(25.04, 121.53, "right"), ["TW", "TW", "TW", "TW"]);
  assert.deepEqual(at(51.52, -0.13, "left"), ["GB", "GB", "GB", "GB"]);
  assert.deepEqual(at(41.86, -87.66, "right"), ["US", "US", "US", "US"]);
  assert.deepEqual(at(23.57, 119.58, "right"), ["TW", null, "TW", "TW"]);      // Penghu
  assert.deepEqual(at(54.6, -5.93, "left"), ["GB", null, null, "GB"]);         // Belfast
  assert.deepEqual(at(21.3, -157.86, "right"), ["other", null, "US", "TW"]);   // Honolulu
  assert.deepEqual(at(43.65, -79.38, "right"), ["other", null, null, "US"]);   // Toronto borrows American layout
  assert.deepEqual(at(35.68, 139.76, "left"), ["JP", null, null, "TW"]);       // Tokyo: looks only, importer and package as before
  assert.deepEqual(at(26.21, 127.68, "left"), ["JP", null, null, "TW"]);       // Naha
  assert.deepEqual(at(37.57, 126.98, "right"), ["other", null, null, "TW"]);   // Seoul keeps the other side
  assert.deepEqual(at(36.02, 129.37, "right"), ["other", null, null, "TW"]);   // Pohang and Vladivostok stand in Japan's box
  assert.deepEqual(at(43.12, 131.89, "right"), ["other", null, null, "TW"]);   // and keep right, so they are not Japan
  assert.deepEqual(at(NaN, NaN), [null, null, null, "TW"]);
  assert.equal(lineRules({}), "TW");
});

test("a country with no file is neutral and the page says so", () => {
  const other = countryData("other");
  assert.equal(other.yellowLines, false);
  assert.equal(other.abroad, null);
  assert.match(other.note, /沒有專屬資料/);
  assert.match(houseWords({ buildings: [{}], street: { country: "other" } }), /沒有自己的房屋類型/);
  assert.equal(countryData("KR"), NONE, "a code with no file has no data");
});

test("an unknown weather name is an error", () => {
  assert.throws(() => new WeatherModel({ condition: "rian" }), /Unknown weather/);
  assert.throws(() => new WeatherModel().transitionTo("monsoon", 0), /Unknown weather/);
  assert.throws(() => new WeatherModel({ timeline: [{ t: 0, condition: "sunny-ish" }] }), /Unknown weather/);
  assert.doesNotThrow(() => new WeatherModel({ condition: "rain" }));
});

// Country codes are written in countries/ and places.js only. What is left elsewhere, and why:
const EXCEPTIONS = {
  "studio/js/scenery/house-types.js": "each house type and town names its country (design section 5)",
  "studio/js/render/imported-lines.js": "the three road-paint rule books, one branch each",
  "studio/js/render/road-markings.js": "bus lane setbacks of the British rule book",
  "studio/js/render/bus-lane-marks.js": "bus lane paint of the British rule book",
  "studio/js/ui/director-tools.js": "the label of a data source (US data), not a place",
};
// Not looked at: the corridor, AMIT and Ankeng research programs are studies of Taiwan's junctions, not how a place is handled.
const SKIP = /\.test\.mjs$|\/countries\/|\/vendor\/|studio\/js\/places\.js$|research\/(corridor|amit|ankeng)/;
const CODE = /(["'`])(TW|GB|US|JP)\1|(?<![\w.])(TW|GB|US|JP)\s*:(?!:)|\.(TW|GB|US|JP)\b/;
const code = text => text.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map(line => line.replace(/(^|\s)\/\/.*$/, "")).join("\n");

test("no country code outside countries/ and places.js", () => {
  assert.match(code('const a = x === "GB"; // "US"'), CODE);
  assert.doesNotMatch(code('  // "US"\n const gbx = 1;'), CODE);
  const root = new URL("../../../", import.meta.url);
  const walk = (dir, deep) => readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? deep ? walk(`${dir}${entry.name}/`, deep) : [] : /\.(js|mjs)$/.test(entry.name) ? [`${dir}${entry.name}`] : []);
  const files = [...walk("studio/js/", true), ...walk("studio/lab/", true), ...walk("studio/", false), ...walk("research/", false), ...walk("port/", true), ...walk("physics/", true)];
  const found = files.filter(file => !SKIP.test(file) && CODE.test(code(readFileSync(new URL(file, root), "utf8"))));
  assert.deepEqual(found.filter(file => !EXCEPTIONS[file]), [], "move the value into studio/js/countries/");
  assert.deepEqual(Object.keys(EXCEPTIONS).filter(file => !found.includes(file)), [], "exception no longer needed");
});

// What reaches a simulation package is what a country with no file has: Japan's driving rules are the user's to decide.
test("Japan changes looks only", () => {
  const japan = countryData("JP"), other = countryData("other");
  for (const key of ["side", "units", "zone", "timing", "walk", "signalPlan", "priority", "crossing", "laneDropTurns", "basis", "lines", "road",
    "wreck", "demand", "mix", "guide", "arrowSetback_m", "paintAsMapped", "crossingTags", "crossingsAsMapped"]) assert.equal(japan[key], other[key], key);
  assert.deepEqual([japan.outline.inside, japan.outline.outlying], [null, []]);
});
