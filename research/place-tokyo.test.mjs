// Ginza 4-chome to Miharabashi, Tokyo (research/fixtures/place-tokyo-ginza).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { placeById } from "../studio/js/places.js";
import { applyEdits } from "./osm-place-cut.mjs";
import { needsPlaces } from "./private-places.mjs";
import { removeContactTags } from "./site-overpass.mjs";
import { placeArea } from "./site-selection.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { matchCount } from "./site-demand.mjs";
import { PUBLISHED_SPLITS } from "./site-signal-published.mjs";
import { activeAt, parseConditionalOn, parseConditionalTurn } from "./site-turn-calendar.mjs";

const skip = needsPlaces("place-tokyo-ginza") || !existsSync(new URL("./fixtures/place-tokyo-ginza/edits.json", import.meta.url));
const place = placeById("place-tokyo-ginza"), directory = new URL("./fixtures/place-tokyo-ginza/", import.meta.url);
const plan = async settings => planSiteScenario(await readFile(new URL("osm.json", directory)), placeArea(place),
  { trafficProfile: "mixed", drivingSide: place.drivingSide, ...settings });
const CAR_FREE = "no @ (Apr-Sep: Sa-Su,PH 12:00-18:00; Oct-Mar: Sa-Su,PH 12:00-17:00)"; // 中央通り, as mapped

test("a rule with seasons holds by the month of the run's day; a public holiday is taken as not that day", () => {
  assert.equal(parseConditionalTurn(CAR_FREE), null, "the weekly syntax has no months");
  const at = start_time => { const clock = { start_time, time_zone: "Asia/Tokyo" }; return activeAt(clock, parseConditionalOn(CAR_FREE, clock).calendar); };
  assert.equal(at("2026-06-10T11:00:00+09:00"), false, "a Wednesday");
  assert.equal(at("2026-06-13T17:30:00+09:00"), true, "a Saturday in June, until 18:00");
  assert.equal(at("2026-12-12T17:30:00+09:00"), false, "a Saturday in December, until 17:00");
  assert.equal(at("2026-12-12T16:30:00+09:00"), true);
  const summer = { start_time: "2026-07-01T09:00:00+09:00", time_zone: "Asia/Tokyo" };
  assert.deepEqual(parseConditionalOn("no @ (Nov-Feb: 07:00-19:00)", summer), { value: "no", calendar: [] });
  assert.equal(parseConditionalOn("no @ (Nov-Feb: 07:00-19:00)", { ...summer, start_time: "2026-01-07T09:00:00+09:00" }).calendar.length, 1, "over the year's end");
  assert.equal(parseConditionalOn("yes @ (weekends)", summer), null, "still not read");
});

test("a correction sets a way's tags, from a node on where it says so, and never of a way that is not there", () => {
  const elements = [{ type: "way", id: 1, nodes: [1, 2, 3], tags: { highway: "primary" } }];
  applyEdits(elements, [{ way_id: 1, from_node: 2, new_way_id: 9, tags: { lanes: "4" } }, { way_id: 1, tags: { lanes: "3" } }]);
  assert.deepEqual(elements, [{ type: "way", id: 1, nodes: [1, 2], tags: { highway: "primary", lanes: "3" } },
    { type: "way", id: 9, nodes: [2, 3], tags: { highway: "primary", lanes: "4" } }]);
  const line = [{ type: "node", id: 1, lat: 35, lon: 139 }, { type: "node", id: 2, lat: 35.001, lon: 139 }, { type: "way", id: 1, nodes: [1, 2], tags: {} }];
  applyEdits(line, [{ way_id: 1, from_node: 1, from_m: 11.12, new_way_id: 9, new_node_id: 7, tags: { lanes: "4" } }]);
  assert.deepEqual([line[2].nodes, line.at(-1).nodes, line[3].lat], [[1, 7], [7, 2], 35.0001], "a tenth of 111.2 m");
  assert.throws(() => applyEdits(line, [{ way_id: 9, from_node: 7, from_m: 200, new_way_id: 8, new_node_id: 6, tags: {} }]), /No 200 m/);
  applyEdits(line, [{ way_id: 1, from_node: 1, from_m: 5.56, new_node_id: 8, node_tags: { highway: "stop" } }, { node_id: 2, tags: { highway: null, ref: "a" } }, { node_id: 7, to: [35.0002, 139] }]);
  assert.equal(line[3].lat, 35.0002, "a node is moved, also a new one");
  assert.deepEqual([line[2].nodes, line.at(-1), line[1].tags], [[1, 8, 7], { type: "node", id: 8, lat: 35.00005, lon: 139, tags: { highway: "stop" } }, { ref: "a" }],
    "a sign is put on the way without cutting it; null takes a tag off");
  assert.throws(() => applyEdits(line, [{ node_id: 99, tags: {} }]), /No node 99/);
  assert.throws(() => applyEdits(elements, [{ way_id: 2, tags: {} }]), /No way 2/);
  assert.throws(() => applyEdits(elements, [{ way_id: 1, from_node: 1, new_way_id: 8, tags: {} }]), /cannot be cut/);
});

