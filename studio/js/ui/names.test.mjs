import assert from "node:assert/strict";
import test from "node:test";
import { colorWord, makeNames } from "./names.js";

const lane = (id, source_name) => ({ id, source_name, centerline_m: [[0, 0], [10, 0]] });
const map = { import_metadata: { driving_side: "right" },
  lanes: [lane("osm:1:0:0:forward:0", "Lake Street"), lane("osm:2:0:0:forward:0", "North Grove Avenue"), lane("osm:3:0:0:forward:0")],
  movements: [{ id: "join:osm:1:0:0:forward:0>osm:2:0:0:forward:0", incoming_lane_id: "osm:1:0:0:forward:0", outgoing_lane_id: "osm:2:0:0:forward:0" }],
  unsignalized_junctions: [{ id: "priority:25471116", approaches: [{ lane_ids: ["osm:1:0:0:forward:0"] }, { lane_ids: ["osm:2:0:0:forward:0"] }] }],
  signal_groups: [{ id: "phase:9:a", movement_ids: ["join:osm:1:0:0:forward:0>osm:2:0:0:forward:0"] }],
  stop_lines: [{ id: "stop:osm:1:0:0:forward:0", lane_id: "osm:1:0:0:forward:0" }],
  crosswalks: [{ id: "walk-crossing:5:0", conflict_movement_ids: ["join:osm:1:0:0:forward:0>osm:2:0:0:forward:0"] }] };
const agents = [{ id: "site-trip-18", type: "car", variant: "car.van", lane_id: "osm:1:0:0:forward:0" }, { id: "walker-2", type: "pedestrian" }, { id: "ego", type: "car" }];

test("colour words", () => {
  assert.deepEqual(["#e9e6dc", "#2f3438", "#9aa3a8", "#b8443a", "#3e5f7d", "#7d8a93", "#e8b417"].map(colorWord), ["White", "Black", "Silver", "Red", "Blue", "Grey", "Yellow"]);
  assert.equal(colorWord(null), "");
});

test("things are called by what they are and where", () => {
  const names = makeNames({ map, colorOf: agent => (agent.type === "car" ? "#e9e6dc" : null) });
  names.see(agents);
  assert.equal(names.of("ego"), "Your vehicle");
  assert.equal(names.of("site-trip-18"), "White 廂型車");
  assert.equal(names.of("walker-2"), "Pedestrian");
  assert.equal(names.of("osm:1:0:0:forward:0"), "Lake Street 東向 第 1 車道");
  assert.equal(names.of("osm:3:0:0:forward:0"), "Unnamed lane");
  assert.equal(names.of("priority:25471116"), "Lake Street／North Grove Avenue 路口");
  assert.equal(names.of("join:osm:1:0:0:forward:0>osm:2:0:0:forward:0"), "Straight from Lake Street to North Grove Avenue");
  assert.equal(names.of("phase:9:a"), "Lake Street signal");
  assert.equal(names.of("stop:osm:1:0:0:forward:0"), "Lake Street stop line");
  assert.equal(names.of("walk-crossing:5:0"), "Lake Street／North Grove Avenue crosswalk");
  assert.equal(names.of("priority:404"), "Junction");
  assert.equal(names.of("site-trip-99"), "Vehicle");
  assert.equal(names.of("walker-99"), "Pedestrian");
  assert.equal(names.of("hello"), null);
});

test("a sentence with ids reads in words, and what is not an id is left alone", () => {
  const names = makeNames({ map, colorOf: () => null });
  names.see(agents);
  assert.equal(names.plain("site-trip-18　priority:25471116"), "廂型車　Lake Street／North Grove Avenue 路口");
  assert.equal(names.plain("site-trip-18 → osm:1:0:0:forward:0、ego"), "廂型車 → Lake Street 東向 第 1 車道、Your vehicle");
  assert.equal(names.plain("上限 30 km/h・12.5 s・car.van"), "上限 30 km/h・12.5 s・car.van");
  assert.equal(names.plain("object:site-trip-18/bumper"), "廂型車/bumper");
});

