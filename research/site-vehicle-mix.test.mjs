import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { placeById } from "../studio/js/places.js";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createApproximateSiteScenario, planSiteScenario, previewSiteScenario } from "./site-scenario.mjs";
import { selectSite } from "./site-selection.mjs";

const SITES = {
  a05: { id: "place-a05", coords: "25.006206,121.312167", half: 150 },
  bridge: { id: "place-bridge-tunnel", coords: "24.2203678,121.689306", half: 150 },
  london: { id: "place-london-bloomsbury", coords: "51.5238,-0.1295", half: 80, drivingSide: "left" },
  chicago: { id: "place-chicago-pilsen", coords: "41.8560622,-87.6612638", half: 65 },
};
const plans = new Map();
async function plan(key, trafficProfile = "single") {
  const site = SITES[key];
  const bytes = plans.get(site.id) ?? await readFile(`research/fixtures/${site.id}/osm.json`);
  plans.set(site.id, bytes);
  return planSiteScenario(bytes, selectSite(site.coords, site.half).area, { trafficProfile, ...(site.drivingSide && { drivingSide: site.drivingSide }) });
}
const motorcycles = scenario => scenario.arrivals.filter(row => row.type === "motorcycle").length;
const sha = bytes => createHash("sha256").update(bytes).digest("hex");

