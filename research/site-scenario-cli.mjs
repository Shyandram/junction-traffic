import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { requireValid } from "./road-map.mjs";
import { readJson } from "./scene-input.mjs";
import { createApproximateSiteScenario, planSiteScenario, previewSiteScenario, readSiteSnapshot } from "./site-scenario.mjs";
import { selectSite, selectSiteBounds } from "./site-selection.mjs";
import { corridorRunReport } from "./corridor-run-report.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";
import { placeById } from "../studio/js/places.js";
import { resolveVehicleMix } from "../studio/js/vehicle-mix.js";

const usage = [
  'Usage: node research/site-scenario-cli.mjs "<lat,lon or Google Maps URL>" --osm SNAPSHOT.json [--half-size METRES]',
  '   or: node research/site-scenario-cli.mjs --bounds \'{"minlat":S,"minlon":W,"maxlat":N,"maxlon":E}\' --osm SNAPSHOT.json',
  "       [--source-record SOURCES.json] [--cross-sections SECTIONS.json] [--vertical-profiles PROFILES.json]",
  "       [--route-from LANE --route-to LANE] [--map]",
  "       [--traffic-profile single|mixed|peak|closure|crash]",
  "       [--driving-side left|right]                     (default: the location's, driving-side.mjs)",
  "       [--start-time ISO_TIMESTAMP_WITH_OFFSET --time-zone IANA_ZONE]",
  "       [--walk-from NODE --walk-to NODE]",
  "       [--pedestrians none|few|some|many]           (assumed demand; default none)",
  "       [--walk-source SURROUNDINGS.json]   (crossings and footways; default: surroundings.json beside osm.json)",
  "       [--pedestrian-rules new|original|give_way,parallel_walk,avoid]   (with --pedestrians; default original)",
  "       [--walk-crossing OSM_WAY_ID]",
  "       [--walk-signal OSM_WAY_ID:CONTROLLER_OSM_NODE_ID[,OTHER_CONTROLLER]]",
  "       [--refuge-capacity OSM_ISLAND_WAY_ID:CAPACITY]",
  "       [--ambient-weather WEATHER.json] [--tunnel-clearance METRES]",
  "       [--demand none|quiet|normal|peak]             (arrivals from counts or road classes; default none)",
  "       [--turn-speed]                                  (curves at measured side accelerations; default off)",
  "       [--buses timetable]                              (city buses by their timetable, with --demand; Taipei only; default none)",
  "       [--approximate --output NEW_DIRECTORY [--seed INTEGER] [--trips INTEGER]",
  "        [--vehicles-per-hour INTEGER] [--motorcycle-percent INTEGER] [--vehicle-mix-place PLACE_ID] [--clearance-seconds INTEGER] [--duration-seconds INTEGER]]",
  "       [--mend-turns]   (site-turn-mend.mjs: not yet on)",
  "       [--crash-lane LANE_ID] [--crash-speed-kmh INTEGER] [--no-crash-physics]",
].join("\n");

function positiveIntegerPairs(rows = [], syntax, uniqueError, multipleValues = false) {
  const result = new Map();
  const pattern = multipleValues ? /^[1-9]\d*:[1-9]\d*(?:,[1-9]\d*)*$/ : /^[1-9]\d*:[1-9]\d*$/;
  for (const row of rows) {
    requireValid(pattern.test(row), syntax);
    const [key, encoded] = row.split(":");
    const id = Number(key), values = encoded.split(",").map(Number);
    requireValid(Number.isSafeInteger(id) && values.every(Number.isSafeInteger), syntax);
    requireValid(!result.has(id), uniqueError);
    result.set(id, values.length === 1 ? values[0] : values);
  }
  return result;
}

