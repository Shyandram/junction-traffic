import { createMarkingComplianceScenario } from "../../../../research/corridor-marking-compliance-demo.mjs";
import { writeCorridorPackage } from "../../../../research/corridor-package.mjs";

const outputDir = process.argv[2];
if (!outputDir) {
  console.error("Usage: node native/core/world/smoke/export-lanechange-scene.mjs <output-dir>");
  process.exit(1);
}

const manifestPath = await writeCorridorPackage(createMarkingComplianceScenario("mixed"), outputDir);
console.log(manifestPath);
