// G32 v0.3 neutrality gate: the seven "1b-OFF" smoke streams (pkg, pkg2, pkg3, pkg5, pkg6, pkg7, pkg8; smoke doc
// docs/superpowers/research/2026-12-06-traffic-cpp-slice1-smoke.md) pinned by hash. The packages are copied under
// research/g32/v1-neutrality/. Each is run with closed_loop.behaviour_legacy = "pre-g27" (the setting that reproduces the saved
// streams, allowing only that switch in the scene header), and the stream hash is compared with the pin. Later tasks re-run
// `--check` after every C++ change that is supposed to be neutral with the new interaction switch absent.
// Hash: sha256 over the canonical JSON of line 0 (scene record, behaviour_legacy removed) then the remaining bytes as written.
// CLI: node research/g32/v1-neutrality-pin.mjs --pin <saved-baseline-dir> | --check     (JUNCTION_CORE_CLI must be set)
import { createHash } from "node:crypto";
import { createReadStream, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { canonicalJson } from "../../studio/lab/provenance.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const PACKAGES = ["pkg", "pkg2", "pkg3", "pkg5", "pkg6", "pkg7", "pkg8"];
// Candidate saved baseline files per package (names in the saved directory); the pin records which one matches.
const CANDIDATES = { pkg: ["re.jsonl", "cpp.jsonl"], pkg2: ["re2.jsonl", "r2.jsonl", "w2.jsonl", "cpp2.jsonl"], pkg3: ["re3.jsonl", "cpp3.jsonl"],
  pkg5: ["re5.jsonl", "r5.jsonl", "w5.jsonl", "cpp5.jsonl"], pkg6: ["cpp6b.jsonl", "cpp6.jsonl"], pkg7: ["v7.jsonl", "cpp7.jsonl"], pkg8: ["v8.jsonl"] };

function streamHasher() {
  const hash = createHash("sha256");
  let head = "", seenFirst = false, bytes = 0;
  return {
    push(chunk) {
      bytes += chunk.length;
      if (seenFirst) { hash.update(chunk); return; }
      head += chunk.toString("utf8");
      const i = head.indexOf("\n");
      if (i < 0) return;
      const row = JSON.parse(head.slice(0, i));
      if (row?.manifest?.closed_loop) { delete row.manifest.closed_loop.behaviour_legacy; delete row.manifest.closed_loop.motorcycle_lateral; } // v10: both are switches, not behaviours
      hash.update(canonicalJson(row)); hash.update("\n");
      hash.update(head.slice(i + 1)); // later chunks are ASCII-safe JSON lines; re-encoding the tail of the first chunk is lossless for UTF-8
      seenFirst = true;
    },
    done() { return { sha256: hash.digest("hex"), bytes }; },
  };
}

async function hashFile(path) {
  const h = streamHasher();
  for await (const chunk of createReadStream(path)) h.push(chunk);
  return h.done();
}

async function runPackage(name, cli) {
  const dir = mkdtempSync(join(tmpdir(), "g32-neutral-"));
  try {
    const target = join(dir, name);
    cpSync(join(HERE, "v1-neutrality", name), target, { recursive: true });
    const manifestPath = join(target, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.closed_loop.behaviour_legacy = "pre-g27";
    manifest.closed_loop.motorcycle_lateral = "off"; // v10: the pin is the pre-v10 behaviour; the lateral default would change the packages with motorcycles (pkg2)
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const args = [target, ...(existsSync(join(target, "actions.jsonl")) ? ["--actions", join(target, "actions.jsonl")] : [])];
    const child = spawn(cli, args, { stdio: ["ignore", "pipe", "pipe"] });
    const h = streamHasher();
    child.stdout.on("data", chunk => h.push(chunk));
    let stderr = "";
    child.stderr.on("data", chunk => { stderr += chunk; });
    const code = await new Promise(resolveExit => child.on("close", resolveExit));
    if (code !== 0) throw new Error(`${name}: CLI exit ${code}: ${stderr.slice(0, 200)}`);
    return h.done();
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const sha256File = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const packageHash = name => {
  const files = ["manifest.json", "map.json", "arrivals.json", "signals.json", "range_sensors.json", "actions.jsonl"].filter(f => existsSync(join(HERE, "v1-neutrality", name, f)));
  return Object.fromEntries(files.map(f => [f, sha256File(join(HERE, "v1-neutrality", name, f))]));
};

export async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({ args: argv, options: { pin: { type: "string" }, check: { type: "boolean" } } });
  const cli = process.env.JUNCTION_CORE_CLI;
  if (!cli) throw new Error("JUNCTION_CORE_CLI is not set");
  const pinPath = join(HERE, "v1-neutrality.json");
  if (values.pin) {
    const saved = resolve(values.pin);
    const rows = {};
    for (const name of PACKAGES) {
      const current = await runPackage(name, cli);
      const baselines = [];
      for (const file of CANDIDATES[name]) {
        const path = join(saved, file);
        if (!existsSync(path)) continue;
        const h = await hashFile(path);
        baselines.push({ file, sha256: h.sha256, bytes: h.bytes, matches_current: h.sha256 === current.sha256 });
      }
      rows[name] = { package_files_sha256: packageHash(name), stream_sha256: current.sha256, stream_bytes: current.bytes, saved_baselines: baselines };
      console.error(`${name}: ${current.sha256.slice(0, 12)} ${current.bytes} B; saved ${baselines.map(b => `${b.file}:${b.matches_current ? "MATCH" : "differs"}`).join(" ")}`);
    }
    writeFileSync(pinPath, `${JSON.stringify({ schema: "g32-v1-neutrality-0.1", behaviour_legacy_for_run: "pre-g27",
      hash: "sha256 of canonical JSON of line 0 without closed_loop.behaviour_legacy, then the remaining stream bytes", saved_baseline_dir_note: "local, not in the repo", packages: rows }, null, 2)}\n`);
    return;
  }
  const pin = JSON.parse(readFileSync(pinPath, "utf8"));
  let bad = 0;
  for (const name of PACKAGES) {
    const current = await runPackage(name, cli);
    const ok = current.sha256 === pin.packages[name].stream_sha256;
    if (!ok) bad++;
    console.log(`${name}: ${ok ? "identical" : "CHANGED"}`);
  }
  if (bad) process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
