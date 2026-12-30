// What a driving program outside is offered and told: every entry it is offered can be driven from, it can ask what there is,
// and while it is held it is told whom it gives way to.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { waitText } from "../studio/js/drive-info.js";
import { NativeEpisode, waitingFor } from "./native-backend.mjs";
import { buildPlace, describePlaces, entriesAndExits } from "./place.mjs";
import { handleMessage, initialState } from "./protocol.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const skip = cli ? false : "needs JUNCTION_CORE_CLI";

const drive = (spec, each) => {
  const episode = new NativeEpisode({ backend: "cpp", cliPath: cli, build: buildPlace(spec) });
  try {
    let result = episode.reset();
    while (!episode.ended) {
      const obs = result.obs;
      if (each?.(obs) === false) break;
      result = episode.step({ max_speed_mps: obs.route?.speed_limit_mps ?? 0 });
    }
  } finally {
    episode.close();
  }
};

// Places with lights and lanes at the edge that are shorter than a car, or that lead nowhere but to themselves.
for (const id of ["place-st-albans", "place-cishan", "place-london-hammersmith"]) {
  test(`${id}: every entry offered can be driven from`, { skip }, () => {
    const { entries } = describePlaces({ id });
    assert.ok(entries.length > 2, `${entries.length} entries`);
    for (const entry of entries) {
      const episode = new NativeEpisode({ backend: "cpp", cliPath: cli, build: buildPlace({ id, traffic: "none", entry }) });
      try {
        assert.doesNotThrow(() => episode.reset(), entry);
      } finally {
        episode.close();
      }
    }
  });
}

test("a lane at the edge too short for the car is refused in words, not by the engine", () => {
  assert.throws(() => buildPlace({ id: "place-cishan", traffic: "none", entry: "osm:156810642:0:0:backward:0" }),
    error => error.name !== "TypeError" && /cannot be driven from.*shorter than the car.*entries:/.test(error.message));
});

test("a program can ask which places there are, and at one which entries lead to which exits", () => {
  const say = message => handleMessage(state, JSON.stringify(message));
  let state = initialState({ engine: {} });
  state = say({ type: "hello", id: 1, protocol_version: "1.0" }).state;
  const all = say({ type: "describe", id: 2 }).reply;
  assert.equal(all.type, "description");
  assert.deepEqual(all.places.find(row => row.id === "place-taipei-songjiang").traffic, "quiet");
  assert.equal(all.places.find(row => row.id === "place-a05").traffic, "normal");
  const one = say({ type: "describe", id: 3, place: { id: "place-chicago-pilsen" } }).reply;
  assert.equal(one.id, 3);
  assert.ok(one.entries.length > 2 && one.exits.length > 2);
  for (const route of one.routes) assert.ok(one.entries.includes(route.entry) && one.exits.includes(route.exit) && route.length_m > 0);
  assert.deepEqual([...new Set(one.routes.map(route => route.entry))].sort(), one.entries);
  assert.equal(say({ type: "describe", id: 4, place: { id: "nowhere" } }).reply.code, "invalid_request");
});

