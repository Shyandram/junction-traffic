// v10 T3: the one-line switch the tests use when they are about something other than lateral motorcycle behaviour (or compare against a table pinned
// before the default turned on): closed_loop.motorcycle_lateral "off" reproduces the pre-v10 core byte for byte (the stream hash drops the key from the echo,
// research/v07/baseline-packages.mjs streamSha256; the raw stdout still carries it in line 0, so raw_sha256 is not comparable with a pre-v10 table).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Sets closed_loop.motorcycle_lateral "off" in the manifest.json of a written package directory. */
export function withMotoOff(dir) {
  const file = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  if (!manifest.closed_loop) return dir; // an open-loop package has no closed-loop switches to set
  manifest.closed_loop = { ...manifest.closed_loop, motorcycle_lateral: "off" };
  writeFileSync(file, `${JSON.stringify(manifest)}\n`);
  return dir;
}

/** The same for a closed_loop object (a scene or manifest built in memory). */
export const motoOff = closedLoop => ({ ...closedLoop, motorcycle_lateral: "off" });
