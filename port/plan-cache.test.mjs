// The plans kept on disk (port/plan-cache.mjs): nothing that was built from one may differ from what is built without.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { placeById } from "../studio/js/places.js";
import { missingPlaces } from "../research/private-places.mjs";
import { cachedPlan, programFiles, programHash } from "./plan-cache.mjs";
import { buildPlace, describePlaces } from "./place.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const scratch = t => {
  const directory = mkdtempSync(join(tmpdir(), "junction-plans-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};
const map = Buffer.from("a map"), area = { origin: { lat: 25, lon: 121 }, half_size_m: 150 };
// A planner that counts how often it is asked.
const counter = (plan = { canExport: true }) => {
  const make = () => { make.calls++; return plan; };
  make.calls = 0;
  return make;
};
const node = (code, env = {}) => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", code],
  { cwd: root, env: { ...process.env, ...env }, maxBuffer: 1 << 28 }));

test("without a directory, or without a hash of the program, nothing is kept", t => {
  const directory = scratch(t), make = counter();
  cachedPlan(map, area, {}, { make, hash: "program", directory: undefined });
  for (let i = 0; i < 2; i++) assert.equal(cachedPlan(map, area, {}, { make, hash: null, directory }).cached, false);
  assert.equal(make.calls, 3);
  assert.deepEqual(readdirSync(directory), []);
});

test("a plan comes back whole: maps, sets, undefined, minus zero and shared parts", t => {
  const directory = scratch(t), shared = [1.5, -0];
  const plan = { ways: new Map([[7, { highway: "primary" }]]), ids: new Set(["a"]), none: undefined, line: shared, same: shared, high: 0.1 + 0.2 };
  const options = { directory, hash: "program", make: counter(plan) };
  cachedPlan(map, area, {}, options);
  const { plan: back, cached } = cachedPlan(map, area, {}, options);
  assert.equal(cached, true);
  assert.deepStrictEqual(back, plan);
  assert.ok(Object.hasOwn(back, "none") && Object.is(back.line[1], -0) && back.line === back.same);
  // Each reader gets one of its own: what is built from a plan may write into it.
  back.ways.clear();
  assert.equal(cachedPlan(map, area, {}, options).plan.ways.size, 1);
});

test("another map, surroundings, area, setting or program is another plan", t => {
  const directory = scratch(t), make = counter();
  const settings = { walkSource: Buffer.from("footways"), demand: "normal", drivingSide: undefined, pedestrians: "none" };
  const ask = (changes = {}) => cachedPlan(changes.map ?? map, changes.area ?? area, { ...settings, ...changes.settings },
    { directory, make, hash: changes.hash ?? "program" }).cached;
  assert.equal(ask(), false);
  assert.equal(ask(), true);
  for (const changes of [{ map: Buffer.from("a mop") }, { area: { ...area, half_size_m: 151 } }, { settings: { walkSource: Buffer.from("footway") } },
    { settings: { demand: "peak" } }, { settings: { drivingSide: "left" } }, { settings: { pedestrians: "normal" } },
    { settings: { addedLater: new Map([["a", 1]]) } }, { settings: { addedLater: new Map([["a", 2]]) } }, { hash: "another program" }]) {
    assert.equal(ask(changes), false, JSON.stringify(changes));
    assert.equal(ask(changes), true, JSON.stringify(changes));
  }
});

test("a file cut short, changed, emptied or of another key is no plan, and is replaced", t => {
  const directory = scratch(t), make = counter({ canExport: true, line: [1, 2, 3] });
  const ask = settings => cachedPlan(map, area, settings, { directory, make, hash: "program" });
  ask({});
  const [name] = readdirSync(directory), path = join(directory, name), whole = readFileSync(path);
  ask({ demand: "peak" });
  const other = readFileSync(join(directory, readdirSync(directory).find(row => row !== name)));
  const flipped = Buffer.from(whole);
  flipped[flipped.length - 3] ^= 1;
  for (const [what, bytes] of Object.entries({ short: whole.subarray(0, whole.length - 1), header: whole.subarray(0, 32), flipped,
    empty: Buffer.alloc(0), other })) {
    writeFileSync(path, bytes);
    assert.equal(ask({}).cached, false, what);
    assert.ok(readFileSync(path).equals(whole), what);
    assert.equal(ask({}).cached, true, what);
  }
  assert.ok(readdirSync(directory).every(row => row.endsWith(".plan")), "nothing is left aside");
});

test("a directory that cannot be written costs the plan nothing", t => {
  const file = join(scratch(t), "a-file");
  writeFileSync(file, "");
  assert.deepEqual(cachedPlan(map, area, {}, { directory: join(file, "plans"), make: counter({ canExport: true }), hash: "program" }),
    { plan: { canExport: true }, cached: false });
});

