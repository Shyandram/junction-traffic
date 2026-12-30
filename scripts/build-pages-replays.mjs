#!/usr/bin/env node
// Generates the C++ core recordings that the static Studio on the Pages site opens (scripts/pages-replays.json lists them).
// Every scene is synthetic: a catalog demo (research/corridor-*-demo.mjs and friends), a sandbox scene exported with the Studio
// defaults, an interchange piece compiled by the builder, or a v0.7 key case (a car striking a pedestrian or a motorcycle). The core (JUNCTION_CORE_CLI) streams each one to JSONL; a file over the
// per-replay budget is streamed again with a coarser --record-stride (events are always kept). Output: <out>/<id>.jsonl and
// <out>/index.json, which the static Studio reads. The files are build products: they are not committed.
//
// Usage: node scripts/build-pages-replays.mjs --out <dir> [--only id,id] [--work <dir>]
// Heavy (it runs the core): start it under the project's thermal wrapper.
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { hostname, userInfo } from "node:os";
import { fileURLToPath } from "node:url";

import { compileScenario, writePackage } from "../studio/builder/compile.mjs";
import { STUDIO_DEFAULTS } from "../studio/builder/sandbox-open.mjs";
import { sandboxPackage } from "../studio/builder/sandbox-package.mjs";
import { buildArgs, findFiles, ROOT, withArgs } from "../studio/core-args.mjs";
import { findEntry } from "../studio/catalog.mjs";
import { cppBinary, runNode, streamReplay, waitExit } from "../studio/lab/execute.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const CONFIG_PATH = join(repo, "scripts", "pages-replays.json");
const STRIDES = [1, 2, 4, 8, 16];

