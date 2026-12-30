// C++ core engine switch of executeCore. Skipped unless JUNCTION_CORE_CLI names a built junction_core_cli.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { findEntry } from "../catalog.mjs";
import { buildArgs } from "../core-args.mjs";
import { cppBinary, executeCore } from "./execute.mjs";

const BINARY = process.env.JUNCTION_CORE_CLI;
const skip = BINARY ? false : "JUNCTION_CORE_CLI is not set";

async function run(dir, engine) {
  const entry = findEntry("package-boundary");
  const logs = [];
  const engines = [];
  const result = await executeCore({ entry, args: await buildArgs(entry, {}), exportDir: join(dir, "export"), engine,
    replayPath: part => join(dir, `${part}.jsonl`), onLog: text => logs.push(String(text)), onEngine: value => engines.push(value) });
  return { result, logs, engines };
}

test("cppBinary: engine js overrides the variable", { skip }, () => {
  assert.ok(cppBinary(undefined).endsWith("junction_core_cli"));
  assert.ok(cppBinary("cpp").endsWith("junction_core_cli"));
  assert.equal(cppBinary("js"), null);
});

test("package replay runs on the C++ core", { skip, timeout: 300_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "cpp-engine-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { result, engines } = await run(dir, "cpp");
  assert.ok(result.replays.length >= 1);
  assert.deepEqual(engines, result.replays.map(() => "cpp"));
  for (const replay of result.replays) {
    assert.equal(replay.engine, "cpp");
    assert.equal(replay.args[0], cppBinary("cpp"));
    const first = JSON.parse((await readFile(replay.path, "utf8")).split("\n")[0]);
    assert.equal(first.protocol_version, 1);
  }
});

test("vehicle lights: the flag adds the turn ahead to a replay and changes nothing else", { skip, timeout: 300_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "cpp-lights-")), entry = findEntry("package-boundary"), replays = [];
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const nativeFlags of [[], ["--vehicle-lights"]]) {
    const at = join(dir, String(replays.length));
    const { replays: [replay] } = await executeCore({ entry, args: await buildArgs(entry, {}), exportDir: join(at, "export"), engine: "cpp", nativeFlags,
      replayPath: part => join(at, `${part}.jsonl`) });
    assert.equal(replay.engine, "cpp");
    replays.push((await readFile(replay.path, "utf8")).trim().split("\n").map(line => JSON.parse(line)));
  }
  const agents = rows => rows.flatMap(row => row.observation?.agents ?? []);
  assert.ok(agents(replays[1]).some(row => row.route_ahead));
  assert.ok(agents(replays[0]).every(row => !("route_ahead" in row)));
  for (const row of agents(replays[1])) { delete row.route_ahead; delete row.lane_change_target; }
  assert.deepEqual(replays[1], replays[0]);
});

test("a failing binary falls back to the JS CLI and records engine js", { skip, timeout: 300_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "cpp-fallback-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const saved = process.env.JUNCTION_CORE_CLI;
  process.env.JUNCTION_CORE_CLI = "/bin/false";
  t.after(() => { process.env.JUNCTION_CORE_CLI = saved; });
  const { result, logs, engines } = await run(dir, undefined);
  assert.ok(result.replays.length >= 1);
  assert.deepEqual(engines, result.replays.flatMap(() => ["cpp", "js"]));
  for (const replay of result.replays) {
    assert.equal(replay.engine, "js");
    assert.equal(replay.args[0], "research/corridor-cli.mjs");
    assert.ok((await readFile(replay.path, "utf8")).startsWith("{"));
  }
  assert.ok(logs.some(line => line.includes("改用 JS 核心")));
});

test("native routing honors static via-way turns and vehicle exceptions", { skip }, async t => {
  const { spawnSync } = await import("node:child_process");
  const { writeCorridorPackage } = await import("../../research/corridor-package.mjs");
  const root = await mkdtemp(join(tmpdir(), "cpp-turns-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const lane = (id, from, to, successors) => ({
    id, centerline_m: [[from, 0, 0], [to, 0, 0]], successors, allowed_types: ["car", "motorcycle"],
  });
  const map = { topology_version: "connected-3d-v1", lanes: [
    lane("start", 0, 20, ["direct", "detour"]), lane("direct", 20, 60, ["via"]),
    lane("detour", 20, 40, ["detour-end"]), lane("detour-end", 40, 60, ["via"]),
    lane("via", 60, 80, ["end", "other"]), lane("end", 80, 100, []), lane("other", 80, 100, []),
  ], movements: [], stop_lines: [], signal_groups: [], route_restrictions: [
    { id: "no_left_turn", kind: "no", lane_groups: [["direct"], ["via"], ["end"]], except_types: ["motorcycle"] },
    { id: "only_straight_on", kind: "only", lane_groups: [["direct"], ["via"], ["end"]], applies_to_types: ["motorcycle"] },
  ] };
  const arrivals = [["car", "end"], ["motorcycle", "end"], ["motorcycle", "other"]].map(([type, end], index) => ({
    id: `trip-${index}`, tick: 1 + index * 150, type, start_lane_id: "start", end_lane_id: end, desired_mps: 8,
  }));
  for (const routing of ["lane-count", "distance", "free-flow-time"]) {
    const manifest = { schema_version: "0.1", scenario_id: "static-turns", site_id: "synthetic",
      coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 490,
      closed_loop: { model: "lane-following-v1", routing } };
    const dir = join(root, routing);
    await writeCorridorPackage({ manifest, map, arrivals }, dir);
    const run = spawnSync(BINARY, [dir], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    const exits = new Map();
    for (const line of run.stdout.trim().split("\n").slice(1)) {
      const row = JSON.parse(line);
      for (const event of row.events) {
        if (event.type === "lane_enter" && ["direct", "detour"].includes(event.lane_id)) exits.set(event.agent_id, event.lane_id);
      }
    }
    assert.deepEqual([...exits], [["trip-0", "detour"], ["trip-1", "direct"], ["trip-2", "detour"]], routing);
  }
});
