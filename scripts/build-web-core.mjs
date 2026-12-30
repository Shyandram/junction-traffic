// node scripts/build-web-core.mjs <emscripten build folder> <web asset destination>
// Compile junction_core_cli using the documented Emscripten options first.
import { readFile, mkdir, writeFile, copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { sandboxPackage } from "../studio/builder/sandbox-package.mjs";
import { summarise } from "../docs/open-source/site/frames.mjs";

const [build, dest] = process.argv.slice(2);
const cli = process.env.JUNCTION_CORE_CLI;
if (!cli || !dest) throw Error("Provide JUNCTION_CORE_CLI, build folder and destination");
const bundle = { files: [], cases: {} };
const unique = new Map();
const work = await mkdtemp(join(tmpdir(), "junction-reference-"));
try {
  await mkdir(dest, { recursive: true });
  const sdk = process.env.EMSCRIPTEN_ROOT;
  if (!sdk) throw Error("Set EMSCRIPTEN_ROOT to the Emscripten installation directory");
  const notices = ["Junction v0.12", await readFile("LICENSE","utf8"), await readFile("NOTICE","utf8"),
    "yyjson", await readFile("native/core/third_party/yyjson/LICENSE","utf8")];
  for (const name of ["LICENSE","system/lib/libc/musl/COPYRIGHT","system/lib/libcxx/LICENSE.TXT",
    "system/lib/libcxxabi/LICENSE.TXT","system/lib/compiler-rt/LICENSE.TXT"]) {
    notices.push("Emscripten / " + name, await readFile(join(sdk,name),"utf8"));
  }
  await writeFile(join(dest,"notices.txt"), notices.join("\n\n").replace(/[ \t]+$/gm,"").trimEnd()+"\n");
  // Deduplicate input files only. The worker calculates a new trajectory for every click.
  for (const greenNS of [14, 18, 22, 26]) for (const demand of [70, 100, 140]) for (const bikes of [10, 35, 60]) {
    const key = [greenNS, demand, bikes].join("-");
    const { files, scripts } = sandboxPackage({scenarioId: "junction", durationS: 90,
      crashPhysics: true, liveControls: true,
      settings: {seed: 7, greenNS, greenEW: 40 - greenNS, demandScale: demand / 100, motorcycleShare: bikes / 100}});
    if (scripts.length) throw Error("Scripted sessions are unsupported");
    const entries = bundle.cases[key] = {};
    for (const [name, body] of Object.entries(files)) {
      if (!unique.has(body)) unique.set(body, bundle.files.push(body) - 1);
      entries[name] = unique.get(body);
    }
    if (key === "22-100-35" || process.env.VERIFY_ALL === "1") {
      for (const [name, body] of Object.entries(files)) await writeFile(join(work, name), body);
      const lines = execFileSync(resolve(cli), [work, "--record-stride", "4"], {encoding:"utf8", maxBuffer: 32 * 1024**2}).split("\n");
      const run = summarise(lines);
      if (key === "22-100-35") await writeFile(join(dest,"baseline.json"), JSON.stringify(run));
      console.log(key, run.frames.length, run.peak, run.through);
    }
  }
  await writeFile(join(dest,"inputs.json"), JSON.stringify(bundle));
  await copyFile(join(build, "junction_core_cli.js"), join(dest, "engine.mjs"));
  await copyFile(join(build, "junction_core_cli.wasm"), join(dest, "junction_core_cli.wasm"));
} finally {
  await rm(work, {recursive:true, force:true});
}
