// Interface layer for the C++ meso CLI (plan v0.8 T2): runs junction_meso_cli as a subprocess and gives back the shape
// of runMesoCase. A JS reference driver (the loop of research/meso-case-run.mjs, kept here only to read the JS network's
// checkpoint and to add closures) lets the tests compare the two engines on the same inputs. No model logic lives here.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { heldExits, validateMesoCase } from "../meso-case.mjs";
import { ltmDescriptors } from "../meso-case-run.mjs";
import { MesoLtmNetwork } from "../meso-ltm-network.mjs";

export const mesoCli = () => process.env.JUNCTION_MESO_CLI;

// Runs the CLI on `meso`. Options: holesOff, trace (returns the parsed occupancy trace), checkpointAt (returns the
// checkpoint text), roundtripAt, close: [{ section, from, to }]. Returns { status, stderr, run, text, trace, checkpoint }.
export function runCpp(meso, { holesOff = false, trace = false, checkpointAt, roundtripAt, close = [], cli = mesoCli() } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "v08-meso-"));
  try {
    const casePath = join(dir, "case.json");
    writeFileSync(casePath, JSON.stringify(meso));
    const args = ["case", casePath, "--out", join(dir, "out.json")];
    if (holesOff) args.push("--holes", "off");
    if (trace) args.push("--occupancy-trace", join(dir, "trace.json"));
    if (checkpointAt !== undefined) args.push("--checkpoint-at", String(checkpointAt), "--checkpoint-out", join(dir, "checkpoint.json"));
    if (roundtripAt !== undefined) args.push("--roundtrip-at", String(roundtripAt));
    for (const { section, from, to } of close) args.push("--close", `${section}@${from}-${to}`);
    const done = spawnSync(cli, args, { encoding: "utf8", maxBuffer: 1 << 28 });
    if (done.status !== 0) return { status: done.status, stderr: done.stderr };
    const text = readFileSync(join(dir, "out.json"), "utf8");
    const run = JSON.parse(text);
    return {
      status: 0, stderr: done.stderr, text, run,
      result: { expressible: true, series: run.series, trips: run.trips, ticks: run.ticks },
      ...(trace ? { trace: JSON.parse(readFileSync(join(dir, "trace.json"), "utf8")) } : {}),
      ...(checkpointAt !== undefined ? { checkpoint: readFileSync(join(dir, "checkpoint.json"), "utf8").trimEnd() } : {}),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The JS reference: the ltm loop of runMesoCase, with optional closures and a stop tick for the checkpoint. Returns
// { trips: [{ id, exit_s }], checkpoint } where checkpoint is the network's checkpoint() after `stopAt` (or the last) tick.
export function driveJs(input, { stopAt, close = [] } = {}) {
  const meso = validateMesoCase(input);
  const dt = meso.dt_s;
  const ticks = Math.round(meso.duration_s / dt);
  const network = new MesoLtmNetwork(ltmDescriptors(meso));
  const routes = new Map(meso.routes.map((route) => [route.id, route.sections]));
  const records = meso.demand.trips.map((trip) => ({ id: trip.id, route_id: trip.route_id, tick: Math.max(1, Math.round(trip.request_s / dt)), exit_s: null }));
  const byId = new Map(records.map((r) => [r.id, r]));
  const arrivals = new Map();
  for (const r of [...records].sort((a, b) => a.tick - b.tick || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (!arrivals.has(r.tick)) arrivals.set(r.tick, []);
    arrivals.get(r.tick).push({ id: r.id, type: "car", request_tick: r.tick, entry_section_id: routes.get(r.route_id)[0], route: routes.get(r.route_id) });
  }
  let checkpoint = null;
  const last = stopAt ?? ticks;
  for (let tick = 1; tick <= Math.min(ticks, last); tick++) {
    const closed_sections = close.filter(({ from, to }) => tick >= from && tick <= to).map(({ section }) => section);
    const frame = network.step({ arrivals: arrivals.get(tick) ?? [], outlet_capacity: Number.MAX_SAFE_INTEGER, held_exits: heldExits(meso, tick), closed_sections });
    for (const trip of frame.departures) byId.get(trip.id).exit_s = Number((tick * dt).toFixed(6));
  }
  checkpoint = network.checkpoint();
  return { trips: records.map(({ id, exit_s }) => ({ id, exit_s })), checkpoint };
}
