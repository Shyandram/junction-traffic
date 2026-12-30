// A stored place (place-kit.mjs) and junction_place, which opens it without Node. Over every place and level: port/measure/place-kit-check.mjs.
// The program and the addon are native/map's: JUNCTION_PLACE=<junction_place>, JUNCTION_MAP_ADDON=<junction_map.node>.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { approximateSignalCycles, signalsOfFlows } from "../research/site-scenario.mjs";
import { hashFiles, packagerFiles, writeDrivePackage } from "./drive-package.mjs";
import { exact, KIT_FORMAT, kitOf, kitPlace, signalsOf, writePlaceKit } from "./place-kit.mjs";
import { buildPlace, describePlaces } from "./place.mjs";

const program = process.env.JUNCTION_PLACE, addon = process.env.JUNCTION_MAP_ADDON;
const PILSEN = { id: "place-chicago-pilsen", traffic: "quiet", duration_s: 60 };
const { routes } = describePlaces({ id: PILSEN.id }), [{ entry, exit }] = routes;
const DRIVES = [{ seed: 3 }, { seed: 4, entry, exit }, { seed: 5, exit, entry_time_s: 9, visibility: true, signal_timing: true, ground_truth: true,
  range_sensors: [{ id: "front", mount: { position_m: [1, 0, 1], yaw_rad: 0 }, range_m: 50 }] }];