try {
  const { values, positionals, tokens } = parseArgs({ allowPositionals: true, tokens: true, options: {
    help: { type: "boolean" }, osm: { type: "string" }, bounds: { type: "string" }, "half-size": { type: "string", default: "150" },
    "source-record": { type: "string" }, "cross-sections": { type: "string" }, "route-from": { type: "string" }, "route-to": { type: "string" },
    "vertical-profiles": { type: "string" },
    "driving-side": { type: "string" },
    "start-time": { type: "string" }, "time-zone": { type: "string" },
    "walk-from": { type: "string" }, "walk-to": { type: "string" },
    "walk-crossing": { type: "string", multiple: true },
    pedestrians: { type: "string" }, "walk-source": { type: "string" }, "pedestrian-rules": { type: "string" },
    "walk-signal": { type: "string", multiple: true },
    "refuge-capacity": { type: "string", multiple: true },
    "ambient-weather": { type: "string" }, "tunnel-clearance": { type: "string" },
    map: { type: "boolean" }, approximate: { type: "boolean" }, output: { type: "string" },
    demand: { type: "string" }, buses: { type: "string" }, "turn-speed": { type: "boolean" }, seed: { type: "string" }, trips: { type: "string" }, "traffic-profile": { type: "string" },
    "vehicles-per-hour": { type: "string" }, "motorcycle-percent": { type: "string" }, "vehicle-mix-place": { type: "string" }, "clearance-seconds": { type: "string" },
    "duration-seconds": { type: "string" },
    "crash-lane": { type: "string" }, "crash-speed-kmh": { type: "string" }, "no-crash-physics": { type: "boolean" }, "mend-turns": { type: "boolean" }, ...resultJsonOption,
  } });
  if (values.help && tokens.length === 1) console.log(usage);
  else {
    const names = tokens.filter(token => token.kind === "option" && !["walk-crossing", "walk-signal", "refuge-capacity"].includes(token.name))
      .map(token => token.name);
    requireValid(new Set(names).size === names.length, "Duplicate site option");
    requireValid(!values.help && values.osm && (values.bounds === undefined ? positionals.length === 1 :
      positionals.length === 0 && !names.includes("half-size")), usage);
    requireValid(Boolean(values["route-from"]) === Boolean(values["route-to"]), "Expected both --route-from and --route-to");
    requireValid(Boolean(values["walk-from"]) === Boolean(values["walk-to"]), "Expected both --walk-from and --walk-to");
    requireValid((values["start-time"] === undefined) === (values["time-zone"] === undefined),
      "Expected both --start-time and --time-zone");
    requireValid(Boolean(values.output) === Boolean(values.approximate), "Use --approximate with --output to export an approximate scene");
    requireValid(values.output || values["traffic-profile"] === "crash" ||
      ["seed", "trips", "vehicles-per-hour", "motorcycle-percent", "vehicle-mix-place", "clearance-seconds", "duration-seconds", "crash-lane", "crash-speed-kmh", "no-crash-physics"]
        .every(key => values[key] === undefined), "Traffic controls apply to an exported scene or crash preview");
    requireValid(values.output || (values["ambient-weather"] === undefined && values["tunnel-clearance"] === undefined),
      "Weather and tunnel clearance apply to an exported scene");
    const selection = values.bounds === undefined ? selectSite(positionals[0], Number(values["half-size"])) :
      selectSiteBounds(JSON.parse(values.bounds));
    const endpoints = values["route-from"] ? { start: values["route-from"], end: values["route-to"] } : undefined;
    const walkingEndpoints = values["walk-from"] ? { start: values["walk-from"], end: values["walk-to"] } : undefined;
    const walkCrossings = values["walk-crossing"]?.map(id => (/^[1-9]\d*$/.test(id) ? Number(id) : NaN));
    const walkSignals = positiveIntegerPairs(values["walk-signal"], "Use --walk-signal OSM_WAY_ID:CONTROLLER_OSM_NODE_ID[,OTHER_CONTROLLER]",
      "Expected unique OSM pedestrian crossing way IDs", true);
    const refugeCapacities = positiveIntegerPairs(values["refuge-capacity"], "Use --refuge-capacity OSM_ISLAND_WAY_ID:CAPACITY",
      "Expected unique OSM refuge way IDs");
    const [snapshot, sourceRecord, crossSections, verticalProfiles, ambientWeather] = await Promise.all([
      readSiteSnapshot(values.osm), values["source-record"] === undefined ? undefined : readJson(values["source-record"]),
      values["cross-sections"] === undefined ? undefined : readSiteSnapshot(values["cross-sections"]),
      values["vertical-profiles"] === undefined ? undefined : readSiteSnapshot(values["vertical-profiles"]),
      values["ambient-weather"] === undefined ? undefined : readJson(values["ambient-weather"]),
    ]);
    // The surroundings beside a place's osm.json hold its crossings, which are where its cars stop: read unasked.
    const beside = basename(values.osm) === "osm.json" ? join(dirname(values.osm), "surroundings.json") : undefined;
    const walkPath = values["walk-source"] ?? (beside && existsSync(beside) ? beside : undefined);
    const walkSource = walkPath === undefined ? undefined : await readSiteSnapshot(walkPath);
    const tunnelClearanceM = values["tunnel-clearance"] === undefined ? undefined : Number(values["tunnel-clearance"]);
    const plan = planSiteScenario(snapshot, selection.area, { endpoints, walkingEndpoints, sourceRecord, crossSections, verticalProfiles,
      walkCrossings, walkSignals, refugeCapacities, pedestrians: values.pedestrians, pedestrianRules: values["pedestrian-rules"], demand: values.demand, buses: values.buses, walkSource, drivingSide: values["driving-side"], trafficProfile: values["traffic-profile"],
      includeTunnelSections: tunnelClearanceM !== undefined, mendShortTurns: values["mend-turns"],
      ...(values["start-time"] !== undefined && { turnCalendar: { start_time: values["start-time"], time_zone: values["time-zone"] } }) });
    const mixPlace = values["vehicle-mix-place"] === undefined ? undefined : placeById(values["vehicle-mix-place"]);
    requireValid(values["vehicle-mix-place"] === undefined || mixPlace, "Unknown --vehicle-mix-place");
    const optionalNumber = key => values[key] === undefined ? undefined : Number(values[key]);
    const trafficSettings = { seed: Number(values.seed ?? 42), trips: optionalNumber("trips"), vehiclesPerHour: optionalNumber("vehicles-per-hour"),
      motorcyclePercent: optionalNumber("motorcycle-percent"), clearanceSeconds: optionalNumber("clearance-seconds"),
      durationSeconds: optionalNumber("duration-seconds"),
      crashKmh: optionalNumber("crash-speed-kmh"), crashLaneId: values["crash-lane"], mixPlace };
    const crashPreview = !values.output && plan.trafficProfile === "crash" ? previewSiteScenario(plan, trafficSettings) : null;
    let manifest;
    let motorcycleMix;
    let actionsLog;
    let tunnelWeather;
    let run = null;
    let summaries;
    if (values.output) {
      const scenario = createApproximateSiteScenario(plan, { ...trafficSettings, ambientWeather, tunnelClearanceM,
        crashPhysics: !values["no-crash-physics"], turnSpeed: values["turn-speed"] });
      const { text, kind, displayPercent } = resolveVehicleMix({ explicit: trafficSettings.motorcyclePercent, place: mixPlace,
        origin: plan.map.import_metadata.area.origin });
      motorcycleMix = { text, kind, percent: displayPercent };
      manifest = await writeCorridorPackage(scenario, values.output);
      if (scenario.actions) actionsLog = join(dirname(manifest), "actions.jsonl");
      tunnelWeather = scenario.manifest.generation.tunnel_weather;
      if (values["result-json"]) run = corridorRunReport({ scenario, actions: scenario.actions ?? null });
    }
    console.log(JSON.stringify({
      selection, source: plan.map.import_metadata.source, driving_side: plan.map.import_metadata.driving_side,
      diagnostics: crashPreview?.diagnostics ?? plan.diagnostics,
      ...(plan.map.import_metadata.cross_sections && { cross_sections: plan.map.import_metadata.cross_sections }),
      ...(plan.map.import_metadata.vertical_profiles && { vertical_profiles: plan.map.import_metadata.vertical_profiles }),
      route: plan.route, can_export_approximate: crashPreview?.canRun ?? plan.canExport,
      ...(crashPreview && { crash_lanes: crashPreview.crash_lanes, ...(crashPreview.crash && { crash: crashPreview.crash }) }),
      ...(plan.trafficProfile !== "single" && { traffic_profile: plan.trafficProfile, routes: plan.routes }),
      ...(plan.turnCalendar && { turn_calendar: plan.turnCalendar }),
      ...(manifest && { motorcycle_mix: motorcycleMix }),
      ...(plan.walking && { walking: plan.walking }),
      ...(tunnelWeather && { tunnel_weather: tunnelWeather }),
      ...(plan.map.pedestrian_network?.refuges && { refuges: plan.map.pedestrian_network.refuges }),
      summaries: summaries = { lanes: plan.map.lanes.length, movements: plan.map.movements.length, phase_groups: plan.map.signal_groups.length,
        ...(plan.map.pedestrian_network && { walk_links: plan.map.pedestrian_network.links.length }),
        ...(plan.map.lane_change_zones && { lane_change_zones: plan.map.lane_change_zones.length }) },
      ...(manifest && { manifest }), ...(actionsLog && { actions_log: actionsLog }),
      ...(values.map && { map: plan.map }),
    }, null, 2));
    // Map element counts (lanes, movements, signal phase groups, walk links, lane-change zones) are counts.
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => ({ map: summaries, ...(run && { run }) }),
      units: { lanes: "count", movements: "count", phase_groups: "count", walk_links: "count", lane_change_zones: "count" } });
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
