// v0.4 neutrality gate (plan 2026-12-08-v04-freeway-cpp.md, Task 0). Every C++ task must leave the byte stream of every package
// that does not set closed_loop.freeway unchanged. The pin holds, per package, the sha256 of each package file and the sha256 of
// the complete JSONL stream that junction_core_cli writes to stdout (raw bytes, no normalisation).
//   - the seven g32 packages (research/g32/v1-neutrality/<name>, names read from research/g32/v1-neutrality.json), run exactly as
//     stored, i.e. with the current default behaviour; research/g32/v1-neutrality-pin.mjs covers the same seven with
//     behaviour_legacy = "pre-g27", so the two gates test different code paths;
//   - packages written on the fly by writeCorridorPackage: the marking-compliance "mixed", the mixed-junction "queued-centered"
//     and the moving-crash replay scenes (the smoke exporters under native/core/world/smoke), and four F0 freeway templates
//     (one entrance alone, and one entrance with one exit, each under both acceleration-lane switch values).
// CLI: node research/v04/neutrality-pin.mjs --pin | --check [--source-dir DIR --pin-file FILE]     (JUNCTION_CORE_CLI must be set)
//   --source-dir DIR: fixture mode, every sub-directory of DIR is a package (used by the test with a fake CLI).
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const G32_DIR = join(HERE, "..", "g32", "v1-neutrality");
const DEFAULT_PIN = join(HERE, "neutrality-pin.json");
export const G32_NAMES = Object.keys(JSON.parse(readFileSync(join(HERE, "..", "g32", "v1-neutrality.json"), "utf8")).packages);

// F0 template parameters are test-fixture values copied from research/freeway-template.test.mjs (Vd 100 rural, ramp 60 km/h,
// 150 m ramp). They are not model values and are not tuned.
const MAIN = { design_speed_kph: 100, lanes: 2, length_m: 2000, road_kind: "freeway", setting: "rural", speed_limit_mps: 100 / 3.6 };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const ENTRANCE = { kind: "entrance_parallel", id: "e1", side: "right", at_m: 300, ramp_lanes: 1, ...RAMP };
const EXIT = { kind: "exit_parallel", id: "x1", side: "right", at_m: 1500, ...RAMP };
const car = (id, start, end, tick) => ({ id, tick, type: "car", start_lane_id: start, end_lane_id: end, desired_mps: 25, entry_speed_mps: 15 });
// Lane 0 ends in "through-0.1" under end-merge (one lane id per piece), so the lane-0 and ramp arrivals end there.
const f0Arrivals = (kind, lane0End) => kind === "entrance"
  ? [car("m1", "through-1", "through-1", 1), car("m2", "through-0", lane0End, 20), car("r1", "ramp-e1", lane0End, 40), car("r2", "ramp-e1", lane0End, 140)]
  : [car("m1", "through-1", "through-1", 1), car("m2", "through-0", lane0End, 20), car("r1", "ramp-e1", lane0End, 40), car("m3", "through-1", "ramp-x1", 60), car("r2", "ramp-e1", lane0End, 140)];

async function f0Scenario(kind, acceleration_lane) {
  const { buildFreewayTemplate, freewayScenario } = await import("../freeway-template.mjs");
  const elements = kind === "entrance" ? [ENTRANCE] : [ENTRANCE, EXIT];
  const template = buildFreewayTemplate({ mainline: MAIN, elements, vehicle_types: ["car"] }, { acceleration_lane });
  const lane0End = acceleration_lane === "end-merge" ? "through-0.1" : "through-0";
  return freewayScenario(template, { arrivals: f0Arrivals(kind, lane0End), duration_ticks: 1500, seed: 1, closed_loop: { following: "leader-braking-v1" } });
}

// name -> async () => scenario (passed to writeCorridorPackage)
const BUILDERS = {
  "marking-compliance-mixed": async () => (await import("../corridor-marking-compliance-demo.mjs")).createMarkingComplianceScenario("mixed"),
  "mixed-junction-queued-centered": async () => (await import("../corridor-mixed-junction.mjs")).createMixedJunctionScenario("queued-centered"),
  "moving-crash-replay": async () => {
    const { scenario, actions } = (await import("../corridor-moving-crash-demo.mjs")).createMovingCrashReplay();
    return { ...scenario, actions };
  },
  "f0-entrance-dead-end": () => f0Scenario("entrance", "dead-end"),
  "f0-entrance-end-merge": () => f0Scenario("entrance", "end-merge"),
  "f0-entrance-exit-dead-end": () => f0Scenario("entrance-exit", "dead-end"),
  "f0-entrance-exit-end-merge": () => f0Scenario("entrance-exit", "end-merge")
};
export const BUILT_NAMES = Object.keys(BUILDERS);
// The scenario a built package name is written from (used by research/freeway-package.test.mjs to compare two writers).
export const buildScenario = name => BUILDERS[name]();
export const PACKAGE_NAMES = [...G32_NAMES, ...BUILT_NAMES];

const sha256 = data => createHash("sha256").update(data).digest("hex");

export function packageFilesHash(dir) {
  const files = readdirSync(dir).filter(f => statSync(join(dir, f)).isFile()).sort();
  return Object.fromEntries(files.map(f => [f, sha256(readFileSync(join(dir, f)))]));
}

// Writes each generated package under `root`; returns Map(name -> directory).
export async function buildPackageDirs(root) {
  const { writeCorridorPackage } = await import("../corridor-package.mjs");
  const dirs = new Map();
  for (const name of BUILT_NAMES) {
    const dir = join(root, name);
    await writeCorridorPackage(await BUILDERS[name](), dir);
    dirs.set(name, dir);
  }
  return dirs;
}