test("the snapshot is the recorded one and names nobody", { skip }, async () => {
  const bytes = await readFile(new URL("osm.json", directory)), record = JSON.parse(await readFile(new URL("sources.json", directory), "utf8"));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), record.subset.sha256);
  assert.equal(removeContactTags(JSON.parse(bytes).elements), 0);
});

test("the 17 m side street is entered from 晴海通り's kerb lane alone, and left onto it to the left alone", { skip }, async () => {
  const { map } = await plan({}), at = map.movements.filter(move => /:(904911912|90000000005):/.test(move.id)).map(move => [move.incoming_lane_id, move.outgoing_lane_id]);
  const into = at.filter(([, to]) => to.startsWith("osm:904911912:")), out = at.filter(([from]) => from.startsWith("osm:904911912:"));
  assert.deepEqual(into.map(([from]) => from).filter(from => from.startsWith("osm:90000000005:")), ["osm:90000000005:0:0:forward:0"]);
  assert.deepEqual(out.map(([, to]) => to.split(":")[1]).sort(), ["680788593", "904911911"], "the police rule: 右折及び直進禁止");
});

test("the rules cut keeps what crosses the box, also without a point in it, and leaves parking out", async () => {
  const directory = await mkdtemp(join(tmpdir(), "jartic-")), file = join(directory, "a.zip");
  const make = `
import csv, io, sys, zipfile
head = ["共通規制種別コード", "点・線・面コード", "規制場所の経度緯度", "速度", "対象車両コード1_A", "規制時間1_開始"]
rows = [["112", "2", "139.0 35.5;139.5 35.5;141.0 35.5;142.0 35.5", "30", "1", ""], ["112", "2", "139.0 36.5;142.0 36.5", "40", "1", ""],
        ["114", "3", "138.0 34.0;142.0 34.0;142.0 37.0;138.0 37.0;138.0 34.0", "30", "1", ""], ["63", "1", "140.0 35.2", "", "", ""], ["115", "2", "139.0 35.5;142.0 35.5", "", "1", "800"]]
text = io.StringIO(newline=""); csv.writer(text, quoting=csv.QUOTE_ALL).writerows([head, *rows])
with zipfile.ZipFile(sys.argv[1], "w") as z: z.writestr("x.csv", text.getvalue().encode("cp932"))`;
  try {
    assert.equal(spawnSync("python3", ["-I", "-c", make, file]).status, 0);
    const run = spawnSync("python3", ["-I", fileURLToPath(new URL("jartic-rules-cut.py", import.meta.url)), file, "35,139.8,36,140.5", "2026-12-27"], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    const { rules, used, archive_sha256 } = JSON.parse(run.stdout);
    assert.deepEqual(rules.map(row => [row.code, row.speed_kph, row.place]), [[63, undefined, [[[35.2, 140]]]], [112, "30", [[[35.5, 139.5], [35.5, 141]]]], [114, "30", [{ holds_the_box: true }]]]);
    assert.equal(used, "2026-12-27");
    assert.equal(archive_sha256, createHash("sha256").update(await readFile(file)).digest("hex"));
  } finally { await rm(directory, { recursive: true }); }
});

test("each approach of 銀座四丁目 has the lanes of the police rule, the one at the centre line for right turns alone", { skip }, async () => {
  const { map } = await plan({ demand: "normal" }), { rules } = JSON.parse(await readFile(new URL("rules.json", directory), "utf8"));
  const lanes = way => new Set(map.lanes.filter(lane => lane.source_way_id === way).map(lane => lane.id.at(-1))).size;
  assert.deepEqual([90000000021, 90000000022, 90000000023, 90000000024].map(lanes), [4, 4, 3, 3]);
  const near = code => rules.filter(row => row.code === code && Math.min(...row.place.flat().map(([lat, lon]) => Math.hypot((lat - 35.6712) * 110950, (lon - 139.764968) * 90420))) < 30);
  assert.deepEqual([near(119).map(row => row.lanes), near(58).map(row => row.lanes), near(16).length], [["4", "4"], ["3", "3"], 4], "and the centre line is moved at all four");
  for (const [way, last] of [[90000000021, 3], [90000000022, 3], [90000000023, 2], [90000000024, 2]]) {
    const from = map.movements.filter(move => wayOf(move.incoming_lane_id) === way), out = lane => [...new Set(from.filter(move => move.incoming_lane_id.endsWith(`:${lane}`)).map(move => wayOf(move.outgoing_lane_id)))];
    const straight = out(last - 1);
    assert.equal(straight.length, 1);
    assert.ok(!out(last).includes(straight[0]) && out(last).length, `${way}: the last lane does not go straight on`);
  }
  // Each pocket beside the road the other way: a lane's width between their middles.
  const beside = (p, [a, b]) => { const [dx, dy] = [b[0] - a[0], b[1] - a[1]], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy))); return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); };
  const line = way => map.lanes.filter(lane => lane.source_way_id === way).map(lane => lane.centerline_m);
  for (const [way, facing] of [[90000000021, 539237084], [90000000022, 539237085], [90000000023, 1026056857], [90000000024, 538982927], [90000000026, 538982927]]) {
    const gap = Math.min(...line(way).at(-1).flatMap(p => line(facing).flatMap(l => l.slice(1).map((q, i) => beside(p, [l[i], q])))));
    assert.ok(gap > 3.2, `${way}: ${gap.toFixed(2)} m to the opposing lanes`);
  }
});

