import { createMixedJunctionScenario } from "../../../../research/corridor-mixed-junction.mjs";
import { writeCorridorPackage } from "../../../../research/corridor-package.mjs";

const outputDir = process.argv[2];
if (!outputDir) {
  console.error("Usage: node native/core/world/smoke/export-signal-scene.mjs <output-dir>");
  process.exit(1);
}

const manifestPath = await writeCorridorPackage(createMixedJunctionScenario("queued-centered"), outputDir);
console.log(manifestPath);
