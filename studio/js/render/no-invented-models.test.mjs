import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { buildScenery } from "./scenery.js";
import { EffectsLayer } from "./effects.js";
import { AGENT_VS } from "./gl.js";
import { generateProps, sceneryProps } from "./props.js";
import { MeshBuilder, STRIDE } from "./geometry.js";
import { Renderer } from "./renderer.js";
import { buildScene } from "./scene-builder.js";

// User rule 2026-12-23: no unrealistic models. What has no realistic model yet is not drawn, and nothing the core did not compute is added.
const road = road_class => ({ map: { lanes: [{ id: "a", width_m: 3.5, road_class, centerline_m: [[-300, 0, 0], [300, 0, 0]] }] } });

test("no invented buildings, trees, shrubs or poles stand beside any road class", () => {
  for (const roadClass of ["town", "urban", "rural", "road", "mountain", "bridge", "freeway", "ramp", "parking"]) {
    const scene = road(roadClass);
    assert.deepEqual(Object.keys(generateProps(scene, buildScene(scene)).instances), ["streetlight"], roadClass);
  }
});

test("a real place gets only the street lamps its map has", () => {
  const scene = road("town"), built = buildScene(scene);
  assert(generateProps(scene, built).instances.streetlight.length > 0);
  assert.equal(generateProps(scene, built, { streetlights: false }).lamps.length, 0);
  const props = sceneryProps({ trees: [{ position: [5, 5], height: 9 }], lamps: [{ position: [0, 6] }] }, null, 0);
  assert.deepEqual(Object.keys(props.instances), ["streetlight"]);
  assert.equal(props.instances.streetlight.length, 16);
});

const layer = () => Object.assign(Object.create(EffectsLayer.prototype), { passes: [0, 1].map(() => ({ data: new Float32Array(6000 * 60), count: 0 })) });

test("a contact throws no invented dust, chips, glass or sparks", () => {
  const bursts = [{ id: "c", position: [0, 0, 1], time: 0, speed: 20, kind: "head_on", ground: 0 }];
  assert.equal(layer().build({ time: 0.5, bursts, fires: [] }, [], 1, "high"), 0);
  const sliding = { id: "m", type: "motorcycle", position_m: [0, 0, 0], roll_rad: 1.5, velocity_mps: [9, 0, 0] };
  assert.equal(layer().build({ time: 0.5, fires: [] }, [sliding], 1, "high"), 0);
});

test("smoke the core accounts for is still drawn", () => {
  const agent = { id: "v", type: "car", position_m: [0, 0, 0], velocity_mps: [10, 0, 0], skid: 1 };
  assert(layer().build({ time: 0.5, fires: [] }, [agent], 1, "high") > 0);
});

test("dents follow the crush depth only, without random shape", () => {
  const dent = AGENT_VS.slice(AGENT_VS.indexOf("if (dmg > 0)"), AGENT_VS.indexOf("scuff = clamp"));
  assert(dent.length > 100);
  assert.doesNotMatch(dent, /vhash|jitter/);
});

test("the realistic view marks a contact with one thin ring, no pillar and no manoeuvre rings", () => {
  const draw = realismActive => {
    const transparent = new MeshBuilder(), renderer = Object.create(Renderer.prototype), agent = { id: "a", type: "car", maneuver: { type: "yield_oncoming" },
      position_m: [50, 0, 0], length_m: 4, width_m: 2, yaw_rad: 0 };
    renderer.buildOverlays({ realismActive, agents: [agent], markers: [{ kind: "contact", position: [0, 0, 0], age: 1, life: 6 }] }, new MeshBuilder(), transparent, null);
    const mesh = transparent.toArray();
    return Array.from({ length: mesh.length / STRIDE }, (_, i) => mesh.slice(i * STRIDE, i * STRIDE + 3));
  };
  const plain = draw(false), real = draw(true), top = list => Math.max(...list.map(p => p[2]));
  assert(top(plain) > 6 && plain.some(p => p[0] > 40), "the plain view keeps both");
  assert(real.length > 0 && top(real) < 0.2 && real.every(p => Math.hypot(p[0], p[1]) < 1.4));
});

// 2026-12-24: parts typical of a building (arcade, shop front, door) may be drawn where kind, country and storeys give them,
// said to be inferred, not the real building, and switched off as one layer.
test("inferred building parts say so and hang on one switch", () => {
  const read = file => readFileSync(new URL(file, import.meta.url), "utf8");
  assert.match(read("../../index.html"), /data-toggle="buildingDetails">[^<]*推定[^<]*不是實物/);
  for (const [file, words] of [["../../index.html", /data-toggle="buildingDetails">[^<]*/], ["../main.js", /騎樓、[^"]*/], ["../../README.md", /[\s\S]*/]]) {
    const text = read(file).match(words)[0];
    for (const part of ["店內", "樓梯間", "水塔", "鐵皮"]) assert(text.includes(part), `${file} names ${part}`);
  }
  for (const [file, words] of [["../../index.html", /data-toggle="buildingDetails">[^<]*/], ["../main.js", /斜屋頂、煙囪[^"]*/], ["../../README.md", /[\s\S]*/]]) {
    const text = read(file).match(words)[0];
    for (const part of ["煙囪", "凸窗", "簷口", "屋頂設備", "壁柱"]) assert(text.includes(part), `${file} names ${part}`); // Britain and America
  }
  assert.match(read("../main.js"), /buildingDetails: display\.buildingDetails/);
  const town = { buildings: [{ id: 1, footprint: [[0, 0], [12, 0], [12, 14], [0, 14]], height: 13.4, levels: 4, kind: "yes" }],
    street: { country: "TW", things: [] }, road_data: { streets: [{ line: [[-60, -8], [60, -8]], tags: { highway: "primary" } }] } };
  const { frontages } = buildScenery(town, { details: true });
  assert(frontages.length && frontages.every(front => front.inferred));
  assert.deepEqual(buildScenery(town).frontages, [], "off unless asked for");
});