test("the streets closed from 13:00 to 22:00 are open at 11:00 and shut at 17:00 and 20:00", { skip }, async () => {
  const open = async demand => (await plan({ demand })).map.lanes.filter(lane => [240595360, 240392412].includes(lane.source_way_id)).length;
  assert.ok(await open("normal") > 0);
  assert.deepEqual([await open("peak"), await open("quiet")], [0, 0]);
});

test("the registered stop signs hold the side street where two streets of one class meet; the signal the register does not have is gone", { skip }, async () => {
  const { map } = await plan({ demand: "normal" });
  assert.deepEqual(map.stop_controls.map(row => row.source_osm_sign?.node_id).filter(Boolean).sort(), [41, 42, 43, 44, 45, 46, 47, 48].map(n => 90000000000 + n));
  assert.ok(!map.signal_groups.some(group => group.source_node_id === 559359760));
});

test("Tokyo is planned on the left with 中央通り open on a weekday and shut in its car-free hours", { skip }, async () => {
  const open = async settings => {
    const { map, canExport, diagnostics } = await plan(settings);
    assert.equal(canExport, true, JSON.stringify(diagnostics.filter(row => row.level === "blocking")));
    assert.equal(map.import_metadata.driving_side, "left");
    return map.lanes.filter(lane => [90000000024, 90000000023].includes(lane.source_way_id)).length; // 中央通り, in from each side
  };
  assert.ok(await open({ demand: "normal" }) > 0);
  assert.ok(await open({}) > 0, "without a demand level");
  assert.equal(await open({ turnCalendar: { start_time: "2026-06-13T14:00:00+09:00", time_zone: "Asia/Tokyo" } }), 0);
});

const wayOf = lane => Number(lane.split(":")[1]);

test("Ginza uses road classes and the default vehicle mix", { skip: !place }, async () => {
  assert.equal(place.vehicleMix, undefined);
  const scenario = createApproximateSiteScenario(await plan({ demand: "normal" }), { seed: 1, mixPlace: place });
  const entries = scenario.manifest.generation.demand.entries;
  assert.ok(entries.length && entries.every(row => row.basis === "class"));
});

test("銀座四丁目 and 三原橋 run the police cycle and splits of the hour; the right-turn lanes keep their green into the arrow", { skip }, async () => {
  const { junctions } = JSON.parse(await readFile(new URL("signals.json", directory), "utf8"));
  const [ginza, mihara] = ["222", "223"].map(key => junctions[key].hours.map(({ median: [cycle, a, b, c, d, e] }) => key === "222" ? [cycle, a, b, c + d, e] : [cycle, a, b, c, d]));
  assert.deepEqual(PUBLISHED_SPLITS.map(row => row.hours), [ginza, mihara], "the table in the code is the cut");
  for (const [level, hour] of [["normal", 11], ["peak", 17], ["quiet", 20]]) {
    const scenario = createApproximateSiteScenario(await plan({ demand: level }), { seed: 1, durationSeconds: 600, mixPlace: place });
    for (const [node, hours] of [[258071906, ginza], [31254305, mihara]]) {
      const rows = scenario.signalCycles.groups.filter(row => row.signal_group_id.startsWith(`phase:${node}:`));
      const [cycle, ...splits] = hours[hour], whole = splits.reduce((sum, v) => sum + v, 0), second = Math.round((splits[0] + splits[1]) / whole * cycle * 10);
      assert.equal(rows.length, 8);
      assert.ok(rows.every(row => row.cycle_ticks === cycle * 10), `${level} ${node}`);
      for (const start of [0, second]) {
        const [road, arrow] = [false, true].map(own => rows.filter(row => row.green_from_tick === start && row.signal_group_id.endsWith(":left") === own));
        assert.deepEqual([road.length, arrow.length], [2, 2]);
        assert.ok(arrow.every(row => row.green_until_tick >= road[0].green_until_tick + road[0].yellow_ticks), "the arrow outlasts the yellow of its road");
        assert.ok(arrow.every(row => row.green_until_tick + row.yellow_ticks < (start ? cycle * 10 : second)), "yellow and all-red lie in the split");
      }
    }
  }
});

test("a count of the tunnel is not the road's above it", () => {
  const names = new Set(["昭和通り"]), project = ({ lon, lat }) => [lon, lat], at = (tunnel) => ({ names: ["昭和通り"], path: [[0, 0]], dir: null, tunnel, id: String(tunnel) });
  for (const counts of [[at(true), at(false)], [at(false), at(true)]]) {
    assert.equal(matchCount(counts, names, [1, 1], 0, project, 11).id, "false");
    assert.equal(matchCount(counts, names, [1, 1], 0, project, 11, true).id, "true");
  }
  assert.equal(matchCount([{ ...at(), tunnel: undefined }], names, [1, 1], 0, project, 11, true).names[0], "昭和通り", "one that does not say is of either");
});
