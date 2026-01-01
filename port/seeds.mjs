// Seed plumbing for the port suite: every random choice descends from one master seed through a labelled sub-seed, so that
// changing one stream (say the ego entry) cannot move another (the demand).
import { createHash } from "node:crypto";

const sha256 = text => createHash("sha256").update(text).digest();

// Labels the suite uses: "demand", "driver_profiles", "signal_offset", "ego_entry". Per-entrance demand streams add their own
// `demand:${entrance.id}` label (port/demand.mjs).
export function deriveSeed(master, label) {
  return sha256(`${master}:${label}`).readUInt32BE(0);
}

// sfc32 (Chris Doty-Humphrey's Small Fast Counting generator), state taken from the first 16 bytes of sha256(String(seed)).
// The 12 warm-up rounds are the usual practice for hash-seeded sfc32 (bryc's public-domain reference implementation).
export function createRng(seed) {
  const digest = sha256(String(seed));
  let a = digest.readUInt32BE(0), b = digest.readUInt32BE(4), c = digest.readUInt32BE(8), d = digest.readUInt32BE(12);
  const next = () => {
    const t = (((a + b) >>> 0) + d) >>> 0;
    d = (d + 1) >>> 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) >>> 0;
    c = ((c << 21) | (c >>> 11)) >>> 0;
    c = (c + t) >>> 0;
    return t;
  };
  for (let i = 0; i < 12; i += 1) next();
  return () => next() / 4_294_967_296;
}
