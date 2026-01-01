import { createMovingCrashReplay } from "../../../../research/corridor-moving-crash-demo.mjs";
import { writeCorridorPackage } from "../../../../research/corridor-package.mjs";

const outputDir = process.argv[2];
if (!outputDir) {
  console.error("Usage: node native/core/world/smoke/export-collision-scene.mjs <output-dir>");
  process.exit(1);
}

const { scenario, actions } = createMovingCrashReplay();
const manifestPath = await writeCorridorPackage({ ...scenario, actions }, outputDir);
console.log(manifestPath);