// A side road with a stop sign a few metres short of the main road: the sign's own node joins nothing, the main road's does.
const LAT = 25, LON = 121, M = 111_195;
const at = (id, x, y, tags) => ({ type: "node", id, lat: LAT + y / M, lon: LON + x / M / Math.cos(LAT * Math.PI / 180), ...(tags && { tags }) });
const way = (id, nodes, tags) => ({ type: "way", id, nodes, tags });
const directory = mkdtempSync(join(tmpdir(), "drive-interface-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const snapshot = join(directory, "osm.json");
const main = { highway: "primary", name: "made road", oneway: "yes", lanes: "2" };
writeFileSync(snapshot, JSON.stringify({ version: 0.6, elements: [at(1, 0, -200), at(2, 0, 0), at(3, 0, 120), at(4, 120, 0),
  at(5, 4.8, 0, { highway: "stop", direction: "forward" }), way(10, [1, 2], main), way(11, [2, 3], main),
  way(12, [4, 5, 2], { highway: "residential", name: "made street", oneway: "yes" })] }));

test("held just past a stop sign, the car is told of the traffic it gives way to at the junction beyond", { skip }, () => {
  const area = { lat: LAT, lon: LON, half_size_m: 200, snapshot, driving_side: "right" };
  const { entries } = describePlaces({ area });
  const probe = describePlaces({ area }).routes.find(route => route.exit.startsWith("osm:11:") && route.entry.startsWith("osm:12:"));
  assert.ok(entries.length && probe);
  let held = 0, told = 0, gave = 0;
  for (const [seed, when] of [1, 2, 3].flatMap(seed => [5, 10, 15, 20, 30].map(when => [seed, when]))) {
    drive({ area, seed, traffic: "trips", entry: probe.entry, exit: probe.exit, entry_time_s: when, duration_s: 200 }, obs => {
      const route = obs.route;
      if (!route || route.wait_reason !== "yield" || !route.junction) return true;
      held++;
      if (route.junction.traffic.length) told++;
      if (route.junction.traffic.some(row => row.give_way !== false)) gave++;
      return true;
    });
  }
  assert.ok(held > 0, "the made case never holds the car");
  // (a few steps at the end of a wait have nobody left to list: the one given way to is just past)
  assert.ok(told >= held * 0.9, `told of traffic in ${told} of ${held} held steps`);
  assert.ok(gave > 0);
});

test("while the car is held it is told for whom, in the panel's words", { skip }, () => {
  const area = { lat: LAT, lon: LON, half_size_m: 200, snapshot, driving_side: "right" };
  const probe = describePlaces({ area }).routes.find(route => route.exit.startsWith("osm:11:") && route.entry.startsWith("osm:12:"));
  let held = 0, named = 0;
  for (const when of [5, 10, 15, 20, 30]) {
    drive({ area, seed: 2, traffic: "trips", entry: probe.entry, exit: probe.exit, entry_time_s: when, duration_s: 200, ground_truth: true }, obs => {
      const waiting = obs.route?.waiting_for;
      if (obs.route?.wait_reason) {
        held++;
        assert.equal(waiting?.reason, obs.route.wait_reason);
        assert.equal(waiting.text, waitText(waiting));
        if (waiting.vehicle_id) named++;
      } else if (obs.route) assert.equal(waiting, null);
    });
  }
  assert.ok(named > held / 2, `named ${named} of ${held} held steps`);
});

test("a car that cannot get in is told why, and by which vehicle", { skip }, () => {
  const episode = () => new NativeEpisode({ backend: "cpp", cliPath: cli,
    build: buildPlace({ id: "place-london-hammersmith", seed: 42, traffic: "normal", entry: "osm:4830701:0:0:forward:0" }) });
  const one = episode();
  try {
    assert.throws(() => one.reset(), error => /did not enter within 3000 ticks.*what kept it outside: entry_\w+(>entry_\w+)? \d+ ticks, /.test(error.message));
  } finally {
    one.close();
  }
});

test("a vehicle out of sight is not named", () => {
  const wait = { reason: "yield", vehicle_id: "site-trip-3" };
  assert.equal(waitingFor(wait, [{ id: "site-trip-3", visible: true }], false).vehicle_id, "site-trip-3");
  assert.deepEqual(waitingFor(wait, [{ id: "site-trip-3", visible: false }], false),
    { reason: "yield", unseen_vehicle: true, text: "讓行（在等一輛看不到的車）" });
  assert.equal(waitingFor(wait, [], true).text, "讓行（在等 site-trip-3）");
  assert.equal(waitingFor(undefined, [], false), null);
});

test("the list's word for a change not open yet is the word the reply gives", { skip }, () => {
  for (const [spec, seed] of [[{ id: "hsinchu", entry: "osm:289048414:4:0:backward:1", traffic: "quiet", duration_s: 200, entry_time_s: 30 }, 3],
    [{ id: "place-taipei-songjiang", entry: "osm:248976866:0:0:forward:2", traffic: "normal" }, 1]]) {
    const episode = new NativeEpisode({ backend: "cpp", cliPath: cli, build: buildPlace({ ...spec, seed }) });
    try {
      const [option] = episode.reset().obs.route.lane_change_options;
      const reply = episode.step({ lane_change_zone_id: option.zone_id }).applied.lane_change_request;
      assert.equal(option.accepted, false);
      assert.equal(option.refusal, reply.reason, spec.id);
    } finally {
      episode.close();
    }
  }
});
