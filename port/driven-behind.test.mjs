// What the driven car is told about a lane change, and who it looks for behind (design 2026-12-25-drive-real-places-design.md §7):
// a car wholly on the piece behind the target lane, on one predecessor or on a side road that joins, and a zone over several pieces
// that stays listed past its first piece.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { withCar } from "./driven-others.fixture.mjs";

const LAT = 25, LON = 121, M = 111_195;
const skip = process.env.JUNCTION_CORE_CLI ? false : "no junction_core_cli";

// A folder for one made road, gone again when the file's tests are done.
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "junction-behind-"));
  process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// points [x, y] m; ways [[node numbers from 1], lanes, name]. One-way, north.
async function road(points, ways) {
  const { buildPlace } = await import("./place.mjs");
  const path = join(scratch(), "osm.json");
  const elements = points.map(([x, y], i) => ({ type: "node", id: i + 1, lat: LAT + y / M, lon: LON + x / (M * Math.cos(LAT * Math.PI / 180)) }));
  ways.forEach(([nodes, lanes, name = "made road"], i) => elements.push({ type: "way", id: 10 + i, nodes,
    tags: { highway: "primary", name, oneway: "yes", lanes: String(lanes) } }));
  writeFileSync(path, JSON.stringify({ version: 0.6, elements }));
  return buildPlace({ area: { lat: LAT, lon: LON, half_size_m: 160, snapshot: path, driving_side: "right" }, seed: 3, traffic: "none",
    duration_s: 60, entry: "osm:10:0:0:forward:1" });
}

// Asks for the first listed change from `ready` on until one starts; what was listed and answered on every tick.
async function drive(build, ready, cap = 8) {
  const { NativeEpisode } = await import("./native-backend.mjs");
  const episode = new NativeEpisode({ backend: "cpp", build, actionLevel: "L0" });
  const out = { start: null, ticks: [] };
  try {
    let obs = episode.reset().obs, zone = null;
    for (let tick = 0; tick < 300 && !episode.ended && !out.start; tick++) {
      const listed = obs.route?.lane_change_options ?? [];
      zone ??= (obs.ego && ready(obs.ego) && listed[0]?.zone_id) || null;
      const option = listed.find(row => row.zone_id === zone);
      const row = obs.ego && { lane: obs.ego.lane_id, s: obs.ego.s_m, listed: option };
      const result = episode.step(obs.ego ? { max_speed_mps: cap, ...(option && { lane_change_zone_id: zone }) } : null);
      obs = result.obs;
      if (row) out.ticks.push({ ...row, answer: result.applied.lane_change_request });
      if (result.events.some(event => event.type === "lane_change_start")) out.start = result.world_tick;
    }
  } finally { episode.close?.(); }
  return out;
}

const onSecond = ego => ego.lane_id?.startsWith("osm:11:") && ego.s_m > 6;

// Two lanes: 20 m, then 80 m, then one. The second piece has its own zone, and nothing chains behind it.
test("a faster car wholly on the piece behind holds the change back", { skip }, async () => {
  const build = await road([[0, -80], [0, -55], [0, 25], [0, 80]], [[[1, 2], 2], [[2, 3], 2], [[3, 4], 1]]);
  const alone = await drive(build, onSecond);
  const beside = await drive(withCar(build, { id: "other", from: "osm:10:0:0:forward:0", to: "osm:12:0:0:forward:0", tick: 60, mps: 13 }), onSecond);
  assert.ok(alone.start !== null && (beside.start === null || beside.start > alone.start), JSON.stringify([alone.start, beside.start]));
});

// The same long piece with a side road joining where it begins: two ways into the target lane.
test("a car coming in from a side road holds the change back", { skip }, async () => {
  const build = await road([[0, -80], [0, -30], [0, 50], [0, 100], [-45, -60]],
    [[[1, 2], 2], [[2, 3], 2], [[3, 4], 1], [[5, 2], 1, "side"]]);
  const alone = await drive(build, onSecond, 3);
  const beside = await drive(withCar(build, { id: "other", from: "osm:13:0:0:forward:0", to: "osm:12:0:0:forward:0", tick: 131, mps: 11 }), onSecond, 3);
  assert.ok(alone.start !== null && (beside.start === null || beside.start > alone.start), JSON.stringify([alone.start, beside.start]));
});

// Two pieces of 20 m and then one lane: the only zone starts on the first piece and runs over the joint. A car that has not
// changed by then is still told why, on the second piece.
test("past the first piece a zone over several pieces is still listed, and the answer says there is no room left", { skip }, async () => {
  const build = await road([[0, -80], [0, -55], [0, -30], [0, 60]], [[[1, 2], 2], [[2, 3], 2], [[3, 4], 1]]);
  const { ticks } = await drive(build, ego => ego.s_m > 18);
  const later = ticks.filter(row => row.lane?.startsWith("osm:11:"));
  const asked = ticks.find(row => row.answer);
  assert.deepEqual([asked.answer.status, asked.answer.reason], ["deferred", "no_room_left"], JSON.stringify(asked));
  // Listed, and answered, up to the end of the broken line, which is on the second piece.
  const inside = later.filter(row => row.listed);
  assert.ok(inside.length > 5 && inside.every(row => row.answer?.reason === "no_room_left" && row.s <= row.listed.source_s_m[1]) &&
    later.filter(row => !row.listed).every(row => row.s > inside[0].listed.source_s_m[1]), JSON.stringify(later.slice(0, 3)));
  // Its stations are those of the lane the car is on.
  assert.ok(later[0].listed.source_s_m[0] < 0 && later[0].listed.source_s_m[1] < 22, JSON.stringify(later[0].listed));
});

test("before the broken line the answer is that the car is not yet in the window", { skip }, async () => {
  const build = await road([[0, -80], [0, -55], [0, -30], [0, 60]], [[[1, 2], 2], [[2, 3], 2], [[3, 4], 1]]);
  const { ticks } = await drive(build, () => true);
  assert.equal(ticks.find(row => row.answer).answer.reason, "outside_maneuver_window");
});