test("a fallback word where the thing has no name at all", () => {
  const names = makeNames();
  assert.equal(names.call("j-3", "Junction"), "Junction");
  assert.equal(names.call("priority:7", "Junction"), "Junction");
});

test("a card's title and rows read in words; its details keep the ids", () => {
  const names = makeNames({ map });
  names.see(agents);
  const shown = names.card({ key: "k", title: "路口 priority:25471116", rows: [["換道", "→ osm:2:0:0:forward:0"], ["ID", "site-trip-18"], ["長度", "5 m"]],
    footnotes: ["來源 walker-2"], details: [["來源車輛", "site-trip-18"]] });
  assert.equal(shown.key, "k");
  assert.equal(shown.title, "路口 Lake Street／North Grove Avenue 路口".replace(/^路口 /u, ""));
  assert.deepEqual(shown.rows, [["換道", "→ North Grove Avenue 東向 第 1 車道"], ["長度", "5 m"]]);
  assert.deepEqual(shown.footnotes, ["來源 Pedestrian"]);
  assert.deepEqual(shown.details, [["來源車輛", "site-trip-18"], ["ID", "site-trip-18"]]);
});

test("lanes to choose from are listed by name, two of one name told apart, the id kept for looking up", async () => {
  const { laneChoices } = await import("./names.js");
  assert.deepEqual(laneChoices(["osm:way:1", "osm:way:2", "osm:way:3"], { "osm:way:1": "Lake Street 東向 第 1 車道", "osm:way:2": "Lake Street 東向 第 1 車道" }),
    [{ value: "osm:way:1", text: "Lake Street 東向 第 1 車道（1）", title: "osm:way:1" }, { value: "osm:way:2", text: "Lake Street 東向 第 1 車道（2）", title: "osm:way:2" },
      { value: "osm:way:3", text: "Unnamed lane", title: "osm:way:3" }]);
});

test("a movement is said by what the vehicle does, with the angles the driving panel uses", async () => {
  const { readFile } = await import("node:fs/promises");
  const lane = (id, name, line) => ({ id, source_name: name, centerline_m: line });
  const out = angle => [[0, 0], [Math.cos(angle) * 10, Math.sin(angle) * 10]];
  const map = { lanes: [lane("in", "Lake Street", [[-10, 0], [0, 0]]), lane("ahead", "Lake Street", out(0.1)), lane("onward", "Oak Avenue", out(-0.1)),
    lane("left", "Oak Avenue", out(Math.PI / 2)), lane("right", "Oak Avenue", out(-Math.PI / 2)), lane("back", "Lake Street", out(Math.PI - 0.1)), lane("bend", "Lake Street", out(1.2))],
    movements: ["ahead", "onward", "left", "right", "back", "bend"].map(to => ({ id: `join:in>${to}`, incoming_lane_id: "in", outgoing_lane_id: to }))
      .concat({ id: "built", incoming_lane_id: "in", outgoing_lane_id: "left", turn: "through" }) };
  const said = id => makeNames({ map }).of(id);
  assert.equal(said("join:in>ahead"), "Straight along Lake Street");
  assert.equal(said("join:in>onward"), "Straight from Lake Street to Oak Avenue");
  assert.equal(said("join:in>left"), "Left from Lake Street to Oak Avenue");
  assert.equal(said("join:in>right"), "Right from Lake Street to Oak Avenue");
  assert.equal(said("join:in>back"), "U-turn on Lake Street");
  assert.equal(said("join:in>bend"), "Left on Lake Street");
  assert.equal(said("built"), "Straight from Lake Street to Oak Avenue", "a movement that says its own turn is believed");
  const port = await readFile(new URL("../../../port/place-observation.mjs", import.meta.url), "utf8");
  assert.match(port, /TURN_STRAIGHT_RAD = Math\.PI \/ 6;/u);
  assert.match(port, /TURN_BACK_RAD = 5 \* Math\.PI \/ 6;/u);
});
