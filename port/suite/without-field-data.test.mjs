// The public copy has no research/fixtures/ankeng-vd. The port must still load there: the Studio's drive and the protocol server
// import the suite. The hook below makes that directory absent for a child process.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

const hide = `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
const gone = path => String(path).includes("ankeng-vd");
const { existsSync, readdirSync, readFileSync } = fs;
const refuse = real => (path, ...rest) => { if (gone(path)) throw Object.assign(new Error("ENOENT " + path), { code: "ENOENT" }); return real(path, ...rest); };
fs.existsSync = path => !gone(path) && existsSync(path);
fs.readdirSync = refuse(readdirSync);
fs.readFileSync = refuse(readFileSync);
syncBuiltinESMExports();`;

test("without the field data the suite loads and leaves out the one scenario that needs it", () => {
  const script = `const { TEMPLATES, buildScenario } = await import(${JSON.stringify(new URL("./index.mjs", import.meta.url).href)});
console.log(JSON.stringify([...TEMPLATES.keys()]));
try { buildScenario("freeway/exit-queued", 1); } catch (error) { console.log(error.message); }
await import(${JSON.stringify(new URL("../protocol.mjs", import.meta.url).href)});`;
  const out = execFileSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(hide)}`, "--input-type=module", "-e", script],
    { encoding: "utf8" }).trim().split("\n");
  const ids = JSON.parse(out[0]);
  assert.equal(ids.length, 9);
  assert.ok(!ids.includes("freeway/exit-queued"));
  assert.match(out[1], /research\/fixtures\/ankeng-vd/);
});