// Text that must not appear in a published recording: absolute paths, user names, mail addresses, host names.
export function privacyProblems(text, extra = []) {
  const found = [];
  const patterns = [[/\/(?:home|mnt|Users|tmp|var|root)\/[^\s"']*/u, "absolute path"], [/[A-Za-z]:\\\\?(?:Users|Windows)/u, "windows path"],
    [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/u, "mail address"], [/\b[a-z0-9-]+\.(?:local|lan|internal)\b/iu, "host name"],
    ...extra.filter(Boolean).map(word => [new RegExp(word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "iu"), `private word ${word}`])];
  for (const [pattern, label] of patterns) { const match = pattern.exec(text); if (match) found.push(`${label}: ${match[0].slice(0, 80)}`); }
  return found;
}

export async function loadConfig(path = CONFIG_PATH) {
  const config = JSON.parse(await readFile(path, "utf8"));
  const ids = new Set();
  for (const item of config.replays) {
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/u.test(item.id) || ids.has(item.id)) throw new Error(`bad or duplicate replay id: ${item.id}`);
    ids.add(item.id);
    for (const key of ["title", "summary", "group"]) if (typeof item[key] !== "string" || !item[key]) throw new Error(`${item.id}: missing ${key}`);
    if (!["catalog", "sandbox", "piece", "merge", "keycase"].includes(item.source?.kind)) throw new Error(`${item.id}: unknown source kind`);
  }
  return config;
}

// Writes the package for one replay into `dir` and returns what the core needs: the manifest or package path, optional actions and sidecar.
async function exportPackage(item, dir) {
  const { source } = item;
  if (source.kind === "merge") {
    // The published merge scene uses two 90 m approaches and a 120 m outlet.
    // Keep its synthetic inputs here so rebuilding needs no field-study tools.
    const { writeCorridorPackage } = await import("../research/corridor-package.mjs");
    const seam = [0, 0, 0];
    const lane = (id, from, to, successors = ["out"]) => ({
      id, centerline_m: [from, to], successors, allowed_types: ["car"],
    });
    const approaches = ["main", "ramp"];
    const target = await writeCorridorPackage({
      manifest: { schema_version: "0.1", scenario_id: "merge-stages-rolling_with_leader", site_id: "merge-stages",
        coordinate_frame: { axes: "ENU" }, step_ns: 100000000, duration_ticks: 1200,
        closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", leader_headway_s: 1 } },
      map: { topology_version: "connected-3d-v1", lanes: [
        lane("main", [-90, 0, 0], seam), lane("ramp", [-90 * Math.cos(Math.PI / 6), -45, 0], seam),
        lane("out", seam, [120, 0, 0], []),
      ], movements: [], stop_lines: [], signal_groups: [], merge_zones: [{
        target_lane_id: "out", approach_lane_ids: approaches, hold_distance_m: 4, outlet_clearance_m: 3,
        mode: "predictive_zipper", zipper_turn_policy: "prefer_ready_rival",
        zipper_approach_policy: "receiving_space", zipper_pacing: "steady_approach",
      }] },
      arrivals: Array.from({ length: 210 }, (_, i) => ({
        id: "v" + i, type: "car", tick: 1 + 5 * i, start_lane_id: approaches[i % 2],
        end_lane_id: "out", entry_speed_mps: 0, desired_mps: 12,
      })),
    }, dir);
    return { target, actions: null, sidecar: null };
  }
  if (source.kind === "catalog") {
    const entry = findEntry(source.entry);
    if (!entry || entry.kind !== "package") throw new Error(`${item.id}: ${source.entry} is not a package entry`);
    const args = await buildArgs(entry, source.options ?? {});
    const exportArgs = [entry.script, ...withArgs(args, [entry.exportFlag ?? "--export", dir])];
    let stderr = "";
    const child = runNode(exportArgs, { onStderr: chunk => { stderr += chunk; } });
    const { code } = await waitExit(child);
    if (code !== 0) throw new Error(`${item.id}: export failed (${code}): ${stderr.split(/\r?\n/).filter(Boolean).at(-1) ?? ""}`);
    const manifests = (await findFiles(name => name === "manifest.json", dir)).map(path => resolve(ROOT, path)).sort();
    if (!manifests.length) throw new Error(`${item.id}: the export has no manifest.json`);
    const labelOf = path => relative(dir, path).split(sep).slice(0, -1).join("-") || entry.id;
    const manifest = source.part ? manifests.find(path => labelOf(path) === source.part) : manifests[0];
    if (!manifest) throw new Error(`${item.id}: no part ${source.part}; parts are ${manifests.map(labelOf).join(", ")}`);
    const folder = dirname(manifest);
    const has = name => stat(join(folder, name)).then(info => info.isFile(), () => false);
    return { target: manifest, actions: (await has("actions.jsonl")) ? join(folder, "actions.jsonl") : null,
      sidecar: (await has("physics-sidecar.jsonl")) ? join(folder, "physics-sidecar.jsonl") : null, parts: manifests.length };
  }
  if (source.kind === "sandbox") {
    const built = sandboxPackage({ scenarioId: source.scenario, settings: source.settings ?? {}, durationS: source.durationS, ...STUDIO_DEFAULTS });
    if (built.scripts?.length) throw new Error(`${item.id}: the scene has a script that only a live session can send`);
    return { target: writePackage(dir, built.files), actions: null, sidecar: null };
  }
  if (source.kind === "keycase") {
    // The v0.7 key cases (research/v07): a world-v1 package with the crash-physics block and a scripted action stream.
    const { crashPhysicsBlock } = await import("../research/crash-physics-specs.mjs");
    const { writeCorridorPackage } = await import("../research/corridor-package.mjs");
    let scene, block;
    if (source.case === "pedestrian") {
      const keyCase = await import("../research/v07/key-case-pedestrian.mjs");
      scene = keyCase.pedestrianThrowScene(source.kmh);
      block = keyCase.throwBlock(source.front);
    } else if (source.case === "motorcycle") {
      const keyCase = await import("../research/v07/key-case-motorcycle.mjs");
      const config = keyCase.ISO_CONFIGS.find(row => row.id === source.config);
      if (!config) throw new Error(`${item.id}: no ISO configuration ${source.config}`);
      scene = keyCase.motorcycleScene(config);
      block = crashPhysicsBlock();
    } else throw new Error(`${item.id}: unknown key case ${source.case}`);
    await mkdir(dirname(dir), { recursive: true });
    const manifestPath = await writeCorridorPackage(scene, dir);
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.closed_loop.crash_physics = block;
    await writeFile(manifestPath, JSON.stringify(manifest));
    return { target: dir, actions: join(dir, "actions.jsonl"), sidecar: null };
  }
  const built = compileScenario({ format: "junction-user-scenario-v1", id: `pages-${item.id}`, name: item.title, nodes: [], roads: [], junctions: [],
    demand: { seed: source.seed ?? 3, arrival: "poisson", entries: [] }, events: [], run: { duration_s: source.durationS, engine: "cpp" },
    pieces: [{ id: "p1", template: source.template, params: source.params ?? {}, anchor: { x: 0, y: 0 }, ...(source.demandScale && { demand_scale: source.demandScale }) }] });
  if (!built.ok) throw new Error(`${item.id}: the piece does not compile: ${built.report.issues.filter(row => row.level === "block").map(row => row.message).join("; ")}`);
  return { target: writePackage(dir, built.files), actions: null, sidecar: null };
}

// What Studio needs to list a recording and what the page says about it: frame count, length and whether the core wrote a contact event.
// A frame row is { type: "frame", observation: { time_ns, ... }, events: [...] }.
export async function describeReplay(path) {
  const text = await readFile(path, "utf8");
  let frames = 0, durationS = 0, contacts = 0;
  for (const line of text.split("\n")) {
    if (!line) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row.type !== "frame") continue;
    frames += 1;
    if (Number.isFinite(row.observation?.time_ns)) durationS = Math.max(durationS, row.observation.time_ns / 1e9);
    for (const event of row.events ?? []) if (event?.type === "contact") contacts += 1;
  }
  return { frames, durationS, contacts, bytes: Buffer.byteLength(text), text };
}

export async function buildReplays({ out, work, only = null, config = null, log = console.log }) {
  const cli = cppBinary("cpp");
  if (!cli) throw new Error("JUNCTION_CORE_CLI is not set: the recordings come from the C++ core only");
  config ??= await loadConfig();
  const budget = config.budget;
  await mkdir(out, { recursive: true });
  await mkdir(work, { recursive: true });
  const list = [];
  let total = 0;
  for (const item of config.replays) {
    if (only && !only.includes(item.id)) continue;
    const packageDir = join(work, item.id);
    await rm(packageDir, { recursive: true, force: true });
    const started = Date.now();
    const exported = await exportPackage(item, packageDir);
    const file = join(out, `${item.id}.jsonl`);
    let used = null;
    // The core refuses a record stride together with an action stream (a closed-loop package), so those replays are kept whole.
    for (const stride of exported.actions ? [1] : STRIDES) {
      if (item.recordStride && stride < item.recordStride) continue;
      const extra = stride > 1 ? ["--record-stride", String(stride)] : [];
      await streamReplay([exported.target, ...(exported.actions ? ["--actions", exported.actions] : []), ...extra], file,
        { executable: cli, appendix: exported.sidecar });
      const size = (await stat(file)).size;
      if (size <= budget.perReplayBytes) { used = stride; break; }
      log(`${item.id}: ${(size / 1048576).toFixed(1)} MB at stride ${stride}, too large`);
    }
    if (used === null) throw new Error(`${item.id}: still over ${budget.perReplayBytes} bytes at stride ${STRIDES.at(-1)}`);
    const info = await describeReplay(file);
    // The words come from the config plus this machine's own account and host name, so no private name is written down anywhere.
    const problems = privacyProblems(info.text, [...(config.privateWords ?? []), userInfo().username, hostname()]);
    if (problems.length) throw new Error(`${item.id}: the recording carries private text: ${problems.join("; ")}`);
    total += info.bytes;
    if (total > budget.totalBytes) throw new Error(`recordings pass the total budget (${budget.totalBytes} bytes) at ${item.id}`);
    list.push({ id: item.id, title: item.title, summary: item.summary, group: item.group, glyph: item.glyph ?? null, file: `${item.id}.jsonl`, bytes: info.bytes, frames: info.frames,
      duration_s: Math.round(info.durationS * 10) / 10, record_stride: used, collision: info.contacts > 0, engine: "cpp",
      source: item.source.kind === "merge" ? "synthetic:merge" : item.source.kind === "catalog" ? item.source.entry : item.source.kind === "sandbox" ? `sandbox:${item.source.scenario}` : item.source.kind === "keycase" ? `keycase:${item.source.case}` : `piece:${item.source.template}` });
    log(`${item.id}: ${(info.bytes / 1048576).toFixed(2)} MB, ${info.frames} frames, ${info.contacts} contacts, stride ${used}, ${((Date.now() - started) / 1000).toFixed(0)} s`);
  }
  if (!only) await writeFile(join(out, "index.json"), `${JSON.stringify({ schema: "junction-pages-replays-v1", engine: "cpp", release: "v0.12", replays: list }, null, 2)}\n`);
  else await writeFile(join(out, "index.partial.json"), `${JSON.stringify({ replays: list }, null, 2)}\n`);
  return list;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const get = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const out = get("--out");
  if (!out) { console.error("usage: node scripts/build-pages-replays.mjs --out <dir> [--only id,id] [--work <dir>]"); process.exit(2); }
  const work = resolve(get("--work") ?? join(repo, ".verification", "pages", "replay-work"));
  const list = await buildReplays({ out: resolve(out), work, only: get("--only")?.split(",") ?? null });
  const names = await readdir(resolve(out));
  console.log(`${list.length} recordings, ${names.length} files in ${basename(resolve(out))}`);
}