test("the program's hash follows every file the planner imports, and its data", t => {
  const directory = scratch(t), write = (name, text) => writeFileSync(join(directory, name), text);
  mkdirSync(join(directory, "deep"));
  write("planner.mjs", 'import {\n  a,\n} from "./deep/a.mjs";\nimport "node:fs";\n');
  write("deep/a.mjs", 'export { b as a } from "../b.mjs";\n');
  write("b.mjs", "export const b = 1;\n");
  write("beside.mjs", "");
  const hash = () => programHash(directory, "planner.mjs", ["data.json"]);
  assert.deepEqual(programFiles(directory, "planner.mjs", ["data.json"]), ["b.mjs", "data.json", "deep/a.mjs", "planner.mjs"]);
  const first = hash();
  assert.match(first, /^[0-9a-f]{64}$/);
  write("beside.mjs", "// not a part of it");
  assert.equal(hash(), first);
  write("data.json", "{}");
  const second = hash();
  assert.notEqual(second, first);
  write("b.mjs", "export const b = 2;\n");
  assert.notEqual(hash(), second);
  rmSync(join(directory, "b.mjs"));
  assert.equal(hash(), null);
  assert.match(programHash(), /^[0-9a-f]{64}$/);
});

const places = describePlaces().places.filter(({ id }) => !missingPlaces([id === "hsinchu" ? "place-hsinchu-station" : id]).length);

test("every file the planner loads or reads at any place is in the program's hash or in the key", () => {
  // Heights are in the key (placeVerticalProfiles); the snapshots are its map and surroundings.
  const inKey = /^research\/fixtures\/[^/]+\/(vertical-profiles|osm|surroundings)\.json$|^studio\/fixtures\//;
  const used = node(`
    import fs from "node:fs";
    import { registerHooks, syncBuiltinESMExports } from "node:module";
    const used = new Set(), note = path => used.add(String(path).replace(/^file:\\/\\//, ""));
    registerHooks({ load(url, context, next) { note(url); return next(url, context); } });
    for (const name of ["readFileSync", "existsSync", "openSync", "readdirSync"]) {
      const real = fs[name];
      fs[name] = (path, ...rest) => { note(path); return real(path, ...rest); };
    }
    syncBuiltinESMExports();
    const loaded = await import("./research/site-scenario.mjs");
    const planner = [...used];
    const { buildPlace, describePlaces } = await import("./port/place.mjs");
    used.clear();
    // Only the plan: the build is left when it is made.
    for (const place of ${JSON.stringify(places)}) {
      try { buildPlace(place, { mark(part) { if (part === "plan") throw new Error("planned"); } }); }
      catch (error) { if (error.message !== "planned") throw error; }
    }
    console.log(JSON.stringify([...planner, ...used]));`).filter(path => path.startsWith(root)).map(path => path.slice(root.length));
  const known = new Set(programFiles());
  assert.ok(used.includes("research/site-osm.mjs"));
  assert.equal(used.some(path => path.endsWith("vertical-profiles.json")), Boolean(placeById("place-bridge-tunnel").elevation));
  assert.deepEqual(used.filter(path => !known.has(path) && !inKey.test(path)), []);
});

// The builds are made in processes of their own, so that a plan from the disk is met by one that never planned.
const builds = (place, seeds, env) => node(`
  import { createHash } from "node:crypto";
  import { buildPlace } from "./port/place.mjs";
  console.log(JSON.stringify(${JSON.stringify(seeds)}.map(seed => {
    const parts = [], { files, place } = buildPlace({ ...${JSON.stringify(place)}, seed }, { mark: part => parts.push(part) });
    return { plan: parts[1], place: { ...place, surroundings: null, footprints: null }, sha256: createHash("sha256").update(JSON.stringify(files)).digest("hex") };
  })));`, env);

test("at every place, two seeds from one stored plan are the packages made without it, byte for byte", async t => {
  const cases = [...places, ...places.filter(({ id }) => id === "place-chicago-pilsen" || id === "place-a05")
    .flatMap(({ id }) => [{ id, traffic: "trips" }, { id, traffic: "none" }, { id, traffic: "quiet", pedestrians: "some" }])];
  for (const place of cases) {
    await t.test(Object.values(place).join(" "), t => {
      const env = { JUNCTION_PLAN_CACHE: scratch(t) };
      const fresh = builds(place, [1, 2], { JUNCTION_PLAN_CACHE: "" });
      const plans = rows => rows.map(row => row.plan), results = rows => rows.map(({ plan, ...row }) => row);
      assert.notEqual(fresh[0].sha256, fresh[1].sha256);
      const first = builds(place, [1, 2, 1], env), second = builds(place, [2, 1], env);
      assert.deepEqual([plans(fresh), plans(first), plans(second)],
        [["plan", "plan"], ["plan", "stored_plan", "stored_plan"], ["stored_plan", "stored_plan"]]);
      assert.deepEqual(results(first), results([fresh[0], fresh[1], fresh[0]]));
      assert.deepEqual(results(second), results([fresh[1], fresh[0]]));
    });
  }
});

test("asking what there is to drive keeps the plan a build then uses", t => {
  const planCache = scratch(t), parts = [];
  const { JUNCTION_PLAN_CACHE: before } = process.env;
  process.env.JUNCTION_PLAN_CACHE = planCache;
  try {
    describePlaces({ id: "place-chicago-pilsen" });
  } finally {
    if (before === undefined) delete process.env.JUNCTION_PLAN_CACHE; else process.env.JUNCTION_PLAN_CACHE = before;
  }
  buildPlace({ id: "place-chicago-pilsen", traffic: "normal" }, { mark: part => parts.push(part), planCache });
  assert.equal(parts[1], "stored_plan");
});
