// v0.4 T8c: freeway import speeds follow Taiwanese law (user ruling 2026-12-08: 「高速公路照法規」).
//   高速公路及快速公路交通管制規則 (K0040019) 第5條第1項: 汽車行駛高速公路及快速公路，應依速限標誌指示。
//   道路交通安全規則 (K0040013) 第93條第1項第1款: 未設速限標誌或標線的道路，行車時速不得超過五十公里。
// OSM `maxspeed` stands in for the sign; a freeway way without one gets the 50 km/h default and an import diagnostic.
// The fixture is the hand-written synthetic diamond (studio/fixtures/osm-diamond.json), not OpenStreetMap data.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";

import { writeCorridorPackage } from "../research/corridor-package.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "../research/site-scenario.mjs";
import { selectSiteBounds } from "../research/site-selection.mjs";

const FIXTURE = new URL("./fixtures/osm-diamond.json", import.meta.url);
const cli = process.env.JUNCTION_CORE_CLI;
const SECTION_93_MPS = 50 / 3.6;

// `edit` receives the parsed snapshot and mutates it in place.
async function importDiamond(edit = () => {}, options = {}) {
  const snapshot = JSON.parse(await readFile(FIXTURE, "utf8"));
  edit(snapshot);
  const bytes = new TextEncoder().encode(JSON.stringify(snapshot));
  const plan = planSiteScenario(bytes, selectSiteBounds(snapshot.bounds).area, { trafficProfile: "mixed" });
  return { plan, scenario: createApproximateSiteScenario(plan, { seed: 42, ...options }) };
}
const ways = (snapshot, ids) => snapshot.elements.filter(row => row.type === "way" && ids.includes(row.id));
const lanesOfWay = (plan, id) => plan.map.lanes.filter(lane => lane.source_way_id === id);
const unsigned = plan => plan.diagnostics.filter(row => row.code === "freeway_speed_unsigned");

test("v04 an untagged motorway gets 13.89 m/s (道路交通安全規則第93條第1項第1款) and a freeway_speed_unsigned diagnostic", async () => {
  const { plan } = await importDiamond(snapshot => { for (const way of ways(snapshot, [100])) delete way.tags.maxspeed; });
  const lanes = lanesOfWay(plan, 100);
  assert.ok(lanes.length >= 2);
  for (const lane of lanes) assert.equal(lane.speed_limit_mps, SECTION_93_MPS);
  assert.deepEqual(unsigned(plan), [{ level: "approximation", code: "freeway_speed_unsigned", way_id: 100, assumed_kph: 50,
    basis: "道路交通安全規則第93條第1項第1款" }]);
  // The other freeway ways keep their tagged limit.
  for (const lane of lanesOfWay(plan, 101)) assert.equal(lane.speed_limit_mps, 100 / 3.6);
});

test("v04 an untagged trunk_link and an unparseable maxspeed take the same default", async () => {
  const { plan } = await importDiamond(snapshot => {
    for (const way of ways(snapshot, [106])) { way.tags.highway = "trunk_link"; delete way.tags.maxspeed; }
    for (const way of ways(snapshot, [107])) way.tags.maxspeed = "signals";
  });
  for (const id of [106, 107]) for (const lane of lanesOfWay(plan, id)) assert.equal(lane.speed_limit_mps, SECTION_93_MPS, `way ${id}`);
  assert.deepEqual(unsigned(plan).map(row => row.way_id).sort(), [106, 107]);
});

test("v04 a tagged motorway at 100 km/h keeps 27.78 m/s with no diagnostic; other lanes carry the ordinary route cap", async () => {
  const { plan } = await importDiamond();
  assert.deepEqual(unsigned(plan), []);
  for (const lane of plan.map.lanes) {
    const expected = ["motorway", "motorway_link", "trunk", "trunk_link"].includes(lane.source_highway)
      ? lane.source_speed_mps : Math.min(13.89, lane.source_speed_mps ?? 11.11);
    assert.equal(lane.speed_limit_mps, expected, `${lane.id} ${lane.source_highway}`);
  }
  for (const lane of lanesOfWay(plan, 100)) assert.equal(lane.speed_limit_mps, 100 / 3.6);
  for (const lane of lanesOfWay(plan, 106)) assert.equal(lane.speed_limit_mps, 50 / 3.6);
  for (const lane of lanesOfWay(plan, 110)) assert.equal(lane.speed_limit_mps, 50 / 3.6, "secondary at 50 km/h");
});