async function packageHashes(scenario) {
  const root = await mkdtemp(join(process.cwd(), ".junction-vehicle-mix-"));
  try {
    const manifest = await writeCorridorPackage(scenario, join(root, "out"));
    const directory = join(root, "out");
    return { manifest: sha(await readFile(manifest)), arrivals: sha(await readFile(join(directory, "arrivals.json"))) };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("nothing set, no country default: the package is byte-identical to the one before this change (hashes taken on 4aed84d8)", async () => {
  // Taiwan has no cited traffic share, so these places keep the original every-third rule.
  const pinned = {
    "a05/single": ["20ab96eae1c2f6a57a3b32e487c2c4e2e57898790ff4a290877a33d0eef2e40b", "1784a025fdb2f2bdcb20be2e1c818d8639506aa3b76acd048d53e871c1c7d086"],
    "a05/mixed": ["f5ad32ff67da7671859a7ee9357eaab1cd1e1fb5790d598b4df44e00e0d3b86a", "efb14f5206d3fc71b9d0dae95666d46e12cef537cc6b0a3e14a3c7b13bd453c4"],
    "bridge/single": ["e1ac96aed5b2d1187f29c1711e652b5ec37dde7361716802e566a45d5b33bc54", "caa07f8bca74c31153f944ef3f3b1abfffe36816f9bd7989b55408d0460679f4"],
  };
  for (const [name, [manifest, arrivals]] of Object.entries(pinned)) {
    const [key, profile] = name.split("/");
    const scenario = createApproximateSiteScenario(await plan(key, profile), { seed: 42, mixPlace: placeById(SITES[key].id) });
    assert.equal(scenario.manifest.generation.motorcycle_percent, undefined, name);
    assert.equal(scenario.manifest.generation.motorcycle_mix, undefined, name);
    assert.deepEqual(await packageHashes(scenario), { manifest, arrivals }, name);
  }
});

test("a London or Chicago place with no setting uses its country's cited share and records where it came from", async () => {
  const london = createApproximateSiteScenario(await plan("london", "mixed"), { seed: 42, mixPlace: placeById("place-london-bloomsbury") });
  assert.equal(london.manifest.generation.motorcycle_percent, 1);
  assert.deepEqual(london.manifest.generation.motorcycle_mix, { kind: "jurisdiction", source_id: "GB", label: "英國道路交通統計 2023", measured_percent: 0.88 });
  // With 24 trips at 1 % the draw seldom picks a motorcycle; the old rule gave about a third.
  assert.ok(motorcycles(london) <= 2, `${motorcycles(london)} motorcycles of ${london.arrivals.length}`);
  const chicago = createApproximateSiteScenario(await plan("chicago"), { seed: 42 });
  assert.equal(chicago.manifest.generation.motorcycle_mix.source_id, "US", "found by coordinates alone, no place record needed");
  // The same package as asking for 1 % explicitly, apart from the recorded source.
  const explicit = createApproximateSiteScenario(await plan("chicago"), { seed: 42, motorcyclePercent: 1 });
  assert.deepEqual(chicago.arrivals, explicit.arrivals);
  assert.equal(explicit.manifest.generation.motorcycle_mix, undefined);
});

test("0 % produces no motorcycles and 100 % produces one on every route that allows it", async () => {
  for (const [key, profile] of [["london", "mixed"], ["a05", "mixed"], ["a05", "single"]]) {
    const none = createApproximateSiteScenario(await plan(key, profile), { seed: 7, motorcyclePercent: 0 });
    assert.equal(motorcycles(none), 0, `${key}/${profile} at 0 %`);
    assert.equal(none.manifest.generation.motorcycle_percent, 0);
    const base = await plan(key, profile);
    const all = createApproximateSiteScenario(base, { seed: 7, motorcyclePercent: 100 });
    const routes = base.routes ?? [base.route];
    assert.ok(routes.some(route => route.motorcycle_allowed), `${key}: some route allows motorcycles`);
    assert.ok(motorcycles(all) > 0);
    assert.equal(all.arrivals.every(row => row.type === "motorcycle"), routes.every(route => route.motorcycle_allowed));
  }
});

test("a place's own value outranks its country's, and the run's own setting outranks both", async () => {
  const own = { ...placeById("place-london-bloomsbury"), vehicleMix: { motorcyclePercent: 0, provenance: "測試用地點紀錄" } };
  const placeRun = createApproximateSiteScenario(await plan("london", "mixed"), { seed: 42, mixPlace: own });
  assert.equal(motorcycles(placeRun), 0);
  assert.equal(placeRun.manifest.generation.motorcycle_mix.kind, "place");
  assert.equal(placeRun.manifest.generation.motorcycle_mix.label, "測試用地點紀錄");
  const override = createApproximateSiteScenario(await plan("london", "mixed"), { seed: 42, mixPlace: own, motorcyclePercent: 100 });
  assert.ok(motorcycles(override) > 0);
  assert.equal(override.manifest.generation.motorcycle_mix, undefined);
});

test("the preview states the share, its source and the number the run will use", async () => {
  const london = previewSiteScenario(await plan("london", "mixed"), { seed: 42, mixPlace: placeById("place-london-bloomsbury") });
  assert.equal(london.traffic.motorcyclePercent, 1);
  assert.equal(london.traffic.motorcycleMix.text, "機車比例 1%（英國道路交通統計 2023，可修改）");
  const taiwan = previewSiteScenario(await plan("a05", "mixed"), { seed: 42, mixPlace: placeById("place-a05") });
  assert.equal(taiwan.traffic.motorcyclePercent, undefined);
  assert.equal(taiwan.traffic.motorcycleMix.text, "機車比例約 33%（預設假設，台灣尚無可引用的車流比例，可修改）");
  const zero = previewSiteScenario(await plan("london", "mixed"), { seed: 42, motorcyclePercent: 0 });
  assert.equal(zero.traffic.motorcycleMix.text, "機車比例 0%（本次設定，不會有機車）");
});

test("CLI: --vehicle-mix-place is checked, applies only to an export, and the output says which share was used", async t => {
  const root = await mkdtemp(join(process.cwd(), ".junction-vehicle-mix-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cli = (...args) => spawnSync(process.execPath, ["research/site-scenario-cli.mjs", SITES.london.coords, "--osm", "research/fixtures/place-london-bloomsbury/osm.json",
    "--half-size", "80", "--driving-side", "left", ...args], { encoding: "utf8" });
  const unknown = cli("--approximate", "--output", join(root, "a"), "--vehicle-mix-place", "place-nowhere");
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /Unknown --vehicle-mix-place/u);
  const preview = cli("--vehicle-mix-place", "place-london-bloomsbury");
  assert.notEqual(preview.status, 0, "needs --output like the other traffic controls");
  const ok = cli("--approximate", "--output", join(root, "b"), "--traffic-profile", "mixed", "--vehicle-mix-place", "place-london-bloomsbury");
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout).motorcycle_mix, { text: "機車比例 1%（英國道路交通統計 2023，可修改）", kind: "jurisdiction", percent: 1 });
  const zero = cli("--approximate", "--output", join(root, "c"), "--traffic-profile", "mixed", "--motorcycle-percent", "0");
  assert.equal(JSON.parse(zero.stdout).motorcycle_mix.text, "機車比例 0%（本次設定，不會有機車）");
  const arrivals = JSON.parse(await readFile(join(root, "c", "arrivals.json"), "utf8"));
  assert.equal((arrivals.arrivals ?? arrivals).filter(row => row.type === "motorcycle").length, 0);
});
