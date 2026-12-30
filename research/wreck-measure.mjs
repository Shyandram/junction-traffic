// One place, one seed: the same traffic with wrecks left for ever (off), with recovery (on) and with contacts changing nothing (none),
// counted by studio/js/accident-accounting.js. Descriptive only: nothing here is a gate.
//   JUNCTION_CORE_CLI=... node research/wreck-measure.mjs CASE SEED --load default|busy [--seconds 1800] [--demand LEVEL] --out DIR
//   node research/wreck-measure.mjs --report DIR
// CASE is a place id of studio/js/places.js or "hsinchu". --demand is settings.demand of a tree that has the demand model (branch
// w1-place-demand); without that model it changes nothing. BASE_CORE_CLI, if set, also runs "off" on that core and compares the bytes.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { selectSite, selectSiteBounds } from "./site-selection.mjs";
import { createAccidentLog, hotspots, HOTSPOT_NOTE } from "../studio/js/accident-accounting.js";
import { PLACES } from "../studio/js/places.js";

// ASSUMED "busy": the most trips the importer takes, asked for within about a minute (SITE_TRAFFIC_LIMITS caps a run at 64 trips)
const LOADS = { default: {}, busy: { trips: 64, vehiclesPerHour: 3600 } };
const root = new URL("../", import.meta.url);

const { values, positionals: [id, seed] } = parseArgs({ allowPositionals: true, options: { load: { type: "string", default: "default" },
  seconds: { type: "string", default: "1800" }, demand: { type: "string" }, out: { type: "string" }, report: { type: "string" } } });

async function input() {
  const settings = { trafficProfile: "mixed", ...(values.demand && { demand: values.demand }) };
  const place = PLACES.find(row => row.id === id);
  if (place) return { bytes: await readFile(new URL(place.snapshots[0].path, root)), place, area: selectSite(`${place.lat},${place.lon}`, place.halfSizeM).area,
    settings: { ...settings, drivingSide: place.drivingSide, ...(place.surroundings && { walkSource: await readFile(new URL(place.surroundings, root)) }) } };
  const bounds = JSON.parse(await readFile(new URL("studio/fixtures/hsinchu-bounds.json", root), "utf8"));
  // its turn restrictions have opening hours, so the run needs a clock (ASSUMED a weekday morning)
  return { bytes: await readFile(new URL("studio/fixtures/hsinchu-station-800x600.json", root)), area: selectSiteBounds(bounds).area,
    settings: { ...settings, turnCalendar: { start_time: "2026-12-07T08:00:00+08:00", time_zone: "Asia/Taipei" } } };
}

async function run(cli, directory, onFrame) {
  const hash = createHash("sha256");
  const child = spawn(cli, [directory, "--record-stride", "10"], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-400); });
  const closed = new Promise(resolve => child.on("close", resolve));
  for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
    hash.update(line).update("\n");
    if (!onFrame) continue;
    const row = JSON.parse(line);
    if (row.type === "frame") onFrame(row);
  }
  const code = await closed;
  if (code !== 0) throw new Error(`${cli}: ${code} ${stderr}`);
  return hash.digest("hex");
}

async function measure() {
  const { bytes, area, place, settings } = await input();
  const scenario = createApproximateSiteScenario(planSiteScenario(bytes, area, settings),
    { seed: Number(seed), durationSeconds: Number(values.seconds), mixPlace: place, ...LOADS[values.load] });
  const work = await mkdtemp(join(tmpdir(), "wreck-"));
  const directory = join(work, "package"), manifestPath = await writeCorridorPackage(scenario, directory);
  const built = JSON.parse(await readFile(manifestPath, "utf8"));
  const { wreck_clearance: wreck, ...off } = built.closed_loop;
  const { minor_contact_clearance: minor, crash_physics: crash, ...plain } = off;
  const variants = { off, on: built.closed_loop, none: { ...plain, contact_consequences: "record_only" } };
  const result = { case: id, load: values.load, seed: Number(seed), seconds: Number(values.seconds), requested: scenario.arrivals.length, map: scenario.map };
  for (const [name, closed_loop] of Object.entries(variants)) {
    await writeFile(manifestPath, JSON.stringify({ ...built, closed_loop }));
    const log = createAccidentLog({ stepS: built.step_ns / 1e9 }), started = performance.now();
    const sha256 = await run(process.env.JUNCTION_CORE_CLI, directory, row => log.observe(row));
    result[name] = { sha256, wall_s: Math.round((performance.now() - started) / 100) / 10, ...log.result() };
    if (name === "off" && process.env.BASE_CORE_CLI) result.off_bytes_as_base = await run(process.env.BASE_CORE_CLI, directory) === sha256;
  }
  await rm(work, { recursive: true, force: true });
  await writeFile(join(values.out, `${id}-${values.load}-${values.seconds}-${seed}.json`), JSON.stringify(result));
}

const mean = list => list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
const round = (value, digits = 1) => value === null ? null : Math.round(value * 10 ** digits) / 10 ** digits;

async function report(directory) {
  const rows = [];
  for (const file of (await readdir(directory)).filter(name => name.endsWith(".json")).sort()) rows.push(JSON.parse(await readFile(join(directory, file), "utf8")));
  for (const [key, group] of Map.groupBy(rows, row => `${row.case} ${row.load} ${row.seconds}`)) {
    console.log(`\n## ${key}  seeds ${group.length}  trips ${group[0].requested}  off=base bytes ${group.map(row => row.off_bytes_as_base ?? "-")}`);
    for (const name of ["off", "on", "none"]) {
      const runs = group.map(row => row[name]);
      const total = field => runs.reduce((sum, run) => sum + (run[field] ?? 0), 0);
      const view = window => ["served", "travel_time_mean_s", "queue_mean", "blocked_time_share", "seconds"]
        .map(field => round(mean(runs.map(run => run[window][field]).filter(value => value !== null)), field === "blocked_time_share" ? 3 : 1));
      console.log(name.padEnd(5), "finished", total("finished"), "| locked runs", runs.filter(run => run.stuck_at_end).length, "stuck", total("stuck_at_end"),
        "| contacts", runs.reduce((sum, run) => sum + run.encounters.length, 0), "first", runs.reduce((sum, run) => sum + run.encounters.filter(row => !row.secondary).length, 0),
        "| recovery", total("removed_by_recovery"), "300s", total("minor_contact_cleared"), "left", total("wrecks_left_at_end"),
        "| all [served,tt,queue,blocked,s]", JSON.stringify(view("with_accidents")), "| before", JSON.stringify(view("before_first_accident")));
    }
    // hotspots come from the runs as imported places are now run (recovery on)
    for (const spot of hotspots(group.map(row => row.on), group[0].map)) console.log("hotspot", JSON.stringify(spot));
  }
  console.log(`\n${HOTSPOT_NOTE}`);
}

await (values.report ? report(values.report) : measure());
