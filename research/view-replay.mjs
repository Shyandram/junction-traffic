import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

import { stripBom } from "./scene-input.mjs";
import { replaySignals } from "../studio/js/sources/replay-signals.js";

const columns = 67;
const rows = 25;
const symbols = { car: "C", motorcycle: "M", pedestrian: "P", heavy_vehicle: "L", articulated_vehicle: "T" };

function render(map, observation) {
  const lanes = map.lanes.flatMap(lane => Array.isArray(lane.centerline_m) ? [lane.centerline_m] : []);
  const movements = map.movements.flatMap(movement => Array.isArray(movement.path_m) ? [movement.path_m] : []);
  const stops = map.stop_lines.map(line => line.line_m);
  const exits = (map.exit_lines ?? []).map(line => line.line_m);
  const areas = [...(map.waiting_areas ?? []), ...(map.crosswalks ?? [])].flatMap(area => {
    const vertices = area.polygon_m;
    if (Array.isArray(vertices) && vertices.length > 0) return [[...vertices, vertices[0]]];
    return Array.isArray(area.path_m) ? [area.path_m] : [];
  });
  const agents = observation.agents.filter(agent => agent.valid);
  const vertices = [...lanes, ...movements, ...stops, ...exits, ...areas].flat();
  vertices.push(...agents.map(agent => agent.position_m));
  let minX = -1, maxX = 1, minY = -1, maxY = 1;
  for (const [x, y] of vertices) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const grid = Array.from({ length: rows }, () => Array(columns).fill(" "));
  const project = ([x, y]) => [
    1 + Math.round((x - minX) * (columns - 3) / (maxX - minX)),
    1 + Math.round((maxY - y) * (rows - 3) / (maxY - minY)),
  ];
  function draw(lines, symbol) {
    for (const coordinates of lines) {
      for (let index = 1; index < coordinates.length; index++) {
        const [fromX, fromY] = project(coordinates[index - 1]);
        const [toX, toY] = project(coordinates[index]);
        const count = Math.max(1, Math.abs(toX - fromX), Math.abs(toY - fromY));
        for (let step = 0; step <= count; step++) {
          const x = Math.round(fromX + (toX - fromX) * step / count);
          const y = Math.round(fromY + (toY - fromY) * step / count);
          grid[y][x] = symbol;
        }
      }
    }
  }
  draw([...lanes, ...movements, ...exits], ".");
  draw(stops, "=");
  draw(areas, ":");
  for (const agent of agents) {
    const [x, y] = project(agent.position_m);
    grid[y][x] = symbols[agent.type] ?? "?";
  }
  const signals = Object.entries(observation.signals).map(([id, signal]) => `${id}=${signal.state}`).join("  ");
  const closedLanes = observation.closed_lane_ids ?? [];
  const parking = Object.entries(observation.parking ?? {}).map(([id, state]) =>
    `Parking ${id}: ${state.free_spaces} free, ${state.parked} parked, ${state.entering} entering, ` +
    `${state.exiting} exiting, ${state.exit_waiting_for_road} waiting for road`);
  const weather = observation.weather;
  const network = observation.exploration;
  const windowIndexes = network?.window_indexes;
  const activeWindow = Array.isArray(windowIndexes) && windowIndexes.length ? (windowIndexes.length === 1
    ? `Micro window chunk ${windowIndexes[0]}` : `Micro window chunks ${windowIndexes[0]}–${windowIndexes.at(-1)}`) : "";
  const pendingWindow = Number.isSafeInteger(network?.requested_window_index)
    ? `Pending window target ${network.requested_window_index}` : "";
  const windowStatus = [activeWindow, pendingWindow].filter(Boolean).join(" | ");
  const measurements = (observation.range_measurements ?? []).map(measurement =>
    measurement.type === "lidar" ? `${measurement.sensor_id}: ${measurement.points.length} returns` :
      `${measurement.sensor_id}: ${measurement.detections.length} detections`);
  const orientation = map.coordinate_frame?.registration === "unregistered_local" ? "Local Y up" : "North up";
  return [
    `Tick ${observation.tick} | ${(observation.time_ns / 1e9).toFixed(1)} s | ${orientation}`,
    signals,
    ...(closedLanes.length ? [`Closed lanes: ${closedLanes.join(", ")}`] : []),
    ...(network ? [
      `Trips completed ${network.completed}/${network.requested} | Micro ${network.micro_active} active, ${network.micro_pending} pending | In transfer ${network.in_transfer}`,
      `Meso upstream ${network.upstream.in_sections} active, ${network.upstream.pending} pending | Downstream ${network.downstream.in_sections} active${network.downstream_closed ? " | Downstream entry closed" : ""}`,
    ] : []),
    ...(windowStatus ? [windowStatus] : []),
    ...parking,
    ...(weather ? [`Weather: ${weather.volumes.map(volume => volume.id).join(", ") || "clear"}`] : []),
    ...measurements,
    ...grid.map(line => line.join("").trimEnd()),
    "C=car M=motorcycle P=pedestrian L=heavy T=articulated ?=other  .=route/exit line  ==stop line  :=area",
    ...agents.map(agent => `  ${symbols[agent.type] ?? "?"} ${agent.id} (${agent.position_m.slice(0, 2).map(value => value.toFixed(1)).join(", ")}) m`),
  ].join("\n");
}