// v10: the pins are the pre-v10 behaviour. A package with closed_loop is run from a copy whose manifest has motorcycle_lateral "off" (the lateral default would change
// the packages with motorcycles), and the key is cut out of the echoed first line before hashing, so the hash is over the bytes the pre-v10 core wrote.
const MOTO_OFF_ECHO = /,"motorcycle_lateral":"off"|"motorcycle_lateral":"off",/u;
function withMotoOffCopy(dir, tmp) {
  const manifestPath = join(dir, "manifest.json");
  const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : null;
  if (!manifest?.closed_loop || typeof manifest.closed_loop !== "object") return dir;
  const target = join(tmp, basename(dir));
  cpSync(dir, target, { recursive: true });
  manifest.closed_loop = { ...manifest.closed_loop, motorcycle_lateral: "off" };
  writeFileSync(join(target, "manifest.json"), `${JSON.stringify(manifest)}\n`);
  return target;
}

export async function runStream(dir, cli) {
  const copy = mkdtempSync(join(tmpdir(), "v04-neutral-run-"));
  try {
    const target = withMotoOffCopy(dir, copy);
    const args = [target, ...(existsSync(join(target, "actions.jsonl")) ? ["--actions", join(target, "actions.jsonl")] : [])];
    const child = spawn(cli, args, { stdio: ["ignore", "pipe", "pipe"] });
    const hash = createHash("sha256");
    let bytes = 0, stderr = "", pending = Buffer.alloc(0), seenFirst = false;
    const feed = chunk => { hash.update(chunk); bytes += chunk.length; };
    child.stdout.on("data", chunk => {
      if (seenFirst) { feed(chunk); return; }
      pending = Buffer.concat([pending, chunk]);
      const end = pending.indexOf(10);
      if (end < 0) return;
      feed(Buffer.from(pending.subarray(0, end).toString("latin1").replace(MOTO_OFF_ECHO, ""), "latin1")); // latin1 keeps every byte of the line
      feed(pending.subarray(end));
      seenFirst = true;
    });
    child.stderr.on("data", chunk => { if (stderr.length < 400) stderr += chunk; });
    const code = await new Promise(done => child.on("close", done));
    if (code !== 0) throw new Error(`CLI exit ${code}: ${stderr.slice(0, 200)}`);
    if (!seenFirst) feed(pending); // a stream without a newline: hash it as it is
    return { sha256: hash.digest("hex"), bytes };
  } finally { rmSync(copy, { recursive: true, force: true }); }
}

function fixtureSources(sourceDir) {
  const dirs = new Map();
  for (const name of readdirSync(sourceDir).sort()) if (statSync(join(sourceDir, name)).isDirectory()) dirs.set(name, join(sourceDir, name));
  return dirs;
}

export async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({ args: argv, options: { pin: { type: "boolean" }, check: { type: "boolean" }, "source-dir": { type: "string" }, "pin-file": { type: "string" } } });
  if (values.pin === values.check) throw new Error("give exactly one of --pin and --check");
  const cli = process.env.JUNCTION_CORE_CLI;
  if (!cli) throw new Error("JUNCTION_CORE_CLI is not set");
  const pinPath = values["pin-file"] ? resolve(values["pin-file"]) : DEFAULT_PIN;
  const tmp = mkdtempSync(join(tmpdir(), "v04-neutral-"));
  try {
    let dirs;
    if (values["source-dir"]) dirs = fixtureSources(resolve(values["source-dir"]));
    else {
      dirs = new Map(G32_NAMES.map(name => [name, join(G32_DIR, name)]));
      for (const [name, dir] of await buildPackageDirs(tmp)) dirs.set(name, dir);
    }
    if (values.pin) {
      const packages = {};
      for (const [name, dir] of dirs) {
        const s = await runStream(dir, cli);
        packages[name] = { package_files_sha256: packageFilesHash(dir), stream_sha256: s.sha256, stream_bytes: s.bytes };
        console.error(`${name}: ${s.sha256.slice(0, 12)} ${s.bytes} B`);
      }
      writeFileSync(pinPath, `${JSON.stringify({ schema: "v04-neutrality-0.1",
        hash: "sha256 of package files, and of the complete junction_core_cli stdout JSONL (raw bytes), each package run as stored, no behaviour switch added",
        packages }, null, 2)}\n`);
      return;
    }
    const pin = JSON.parse(readFileSync(pinPath, "utf8"));
    let bad = 0;
    for (const [name, dir] of dirs) {
      const row = pin.packages[name];
      if (!row) { console.log(`${name}: NOT PINNED`); bad++; continue; }
      const files = packageFilesHash(dir);
      if (JSON.stringify(files) !== JSON.stringify(row.package_files_sha256)) { console.log(`${name}: PACKAGE CHANGED`); bad++; continue; }
      let s;
      try { s = await runStream(dir, cli); } catch (error) { console.log(`${name}: RUN FAILED ${error.message}`); bad++; continue; }
      const ok = s.sha256 === row.stream_sha256;
      if (!ok) bad++;
      console.log(`${name}: ${ok ? "identical" : "STREAM CHANGED"}`);
    }
    for (const name of Object.keys(pin.packages)) if (!dirs.has(name)) { console.log(`${name}: MISSING`); bad++; }
    if (bad) process.exitCode = 1;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