const scratch = t => {
  const directory = mkdtempSync(join(tmpdir(), "junction-stored-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};
const contents = directory => Object.fromEntries(readdirSync(directory).sort().map(name => [name, readFileSync(join(directory, name), "utf8")]));

test("what is stored is the same whatever a drive chooses", () => {
  for (const place of [{ ...PILSEN, pedestrians: "some" }, { ...PILSEN, traffic: "trips", duration_s: undefined }]) {
    const [first, ...others] = DRIVES.map(drive => kitOf(buildPlace({ ...place, ...drive })));
    for (const other of others) {
      assert.equal(exact(other.head), exact(first.head));
      assert.deepEqual(other.texts, first.texts);
    }
  }
  assert.deepEqual(kitPlace({ ...PILSEN, ...DRIVES[2] }), { ...PILSEN, pedestrians: "none" });
});

test("junction_place writes the directory of drive-package.mjs for any drive", { skip: !program && "JUNCTION_PLACE is not given" }, t => {
  const directory = scratch(t), files = hashFiles(packagerFiles());
  for (const [i, place] of [PILSEN, { ...PILSEN, traffic: "trips", duration_s: undefined, pedestrians: "some" }].entries()) {
    const stored = join(directory, `stored-${i}`);
    writePlaceKit(place, stored, { program: files });
    for (const drive of DRIVES) {
      const spec = { ...place, ...drive }, [mine, theirs] = ["js", "cpp"].map(name => join(directory, name));
      const hash = writeDrivePackage(spec, mine, { program: files }), done = spawnSync(program, [stored, JSON.stringify(spec), theirs], { encoding: "utf8" });
      assert.equal(done.stderr, "");
      assert.equal(done.stdout, `${hash}\n`);
      assert.deepEqual(contents(theirs), contents(mine));
      for (const path of [mine, theirs]) rmSync(path, { recursive: true });
    }
  }
  const many = spawnSync(program, [join(directory, "stored-0"), JSON.stringify({ ...PILSEN, seed: [3, 9] }), join(directory, "many")], { encoding: "utf8" });
  assert.equal(many.status, 0, many.stderr);
  assert.deepEqual(readdirSync(join(directory, "many", PILSEN.id)).sort(), ["seed-3", "seed-9"]);
  writeDrivePackage({ ...PILSEN, seed: 9 }, join(directory, "nine"), { program: files });
  assert.deepEqual(contents(join(directory, "many", PILSEN.id, "seed-9")), contents(join(directory, "nine")));
});

test("junction_place says what is wrong and what makes the stored place again", { skip: !program && "JUNCTION_PLACE is not given" }, t => {
  const directory = scratch(t), stored = join(directory, "pilsen.place"), out = join(directory, "out");
  writePlaceKit(PILSEN, stored);
  const refuses = (why, spec = PILSEN, path = stored, ...rest) => {
    const { status, stderr } = spawnSync(program, [path, JSON.stringify(spec), out, ...rest], { encoding: "utf8" });
    assert.equal(status, 1);
    assert.ok(why instanceof RegExp ? why.test(stderr) : stderr === `${why}\n`, stderr);
    assert.ok(!existsSync(out));
  };
  const again = path => `node port/place-kit.mjs '{"id":"place-chicago-pilsen","traffic":"quiet","duration_s":60}' ${path}\n`;
  const bytes = readFileSync(stored), other = join(directory, "other.place");
  const names = (why, path) => new RegExp(`${why}[^]*\n  ${again(path).replaceAll(/[{}.()]/g, "\\$&")}$`);
  refuses(names("there is no stored place", other), { ...PILSEN, seed: 8 }, other);
  for (const [damaged, why] of [[bytes.subarray(0, -1), "damaged or not whole"], [Buffer.concat([bytes.subarray(0, 5000), Buffer.from("x"), bytes.subarray(5001)]), "damaged or not whole"],
    [Buffer.from("{}"), "not a stored place of this version"], [Buffer.alloc(0), "not a stored place of this version"]]) {
    writeFileSync(other, damaged);
    refuses(names(why, other), PILSEN, other);
  }
  // made with another version of a program file; and a file of the program that has changed since
  const rest = bytes.toString("utf8").slice(bytes.indexOf(10) + 1).replace(/("port\/place\.mjs":")[0-9a-f]{64}/, `$1${"0".repeat(64)}`);
  writeFileSync(other, `${KIT_FORMAT} ${createHash("sha256").update(rest).digest("hex")}\n${rest}`);
  refuses(names("it is old: .*port/place.mjs not the same", other), PILSEN, other);
  const elsewhere = bytes.toString("utf8").slice(bytes.indexOf(10) + 1).replace(/("native":")[0-9a-f]{64}/, `$1${"0".repeat(64)}`);
  writeFileSync(other, `${KIT_FORMAT} ${createHash("sha256").update(elsewhere).digest("hex")}\n${elsewhere}`);
  refuses(/another version of native\/map than this junction_place; build native\/map again/, PILSEN, other);
  refuses(names("it is old: .* more not the same under", stored), PILSEN, stored, "--root", directory);
  for (const [change, why] of [[{ traffic: "peak" }, 'it holds traffic "quiet", not "peak"'], [{ pedestrians: "some" }, 'it holds pedestrians "none", not "some"'],
    [{ duration_s: 61 }, "it holds duration_s 60, not 61"], [{ id: "place-a05" }, 'it holds id "place-chicago-pilsen", not "place-a05"'], [{ colour: 1 }, "unknown place field colour"]]) {
    refuses(new RegExp(`${why}[^]*node port/place-kit.mjs`), { ...PILSEN, ...change });
  }
  // What a drive chooses wrongly is told as buildPlace tells it.
  const lanes = JSON.parse(buildPlace(PILSEN).files.find(([name]) => name === "map.json")[1]).lanes, { entries, exits } = describePlaces({ id: PILSEN.id });
  const inner = lanes.find(lane => ![...entries, ...exits].some(row => (row.id ?? row) === lane.id));
  let told = 0;
  for (const change of [{ seed: -1 }, { seed: 1.5 }, { seed: "3" }, { seed: null }, { entry: "nowhere" }, { exit: "nowhere" }, { entry: inner.id }, { exit: inner.id }, { entry: exit }, { exit: entry },
    { entry_time_s: 1000 }, { entry_time_s: -1 }, { entry_time_s: "9" }, { range_sensors: [] }]) {
    const spec = { ...PILSEN, ...change };
    let why;
    try { buildPlace(spec); } catch (error) { why = error.message; }
    if (why === undefined) continue; // a lane inside that can be driven from
    refuses(why, spec);
    told++;
  }
  assert.ok(told >= 11, `${told}`);
});

// Two roads that cross, each approach with a lane of its own for the turn across: which of them get an arrow follows the flows.
function crossroads(origin, side) {
  const lanes = [], movements = [], groups = [], turned = (k, [x, y]) => [[x, y, 0], [-y, x, 0], [-x, -y, 0], [y, -x, 0]][k], over = side === "left" ? 1 : -1;
  const lane = (id, k, from, to, segment, width) => lanes.push({ id, centerline_m: [turned(k, from), turned(k, to)], source_segment_id: segment, width_m: width, source_speed_mps: [13.89, 8.3][k % 2] });
  for (const k of [0, 1, 2, 3]) {
    lane(`in${k}`, k, [-60, over * 5], [-14, over * 5], `road${k}`, 3.25);
    lane(`turn${k}`, k, [-60, over * 1.6], [-14, over * 1.6], `road${k}`, 3);
    lane(`out${k}`, k, [14, over * 5], [60, over * 5], `away${k}`, 3.4);
  }
  for (const k of [0, 1, 2, 3]) {
    movements.push({ id: `go${k}`, incoming_lane_id: `in${k}`, outgoing_lane_id: `out${k}`, path_m: [turned(k, [-14, over * 5]), turned(k, [14, over * 5])] });
    const to = lanes.find(row => row.id === `out${(k + (side === "left" ? 3 : 1)) % 4}`).centerline_m[0];
    movements.push({ id: `cross${k}`, incoming_lane_id: `turn${k}`, outgoing_lane_id: `out${(k + (side === "left" ? 3 : 1)) % 4}`, path_m: [turned(k, [-14, over * 1.6]), turned(k, [-3, over * 1.6]), to] });
    groups.push({ id: `light${k}`, source_node_id: 7, movement_ids: [`go${k}`, `cross${k}`], stop_line_ids: [`stop:in${k}`, `stop:turn${k}`] });
  }
  return { lanes, movements, signal_groups: groups, yield_rules: [{ id: "yield:cross0", movement_id: "cross0", priority_movement_ids: ["go1"], min_gap_s: 4 }],
    import_metadata: { driving_side: side, area: { origin } } };
}

test("signals for any flows: arrows where the turns ask for them, greens and give-way rules", { skip: !addon && "JUNCTION_MAP_ADDON is not given" }, () => {
  const core = createRequire(import.meta.url)(resolve(addon)), arrows = new Set(), cycles = new Set();
  let state = 7;
  const random = () => (state = Math.imul(state, 1664525) + 1013904223 >>> 0) / 2 ** 32;
  for (const [lat, lon, side] of [[25, 121.5, "right"], [41.9, -87.7, "right"], [51.5, -0.1, "left"], [35.67, 139.76, "left"], [48.86, 2.35, "right"]]) {
    const plan = { map: crossroads({ lat, lon }, side), demand: "normal", pedestrianRules: [] }, stored = signalsOf(plan, plan.map.import_metadata);
    for (let round = 0; round < 400; round++) {
      const values = stored.movements.map(() => random() < 0.1 ? 0 : random() * [40, 400, 1500][round % 3]);
      const { map, plans } = signalsOfFlows(plan, new Map(stored.movements.map(([id], i) => [id, values[i]])));
      const made = JSON.parse(core.placeSignals(exact(stored), JSON.stringify(values)));
      assert.equal(made.cycles, `${JSON.stringify(approximateSignalCycles(plans), null, 2)}\n`);
      for (const key of ["yield_rules", "signal_groups", "import_metadata"]) assert.equal(JSON.stringify(made[key]), JSON.stringify(map[key]));
      arrows.add(`${lat} ${map.signal_groups.map(row => row.id)}`);
      cycles.add(plans[0].cycle);
    }
  }
  assert.ok(arrows.size > 20 && cycles.size > 100, `${arrows.size} sets of arrows, ${cycles.size} cycles`);
});

test("check mode tells a difference in any file", { skip: !addon && "JUNCTION_MAP_ADDON is not given" }, () => {
  const done = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { mapCounts } from "./research/map-core.mjs";
    import { checkStoredPlace, driveFiles, hashFiles, packagerFiles } from "./port/drive-package.mjs";
    import { buildPlace } from "./port/place.mjs";
    const spec = ${JSON.stringify({ ...PILSEN, ...DRIVES[2], pedestrians: "some" })}, program = hashFiles(packagerFiles()), build = buildPlace(spec);
    const files = driveFiles(build, spec, program);
    checkStoredPlace(build, spec, files, program);
    checkStoredPlace(build, spec, driveFiles(build, spec));
    assert.equal(mapCounts.places, 2);
    assert.ok(files.length >= 8);
    files.forEach(([name, text], i) => assert.throws(() => checkStoredPlace(build, spec, files.with(i, [name, text.replace(/[0-9](?=[^0-9]*$)/, d => 9 - d)]), program), { message: new RegExp(name) }));
    assert.throws(() => checkStoredPlace(build, spec, files.slice(0, -1), program), /the files/);`],
  { cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8", env: { ...process.env, JUNCTION_MAP_STEP: "check" } });
  assert.equal(done.status, 0, done.stderr);
});