test("v04 a route that uses a freeway lane desires the highest lane limit on its path", async () => {
  const { plan, scenario } = await importDiamond(snapshot => { for (const way of ways(snapshot, [106, 107, 108, 109])) way.tags.maxspeed = "60"; });
  const byId = new Map(plan.map.lanes.map(lane => [lane.id, lane]));
  const ramped = plan.routes.filter(route => route.lane_ids.some(id => byId.get(id).source_highway === "motorway_link") &&
    route.lane_ids.some(id => byId.get(id).source_highway === "motorway"));
  assert.ok(ramped.length >= 1);
  for (const route of ramped) assert.equal(route.desired_mps, 100 / 3.6, "ramp 60 plus motorway 100 desires 100");
  for (const route of plan.routes) if (route.lane_ids.some(id => byId.get(id).source_highway.startsWith("motorway")))
    assert.equal(route.desired_mps, Math.max(...route.lane_ids.map(id => byId.get(id).speed_limit_mps)));
  assert.ok(scenario.arrivals.some(arrival => arrival.desired_mps === 100 / 3.6));
});

test("v04 the C++ core drives above 16.7 m/s on the motorway lane and never above 60 km/h on the ramp lane",
  { skip: cli ? false : "JUNCTION_CORE_CLI is not set", timeout: 120_000 }, async t => {
    const { plan, scenario } = await importDiamond(snapshot => { for (const way of ways(snapshot, [106, 107, 108, 109])) way.tags.maxspeed = "60"; });
    const byId = new Map(plan.map.lanes.map(lane => [lane.id, lane]));
    const directory = await mkdtemp(join(tmpdir(), "v04-t8c-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const dir = join(directory, "pkg");
    await writeCorridorPackage(scenario, dir);
    const child = spawn(cli, [dir], { stdio: ["ignore", "pipe", "pipe"] });
    const closed = new Promise(done => child.on("close", done));
    // Only cars that use both the ramp and the motorway: the old rule capped exactly these at the ramp's 60 km/h everywhere.
    const samples = new Map();
    for await (const text of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      if (!text) continue;
      const row = JSON.parse(text);
      if (row.type !== "frame") continue;
      for (const agent of row.observation.agents) {
        const highway = byId.get(agent.lane_id)?.source_highway;
        if (highway === "motorway" || highway === "motorway_link") {
          const own = samples.get(agent.id) ?? { motorway: 0, motorway_link: 0 };
          own[highway] = Math.max(own[highway], Math.hypot(...agent.velocity_mps));
          samples.set(agent.id, own);
        }
      }
    }
    assert.equal(await closed, 0);
    const ramped = [...samples.values()].filter(own => own.motorway_link > 0 && own.motorway > 0);
    assert.ok(ramped.length >= 1, "at least one car drove the ramp and the motorway");
    const peak = { motorway: Math.max(...ramped.map(own => own.motorway)), motorway_link: Math.max(...ramped.map(own => own.motorway_link)) };
    assert.ok(peak.motorway > 16.7, `peak on the motorway ${peak.motorway}`);
    assert.ok(peak.motorway_link > 5, `a car drove the ramp (${peak.motorway_link})`);
    assert.ok(peak.motorway_link <= 60 / 3.6 + 0.01, `peak on the ramp ${peak.motorway_link}`);
  });

// Golden hash of an import with no freeway lane, taken on v04 before this change (secondary roads only; way 113 untagged).
// Re-taken when road heights changed (research/site-road-heights.mjs): without the motorway, way 112 is a bridge with
// nothing mapped beneath it, so it is level and says so (structure_kept_level). Heights, the ramp's vertices and the route
// length over them (802.04 -> 801.44 m) are all that changed; the arrivals are the same.
// Re-taken for the body types (research/vehicle-bodies.mjs): arrivals say their `variant`; without it the hash is the one before (39feefaf).
// Re-taken 2026-12-26 for the body shares by country; without `variant` still 39feefaf.
const NON_FREEWAY_HASH = "ec17528ebf85d3043a430598d9410c4454e4f3981dd208525d8b3fbe23241afb";

test("v04 an import with no freeway lane is byte-identical to the importer before the legal-speed change", async () => {
  const { plan, scenario } = await importDiamond(snapshot => {
    snapshot.elements = snapshot.elements.filter(row => row.type !== "way" || row.tags.highway === "secondary");
    for (const way of ways(snapshot, [113])) delete way.tags.maxspeed;
  });
  assert.ok(plan.map.lanes.length > 0);
  assert.ok(plan.map.lanes.every(lane => !("speed_limit_mps" in lane)));
  assert.deepEqual(unsigned(plan), []);
  const hash = createHash("sha256").update(JSON.stringify({ map: plan.map, routes: plan.routes, diag: plan.diagnostics,
    arrivals: scenario.arrivals })).digest("hex");
  assert.equal(hash, NON_FREEWAY_HASH);
});
