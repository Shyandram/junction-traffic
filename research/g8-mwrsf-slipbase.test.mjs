import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./g8-mwrsf-slipbase.mjs", import.meta.url));

// Writes a scene package only; no native core is run.
async function scenePackage(...flags) {
  const root = await mkdtemp(join(tmpdir(), "junction-slipbase-test-"));
  const directory = join(root, "case");
  try {
    execFileSync(process.execPath, [script, "USBLM-2", "--sprung-colt", ...flags, "--package", directory], { stdio: "pipe" });
    const manifest = JSON.parse(await readFile(join(directory, "manifest.json"), "utf8"));
    const actions = (await readFile(join(directory, "actions.jsonl"), "utf8")).trim().split("\n");
    return { manifest, actions, planform: manifest.closed_loop.crash_physics.front_planform?.colt };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("--step-ms sets the tick and keeps the simulated time; the default stays at 5 ms and 660 ticks", async () => {
  const usual = await scenePackage();
  assert.equal(usual.manifest.step_ns, 5_000_000);
  assert.equal(usual.actions.length, 660);
  const halved = await scenePackage("--step-ms", "2.5");
  assert.equal(halved.manifest.step_ns, 2_500_000);
  assert.equal(halved.actions.length, 1320);
  assert.equal((await scenePackage("--step-ms", "2.5", "--ticks", "520")).actions.length, 520);
});

// Figure 8 reports 30 in overhangs. The box is centred on the CG, so both shell ends move back by the same distance.
test("--report-rear-overhang puts the tail at the reported overhang and leaves the default package alone", async () => {
  const inch = 0.0254, wheelbase = 92 * inch, rearLoadShare = 1 - 1230 / 1750;
  const cgToRearAxle = wheelbase - wheelbase * rearLoadShare, halfLength = 152 * inch / 2;
  const usual = await scenePackage("--report-overhang");
  assert.equal("rear_outset_m" in usual.planform, false);
  const extended = await scenePackage("--report-overhang", "--report-rear-overhang");
  const { rear_outset_m, ...rest } = extended.planform;
  assert.deepEqual(rest, usual.planform);
  assert.ok(Math.abs(halfLength + rear_outset_m - (cgToRearAxle + 30 * inch)) < 1e-12);
  assert.ok(Math.abs(rear_outset_m - usual.planform.front_inset_m) < 1e-12);
});

test("the core rejects a negative rear outset", { skip: !process.env.JUNCTION_CORE_CLI }, async () => {
  const root = await mkdtemp(join(tmpdir(), "junction-slipbase-test-"));
  const directory = join(root, "case");
  try {
    execFileSync(process.execPath, [script, "USBLM-2", "--sprung-colt", "--report-rear-overhang", "--ticks", "60",
      "--package", directory], { stdio: "pipe" });
    const path = join(directory, "manifest.json");
    const manifest = JSON.parse(await readFile(path, "utf8"));
    manifest.closed_loop.crash_physics.front_planform.colt.rear_outset_m = -0.1;
    await writeFile(path, JSON.stringify(manifest));
    assert.throws(() => execFileSync(process.env.JUNCTION_CORE_CLI, [directory, "--actions", join(directory, "actions.jsonl")],
      { stdio: "pipe" }), error => /rear_outset_m: must be nonnegative/.test(String(error.stderr) + String(error.stdout)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
