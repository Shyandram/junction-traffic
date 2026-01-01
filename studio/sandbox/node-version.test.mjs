// G31: the suite must run on the pinned Node. Pinned outputs (sandbox golden digests, T1 contact counts) depend on the
// runtime's Math rounding, and a shell where `source .junction-env/activate.sh` failed silently ran the suite on an older
// Node from PATH, which moved a pinned count. The major version is pinned in /.node-version; when the project-local
// environment is present, the running binary must also be exactly the one it provides.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const HINT = "run `source .junction-env/activate.sh` in this shell, then check `node --version`";

test("the suite runs on the Node major pinned in .node-version", () => {
  const pinned = readFileSync(`${ROOT}.node-version`, "utf8").trim();
  assert.match(pinned, /^\d+$/, ".node-version holds one major version");
  assert.equal(process.versions.node.split(".")[0], pinned,
    `tests are running on Node ${process.version} (${process.execPath}); this repository pins Node ${pinned}: ${HINT}`);
});

test("with the project-local environment present, the suite runs on its Node", t => {
  const local = `${ROOT}.junction-env/node/bin/node`;
  if (!existsSync(local)) return t.skip("no .junction-env/node in this checkout");
  const version = spawnSync(local, ["--version"], { encoding: "utf8" }).stdout.trim();
  assert.equal(process.version, version, `tests are running on Node ${process.version} (${process.execPath}), not ${local} (${version}): ${HINT}`);
});
