import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  SOURCE_EXTENSIONS,
  SOURCE_SCOPE,
  canonicalJson,
  environment,
  fingerprintFiles,
  gitInfo,
  listSourceFiles,
  nativeCoreHash,
  parameterHash,
  sha256File,
  sourceFingerprint,
} from "./provenance.mjs";
import { coreCliInfo } from "./core-cli-info.mjs";

const run = promisify(execFile);
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

async function tempTree(files) {
  const dir = await mkdtemp(join(tmpdir(), "prov-"));
  for (const [rel, body] of Object.entries(files)) {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), body);
  }
  return dir;
}

test("fingerprint changes with content and path, not with read order", async () => {
  const dir = await tempTree({ "a.mjs": "1", "b/c.js": "2" });
  try {
    const one = await fingerprintFiles(dir, ["a.mjs", "b/c.js"]);
    assert.equal(one.files, 2);
    assert.equal((await fingerprintFiles(dir, ["b/c.js", "a.mjs"])).sha256, one.sha256);
    await writeFile(join(dir, "a.mjs"), "1 changed");
    assert.notEqual((await fingerprintFiles(dir, ["a.mjs", "b/c.js"])).sha256, one.sha256);
    await rename(join(dir, "b/c.js"), join(dir, "b/d.js"));
    assert.notEqual((await fingerprintFiles(dir, ["a.mjs", "b/d.js"])).sha256, one.sha256);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("fingerprint cache re-hashes when size, mtime, ctime or inode changes", async () => {
  const dir = await tempTree({ "a.mjs": "abc" });
  try {
    const stamp = new Date(Date.now() - 60000);
    await utimes(join(dir, "a.mjs"), stamp, stamp);
    const before = await fingerprintFiles(dir, ["a.mjs"]);
    // Same size, mtime set back: the edit still moved the ctime (which no user call can set back), so it is re-hashed.
    await writeFile(join(dir, "a.mjs"), "abd");
    await utimes(join(dir, "a.mjs"), stamp, stamp);
    const edited = await fingerprintFiles(dir, ["a.mjs"]);
    assert.notEqual(edited.sha256, before.sha256);
    assert.equal(edited.sha256, (await fingerprintFiles(dir, ["a.mjs"])).sha256);
    // Same size, new mtime: the cache must not serve the stale hash.
    await utimes(join(dir, "a.mjs"), new Date(), new Date());
    assert.notEqual((await fingerprintFiles(dir, ["a.mjs"])).sha256, before.sha256);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("source listing honours the scope, extensions and .gitignore", async () => {
  const files = await listSourceFiles(repoRoot);
  assert.ok(files.includes("studio/catalog.mjs"));
  assert.ok(files.some((f) => f.startsWith("research/") && f.endsWith(".mjs")));
  assert.ok(!files.some((f) => f.startsWith("cosim/runs/") || f.includes("/build/") || f.startsWith("studio/js/")));
  assert.ok(files.every((f) => SOURCE_EXTENSIONS.some((ext) => f.endsWith(ext))));
  assert.deepEqual(files, [...files].sort());
});

test("a change under library/ changes the source fingerprint", async () => {
  const files = await listSourceFiles(repoRoot);
  assert.ok(files.includes("library/schema.js") && files.includes("library/compile.js") && files.includes("library/data/sources/models.js"));
  const dir = await tempTree({ "library/data/cars.js": "export const a = 1;" });
  try {
    await run("git", ["init", "-q"], { cwd: dir });
    const before = await sourceFingerprint(dir);
    assert.equal(before.files, 1);
    await writeFile(join(dir, "library/data/cars.js"), "export const a = 2;");
    assert.notEqual((await sourceFingerprint(dir)).sha256, before.sha256);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a change under port/ changes the source fingerprint", async () => {
  // AV port P1 (ledger Task 5 carry): engine.source_sha256 / version_axes.code must cover the port's episode, suite and metrics.
  const files = await listSourceFiles(repoRoot);
  assert.ok(files.includes("port/episode.mjs") && files.includes("port/metrics/l0.mjs") && files.includes("port/suite/splits.json"));
  const dir = await tempTree({ "port/episode.mjs": "export const a = 1;" });
  try {
    await run("git", ["init", "-q"], { cwd: dir });
    const before = await sourceFingerprint(dir);
    assert.equal(before.files, 1);
    await writeFile(join(dir, "port/episode.mjs"), "export const a = 2;");
    assert.notEqual((await sourceFingerprint(dir)).sha256, before.sha256);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("source listing includes untracked files and skips files deleted from disk", async () => {
  const dir = await tempTree({ "research/kept.mjs": "1", "research/gone.mjs": "2", "other/x.mjs": "3" });
  try {
    await run("git", ["init", "-q"], { cwd: dir });
    await run("git", ["add", "."], { cwd: dir });
    await rm(join(dir, "research/gone.mjs"));
    await writeFile(join(dir, "research/new.mjs"), "4");
    await writeFile(join(dir, "research/notes.txt"), "5");
    assert.deepEqual(await listSourceFiles(dir), ["research/kept.mjs", "research/new.mjs"]);
    assert.equal((await sourceFingerprint(dir)).files, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("source listing throws when git fails instead of returning an empty set", async () => {
  const dir = await mkdtemp(join(tmpdir(), "prov-nogit-"));
  try {
    await assert.rejects(listSourceFiles(dir));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("parameter hash ignores key order", () => {
  assert.equal(parameterHash({ a: 1, b: { c: 2, d: 3 } }), parameterHash({ b: { d: 3, c: 2 }, a: 1 }));
  assert.notEqual(parameterHash({ a: 1 }), parameterHash({ a: 2 }));
});

test("canonicalJson sorts keys recursively, keeps array order and omits undefined", () => {
  assert.equal(
    canonicalJson({ b: [3, { z: 1, y: null }], a: "x", u: undefined, t: true }),
    '{"a":"x","b":[3,{"y":null,"z":1}],"t":true}',
  );
  assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1]));
});

test("native core hash is null without the variable or file", async () => {
  assert.equal(await nativeCoreHash({}), null);
  assert.equal(await nativeCoreHash({ JUNCTION_NATIVE_CORE: join(tmpdir(), "no-such-core.node") }), null);
});

test("native core hash hashes the file named by the variable", async () => {
  const dir = await tempTree({ "core.node": "binary" });
  try {
    const h = await nativeCoreHash({ JUNCTION_NATIVE_CORE: join(dir, "core.node") });
    assert.match(h, /^[0-9a-f]{64}$/);
    assert.equal(h, await sha256File(join(dir, "core.node")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("gitInfo reports commit and dirty, and nulls outside a repository", async () => {
  const info = await gitInfo(repoRoot);
  assert.match(info.commit, /^[0-9a-f]{4,}$/);
  assert.equal(typeof info.dirty, "boolean");
  const dir = await mkdtemp(join(tmpdir(), "prov-nogit-"));
  try {
    assert.deepEqual(await gitInfo(dir), { commit: null, dirty: null });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("environment reports node, platform and cpu", () => {
  const env = environment();
  assert.equal(env.node, process.version);
  assert.equal(env.platform, `${process.platform}-${process.arch}`);
  assert.ok(env.cpu === null || typeof env.cpu === "string");
});

// The source fingerprint hashes every file under SOURCE_SCOPE, and the port server takes it at startup while other test
// files run. A temp dir a test creates there can vanish mid-hash and fail that server (G31: freeway-vd-cli under research/).
// Tests make their temp dirs under os.tmpdir() or an ignored directory outside the scope.
test("no test creates a temp dir inside the hashed source tree", async () => {
  const { stdout } = await run("git", ["ls-files", "-co", "--exclude-standard", "*.test.mjs"], { cwd: repoRoot });
  const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const scopedLiteral = new RegExp(`["'\`](\\./)?(${SOURCE_SCOPE.map(escape).join("|")})/`);
  const offenders = [];
  for (const rel of stdout.split("\n").filter(Boolean)) {
    const inScope = SOURCE_SCOPE.some(dir => rel === dir || rel.startsWith(`${dir}/`));
    const lines = (await readFile(join(repoRoot, rel), "utf8")).split("\n");
    lines.forEach((line, index) => {
      if (!/\bmkdtemp(Sync)?\(/.test(line)) return;
      const besideTheTest = inScope && /import\.meta\.dirname|__dirname|new URL\(["'`]\.\//.test(line);
      if (besideTheTest || scopedLiteral.test(line)) offenders.push(`${rel}:${index + 1}`);
    });
  }
  assert.deepEqual(offenders, [], "temp dirs inside the provenance scope; use mkdtemp(join(tmpdir(), ...))");
});

test("coreCliInfo hashes the file JUNCTION_CORE_CLI names, resolved against the repository", async () => {
  assert.equal(await coreCliInfo({}), null);
  assert.equal(await coreCliInfo({ JUNCTION_CORE_CLI: "" }), null);
  const dir = await tempTree({ "cli.bin": "binary-one" });
  try {
    const path = join(dir, "cli.bin");
    const first = await coreCliInfo({ JUNCTION_CORE_CLI: path });
    assert.deepEqual(first, { path, sha256: await sha256File(path) });
    // The cache must not hide a rebuilt binary.
    await writeFile(path, "binary-two!");
    const second = await coreCliInfo({ JUNCTION_CORE_CLI: path });
    assert.notEqual(second.sha256, first.sha256);
    assert.equal(second.sha256, await sha256File(path));
    // A missing file still reports the path, with no hash.
    const missing = join(dir, "gone.bin");
    assert.deepEqual(await coreCliInfo({ JUNCTION_CORE_CLI: missing }), { path: missing, sha256: null });
    // A relative path is resolved against the repository root, as the lab resolves it when it runs the binary.
    const relative = await coreCliInfo({ JUNCTION_CORE_CLI: "studio/lab/provenance.mjs" });
    assert.equal(relative.path, join(repoRoot, "studio/lab/provenance.mjs"));
    assert.equal(relative.sha256, await sha256File(join(repoRoot, "studio/lab/provenance.mjs")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