export async function* readReplayFrames(stream) {
  const input = createInterface({ input: stream, crlfDelay: Infinity });
  let scene;
  let sceneRevision = -1;
  let signals;
  for await (const line of input) {
    if (!line.trim()) continue;
    const message = JSON.parse(stripBom(line));
    if (!scene || message?.type === "scene") {
      if (message?.type !== "scene" || message.protocol_version !== 1 || !message.map) {
        throw new Error("Expected a Junction replay stream with protocol version 1");
      }
      const { scene_revision: revision = scene ? undefined : 0 } = message;
      if (!Number.isSafeInteger(revision) || revision < 0) {
        throw new Error("Invalid scene_revision in scene message. Expected a nonnegative safe integer.");
      }
      if (revision <= sceneRevision) {
        throw new Error(`The new scene_revision ${revision} must exceed the previous revision ${sceneRevision}`);
      }
      scene = message;
      sceneRevision = revision;
      signals = undefined;
    } else if (message?.type === "frame") {
      const { observation } = message;
      const revision = observation?.scene_revision;
      if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 0)) {
        throw new Error(`Invalid frame scene_revision at tick ${observation.tick}`);
      }
      const effectiveRevision = revision === undefined ? 0 : revision;
      if (effectiveRevision !== sceneRevision) {
        throw new Error(`Frame at tick ${observation?.tick} has scene_revision ${revision ?? "missing"}, expected ${sceneRevision}`);
      }
      signals = replaySignals(observation, signals);
      if (observation.signals_delta === true) {
        delete observation.signals_delta;
        observation.signals = signals ?? {};
      }
      yield { scene, frame: message };
    }
  }
}

async function main(args) {
  const usage = "Usage: node research/view-replay.mjs [--tick integer | --follow] < replay.jsonl";
  if (args[0] === "--help" && args.length === 1) {
    console.log(usage);
    return;
  }
  const follow = args[0] === "--follow" && args.length === 1;
  const requested = args[0] === "--tick" && args.length === 2 && /^\d+$/.test(args[1]) ? Number(args[1]) : null;
  if (args.length && !follow && (requested === null || !Number.isSafeInteger(requested))) throw new Error(usage);
  let chosen;
  let lastScene;
  let lastSecond = -1;
  for await (const { scene, frame } of readReplayFrames(process.stdin)) {
    const { observation, done } = frame;
    if (requested === null || observation.tick === requested) {
      chosen = { scene, observation };
      const second = Math.floor(observation.time_ns / 1e9);
      if (follow && (scene !== lastScene || second > lastSecond || done)) {
        if (process.stdout.isTTY) process.stdout.write("\x1b[2J\x1b[H");
        console.log(render(scene.map, observation));
        lastScene = scene;
        lastSecond = second;
      }
    }
  }
  if (!chosen) throw new Error(requested === null ? "No frames in replay stream" : `Tick ${requested} was not found`);
  if (!follow) console.log(render(chosen.scene.map, chosen.observation));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
