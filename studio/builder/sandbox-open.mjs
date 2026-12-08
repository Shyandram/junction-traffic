// Glue between the sandbox exporter and the core sessions (v0.6 T3; decisions U2, U4, rule V6-08).
//
// `packageFor(scenarioId, settings, durationS)` is what studio/core-session.mjs `createCoreSandboxRoutes` calls on /core-sandbox/open.
// It exports the scenario with sandboxPackage(), writes the files into a directory the server names (a random name under a temp root
// the server makes; no client string ever reaches a path), and hands back { packageDir, unmapped, release }. Packages are cached by
// (scenarioId, settings, durationS) with a reference count: a second open of the same request shares the directory, and the
// directory is removed when the last holder releases it. `dispose()` removes the whole temp root. Server side, plain JS.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SessionError } from "../core-session.mjs";
import { canonicalJson, sha256, writePackage } from "./compile.mjs";
import { SandboxExportError, sandboxPackage } from "./sandbox-package.mjs";
import { createScripter } from "./sandbox-script.mjs";

// Studio defaults (v0.6 T13, controller decisions D-A and D-B, vetoable). D-A: the world-v1 crash physics is on (the JS sandbox default was
// physics "full"). D-B (behaviourSource "library-v1") stays available as an exporter argument but is OFF in the Studio until G27 is signed
// off: D-A and D-B together made the heavyShare 0.3, two-lane junction stall on seed 2 (345.7 s, a wreck in the box is never cleared; the
// core has no incident clearing, deferred to v0.8 / G17). G5 calibration stays blocked on G27. The exporter's own bare default is off for both.
// v0.8: liveControls adds closed_loop.live_controls so the session accepts settings changes while it runs (frames are unchanged without a change).
export const STUDIO_DEFAULTS = Object.freeze({ crashPhysics: true, liveControls: true });

export function createSandboxPackages({ parentDir = tmpdir(), defaults = STUDIO_DEFAULTS } = {}) {
  let root = null;
  let disposed = false;
  const cache = new Map();

  const rootDir = () => {
    root ??= mkdtempSync(join(parentDir, "junction-core-sandbox-"));
    return root;
  };

  function handle(entry) {
    let released = false;
    return {
      packageDir: entry.dir,
      unmapped: entry.unmapped,
      live: entry.live,
      scripter: entry.scripts.length ? createScripter(entry.scripts) : null, // the script's state belongs to one session
      release() {
        if (released) return;
        released = true;
        entry.refs -= 1;
        if (entry.refs > 0) return;
        cache.delete(entry.key);
        rmSync(entry.dir, { recursive: true, force: true });
      },
    };
  }

  // The route calls this with raw client values; the exporter refuses anything it does not know before a path exists.
  async function packageFor(scenarioId, settings, durationS) {
    if (disposed) throw new SessionError("disposed", "沙盒套件管理員已關閉。");
    const key = sha256(canonicalJson({ scenarioId, settings, durationS }));
    let entry = cache.get(key);
    if (!entry) {
      let built;
      try {
        built = sandboxPackage({ scenarioId, settings, durationS, ...defaults });
      } catch (error) {
        if (error instanceof SandboxExportError) throw new SessionError("bad_request", error.message);
        throw error;
      }
      const dir = join(rootDir(), randomBytes(8).toString("hex"));
      writePackage(dir, built.files);
      entry = { key, dir, unmapped: built.unmapped, scripts: built.scripts, live: built.live, refs: 0 };
      cache.set(key, entry);
    }
    entry.refs += 1;
    return handle(entry);
  }

  async function dispose() {
    disposed = true;
    cache.clear();
    if (root) rmSync(root, { recursive: true, force: true });
    root = null;
  }

  return { packageFor, dispose, tmpRoot: () => root };
}

// Export, write and open in one step. The package is released when the session ends, or at once when the open fails.
export async function openSandboxSession({ scenarioId, settings, durationS }, { manager, packages }) {
  const source = await packages.packageFor(scenarioId, settings, durationS);
  try {
    return await manager.open({ packageDir: source.packageDir, unmapped: source.unmapped, onClose: source.release, scripter: source.scripter });
  } catch (error) {
    source.release();
    throw error;
  }
}
