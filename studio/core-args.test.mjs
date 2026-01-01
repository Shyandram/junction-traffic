import assert from "node:assert/strict";
import test from "node:test";
import { findEntry } from "./catalog.mjs";
import { buildArgs, effectiveParameters, withArgs } from "./core-args.mjs";

test("buildArgs validates and orders like before", async () => {
  const capacity = findEntry("report-capacity");
  assert.deepEqual(await buildArgs(capacity, { seed: 5 }), [...capacity.args, "--seed", "5"]);
  await assert.rejects(buildArgs(capacity, { seed: -1 }), /需為/);
  assert.deepEqual(withArgs(["a", "--", "-33,151"], ["--export", "d"]), ["a", "--export", "d", "--", "-33,151"]);
});

test("buildArgs puts a negative positional after the terminator", async () => {
  const entry = { args: ["--x"], options: [{ key: "site", label: "選址", type: "coordinate", positional: true, required: true }] };
  const args = await buildArgs(entry, { site: "-33.85,151.21" });
  assert.equal(args.at(-2), "--");
  assert.deepEqual(args.slice(0, 1), ["--x"]);
  assert.deepEqual(withArgs(args, ["--port", "1"]).slice(0, 3), ["--x", "--port", "1"]);
});

test("effectiveParameters fills catalog defaults and normalises types", () => {
  const capacity = findEntry("report-capacity");
  const seedDefault = capacity.options.find(option => option.key === "seed").default;
  assert.equal(typeof seedDefault, "number");
  assert.deepEqual(effectiveParameters(capacity, {}), { seed: seedDefault });
  assert.deepEqual(effectiveParameters(capacity, { seed: "7" }), { seed: 7 });
  assert.deepEqual(effectiveParameters(capacity, { seed: "" }), { seed: seedDefault });
  assert.deepEqual(effectiveParameters(capacity, undefined), { seed: seedDefault });
  const entry = { options: [
    { key: "fixed", type: "flag", flag: "--fixed" },
    { key: "off", type: "flag", flag: "--off" },
    { key: "mode", type: "enum", values: ["1", "2"], default: 2 },
    { key: "gain", type: "number", default: "0.5" },
    { key: "file", type: "manifest", positional: true },
  ] };
  // Unknown keys are not parameters of the entry; options with no value and no default are left out.
  assert.deepEqual(effectiveParameters(entry, { fixed: "on", off: "false", extra: 1 }), { fixed: true, off: false, mode: "2", gain: 0.5 });
});
