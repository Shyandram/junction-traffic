// Provenance: tie every result record to exact simulation code (content hash, so uncommitted edits count),
// the native core build, git state, canonical parameters and the runtime environment.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const SOURCE_SCOPE = ["research", "physics", "native/core", "cosim", "studio/sandbox", "studio/lab", "studio/catalog.mjs", "library", "port"];
// studio/lab is hashed too: metric adapters change the measured values. library holds the vehicle parameters. port holds the AV
// evaluation port (episode, v0 suite, planners, L0 metrics), whose bench and audit records carry this hash as their code version.
export const SOURCE_EXTENSIONS = [".mjs", ".js", ".cpp", ".h", ".json", ".py"];

const GIT_MAX_BUFFER = 64 * 1024 * 1024;

const sha256Hex = (...parts) => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest("hex");
};

export function sha256File(path) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolveHash(hash.digest("hex")));
  });
}

const git = (root, args) => execFileAsync("git", args, { cwd: root, maxBuffer: GIT_MAX_BUFFER });

// Tracked and untracked-but-not-ignored files; a git failure must not degrade into an empty hash.
export async function listSourceFiles(root) {
  const { stdout } = await git(root, ["ls-files", "-co", "--exclude-standard", "-z", "--", ...SOURCE_SCOPE]);
  const candidates = new Set(
    stdout.split("\0").filter((p) => p && SOURCE_EXTENSIONS.some((ext) => p.endsWith(ext))),
  );
  const present = [];
  for (const rel of candidates) {
    // ls-files still lists tracked files that were deleted from disk but not yet committed.
    const info = await stat(join(root, rel)).catch(() => null);
    if (info?.isFile()) present.push(rel);
  }
  return present.sort();
}

// Per-file hash cache keyed by absolute path; valid while size, mtime, ctime and inode are unchanged. The mtime alone
// can be set back (an editor or `touch -d` keeping it); the ctime cannot, and a file replaced by a rename has a new inode.
// The ctime moves in steps of the kernel's clock (some ms), so a file changed just before it was read could change again
// within the same step: its hash is not kept (as git does with its index).
const SETTLED_MS = 1000;
const fileHashCache = new Map();

async function cachedHash(absPath, key, hashOf) {
  const info = await stat(absPath, { bigint: true });
  const hit = fileHashCache.get(key);
  if (hit && hit.size === info.size && hit.mtimeNs === info.mtimeNs && hit.ctimeNs === info.ctimeNs && hit.ino === info.ino) {
    return hit.hash;
  }
  const hash = await hashOf();
  if (Date.now() - Number(info.ctimeNs / 1000000n) < SETTLED_MS) fileHashCache.delete(key);
  else fileHashCache.set(key, { size: info.size, mtimeNs: info.mtimeNs, ctimeNs: info.ctimeNs, ino: info.ino, hash });
  return hash;
}

export async function fingerprintFiles(root, paths) {
  const sorted = [...new Set(paths)].sort();
  const hashes = [];
  for (const rel of sorted) {
    const abs = resolve(root, rel);
    // The relative path is part of the per-file hash, so it is part of the cache key as well.
    hashes.push(await cachedHash(abs, `${abs}\0${rel}`, async () => sha256Hex(rel, "\0", await readFile(abs))));
  }
  return { sha256: sha256Hex(hashes.join("")), files: sorted.length };
}

export async function sourceFingerprint(root) {
  return fingerprintFiles(root, await listSourceFiles(root));
}

export async function nativeCoreHash(env = process.env) {
  const path = env.JUNCTION_NATIVE_CORE;
  if (!path) return null;
  try {
    return await cachedHash(path, path, () => sha256File(path));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export async function gitInfo(root) {
  try {
    const commit = (await git(root, ["rev-parse", "--short", "HEAD"])).stdout.trim();
    const status = (await git(root, ["status", "--porcelain"])).stdout;
    return { commit, dirty: status.trim().length > 0 };
  } catch {
    return { commit: null, dirty: null };
  }
}

// JSON with object keys sorted recursively; arrays keep their order; undefined object values are omitted.
export function canonicalJson(value) {
  if (value && typeof value.toJSON === "function") value = value.toJSON();
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v) ?? "null").join(",")}]`;
  if (value !== null && typeof value === "object") {
    const members = [];
    for (const key of Object.keys(value).sort()) {
      const text = canonicalJson(value[key]);
      if (text !== undefined) members.push(`${JSON.stringify(key)}:${text}`);
    }
    return `{${members.join(",")}}`;
  }
  return JSON.stringify(value);
}

export const parameterHash = (params) => sha256Hex(canonicalJson(params) ?? "null");

export function environment() {
  return {
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    cpu: cpus()[0]?.model ?? null,
  };
}
