import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { staticStudioFiles, writeFiles } from "./static-studio-files.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = process.argv[2] === undefined ? join(root, "dist", "website") : resolve(process.argv[2]);
await writeFiles(await staticStudioFiles(), output);
console.log(`Junction Studio static export: ${output}`);
