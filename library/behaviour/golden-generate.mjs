// Writes golden-vectors.json. Run as a script only: `node library/behaviour/golden-generate.mjs`.
// Not shipped (not a .js file) and never imported by a test. The vectors are pinned under Node 24.
import { writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fromLink, toLink, truncatedStandardNormal } from "./families.js";
import { TRUNC_INTERVALS, U, X, hexOfDouble } from "./golden-grid.mjs";
import { normalCdf, ppnd16 } from "./normal.js";

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortKeys(value[key])]));
  }
  return value;
}

function buildGolden() {
  return {
    node: process.version,
    generator: "library/behaviour/golden-generate.mjs",
    u: U.map(hexOfDouble),
    x: X.map(hexOfDouble),
    ppnd16: U.map(u => hexOfDouble(ppnd16(u))),
    normalCdf: X.map(x => hexOfDouble(normalCdf(x))),
    probit: U.map(u => hexOfDouble(2.0 + 0.5 * ppnd16(u))), // test fixture, not a model value
    lognormal: U.map(u => hexOfDouble(fromLink("lognormal", Math.log(1.7) + 0.3 * ppnd16(u)))), // test fixture, not a model value
    logitnormal: U.map(u => hexOfDouble(fromLink("logitnormal", toLink("logitnormal", 0.4) + 1.1 * ppnd16(u)))), // test fixture, not a model value
    truncnormal: Object.fromEntries(Object.entries(TRUNC_INTERVALS).map(([name, [alpha, beta]]) => [name, {
      alpha: hexOfDouble(alpha), beta: hexOfDouble(beta), values: U.map(u => hexOfDouble(truncatedStandardNormal(alpha, beta, u))),
    }])),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = fileURLToPath(new URL("./golden-vectors.json", import.meta.url));
  writeFileSync(path, `${JSON.stringify(sortKeys(buildGolden()), null, 2)}\n`);
}
