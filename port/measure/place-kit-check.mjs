// The stored form of real places (port/place-kit.mjs) over many drives: whether it is the same whatever the seed, the ends of the drive and
// what the program is told; whether native/map makes of it the very files JavaScript writes; and its signals for flows no seed has given.
//   JUNCTION_MAP_STEP=check JUNCTION_MAP_ADDON=<junction_map.node> [JUNCTION_PLACE=<junction_place>] node place-kit-check.mjs [PLACE ...]
// A line for each place, pedestrian level, traffic level and duration. JUNCTION_PLACE: two drives of each are also made by the program
// itself. JUNCTION_PEOPLE: the pedestrian levels, none,some unless given.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { mapCore } from "../../research/map-core.mjs";
import { approximateSignalCycles, scenarioParts, signalsOfFlows } from "../../research/site-scenario.mjs";
import { PLACES } from "../../studio/js/places.js";
import { checkStoredPlace, driveFiles, hashFiles, packagerFiles } from "../drive-package.mjs";
import { exact, kitOf, kitOfBuild } from "../place-kit.mjs";
import { buildPlace, describePlaces, TRAFFIC_LEVELS } from "../place.mjs";

const named = process.argv.slice(2), aside = mkdtempSync(join(tmpdir(), "junction-kits-")), program = hashFiles(packagerFiles());
const PEOPLE = process.env.JUNCTION_PEOPLE?.split(",") ?? ["none", "some"];
const SEEDS = [0, 1, 2, 3, 7, 42, 1009, 4294967295, Number.MAX_SAFE_INTEGER], FLOWS = 40;
const hash = text => createHash("sha256").update(text).digest("hex");
let bad = 0, state = 1;
const random = () => (state = Math.imul(state, 1664525) + 1013904223 >>> 0) / 2 ** 32;

// Signals of random flows: heavy turns, empty roads, any numbers.
function flowsAlike(plan, stored, arrows) {
  const ids = stored.movements.map(([id]) => id), text = exact(stored);
  for (let round = 0; round < FLOWS; round++) {
    const most = [30, 300, 900, 3000][round % 4], values = ids.map(() => random() < 0.2 ? 0 : random() * most);
    const { map, plans } = signalsOfFlows(plan, new Map(ids.map((id, i) => [id, values[i]])));
    const own = JSON.parse(mapCore.placeSignals(text, JSON.stringify(values)));
    const metadata = { ...map.import_metadata, ...stored.metadata_after };
    if (own.cycles !== `${JSON.stringify(approximateSignalCycles(plans), null, 2)}\n`) throw new Error(`signals of random flows ${round}: the cycles`);
    for (const [name, value] of [["yield_rules", map.yield_rules], ["signal_groups", map.signal_groups ?? []], ["import_metadata", metadata]]) {
      if (JSON.stringify(own[name]) !== JSON.stringify(value)) throw new Error(`signals of random flows ${round}: ${name}`);
    }
    arrows.add((map.signal_groups ?? []).filter(row => row.id.endsWith(":left")).map(row => row.id).join());
  }
}

function byProgram(spec, written, kit) {
  const stored = join(aside, "stored"), directory = join(aside, "made");
  writeFileSync(stored, kit);
  rmSync(directory, { recursive: true, force: true });
  const { status, stderr } = spawnSync(process.env.JUNCTION_PLACE, [stored, JSON.stringify(spec), directory], { encoding: "utf8" });
  if (status !== 0) throw new Error(`junction_place: ${stderr}`);
  if (readdirSync(directory).sort().join() !== written.map(([name]) => name).sort().join()) throw new Error(`junction_place wrote ${readdirSync(directory)}`);
  for (const [name, text] of written) if (readFileSync(join(directory, name), "utf8") !== text) throw new Error(`junction_place wrote another ${name}`);
}

try {
  for (const id of named.length ? named : [...PLACES.filter(row => row.snapshots.length).map(row => row.id), "hsinchu"]) {
    const { routes } = describePlaces({ id }), others = [routes[0], routes.at(-1), routes[Math.floor(routes.length / 2)]];
    for (const pedestrians of PEOPLE) for (const traffic of TRAFFIC_LEVELS) for (let duration_s of { normal: [undefined, 240], trips: [undefined, "last", 1700] }[traffic] ?? [undefined]) {
      // as short as the first seed's trips allow: some of the others then need longer
      if (duration_s === "last") duration_s = Math.ceil(JSON.parse(buildPlace({ id, traffic, pedestrians, seed: SEEDS[0] }).files.find(([name]) => name === "arrivals.json")[1]).at(-1).tick / 10);
      const base = { id, traffic, pedestrians, ...(duration_s && { duration_s }) };
      const specs = [...SEEDS.map(seed => ({ ...base, seed })), ...others.flatMap(({ entry, exit }, i) => [{ ...base, seed: 11 + i, entry, exit }, { ...base, seed: 21 + i, entry }]),
        { ...base, seed: 5, exit: others[0].exit, entry_time_s: 9, visibility: true, signal_timing: true, ground_truth: true,
          range_sensors: [{ id: "front", mount: { position_m: [1, 0, 1], yaw_rad: 0 }, range_m: 50 }] }];
      let first, kit, same = 0, byItself = 0, refused = 0;
      const wrong = [], arrows = new Set(), drawn = new Set(), fail = (what, spec) => wrong.push(`${what.slice(0, 300)} (${JSON.stringify(spec)})`);
      for (const spec of specs) {
        let build;
        try {
          build = buildPlace(spec, { planCache: aside });
        } catch (error) { // an end that this hour's map has not: C++ is to say the same
          try {
            mapCore.openPlace(kit, JSON.stringify(spec));
            fail(`only JavaScript refuses it: ${error.message}`, spec);
          } catch (other) {
            if (other.message === error.message) refused++;
            else fail(`refused in other words: ${other.message}`, spec);
          }
          continue;
        }
        try {
          const { head, texts } = kitOf(build);
          const parts = { ...Object.fromEntries(Object.entries(head).map(([key, value]) => [`head ${key}`, exact(value) ?? ""])), ...texts };
          if (!first) {
            first = parts;
            kit = kitOfBuild(build, spec, program); // the others are opened from this one
            if (head.signals) flowsAlike(scenarioParts.get(build.scenario).plan, head.signals, arrows);
          }
          for (const key of new Set([...Object.keys(first), ...Object.keys(parts)])) if (first[key] !== parts[key]) fail(`the stored form's ${key}`, spec);
          const written = driveFiles(build, spec, program);
          checkStoredPlace(build, spec, written, program, kit);
          drawn.add(build.scenarioSha256);
          same++;
          if (process.env.JUNCTION_PLACE && (spec === specs.at(-1) || spec === specs[1])) { byProgram(spec, written, kit); byItself++; }
        } catch (error) {
          fail(error.message, spec);
        }
      }
      bad += wrong.length > 0;
      console.log(JSON.stringify({ id, pedestrians, traffic, duration_s, drives: specs.length, alike: wrong.length === 0, opened_alike: same, refused_alike: refused, scenarios: drawn.size, by_program: byItself,
        random_flows: arrows.size && FLOWS, arrow_sets: arrows.size, bytes: kit?.length, stored: hash(JSON.stringify(first ?? null)).slice(0, 16),
        ...(wrong.length && { wrong: wrong.slice(0, 5), count: wrong.length }) }));
    }
  }
} finally {
  rmSync(aside, { recursive: true, force: true });
}
process.exitCode = bad ? 1 : 0;
