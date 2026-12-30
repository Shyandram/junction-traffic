import assert from "node:assert/strict";
import test from "node:test";

import { localField, localTarget, storedDesign, typedForm } from "./local-fields.js";

const input = () => ({ value: "", placeholder: "", min: "", max: "", get valueAsNumber() { return this.value === "" ? NaN : Number(this.value); } });

test("a number field shows the country's unit and keeps the stored value through every change of country", () => {
  const box = input();
  const field = localField(box, "distance", { range: [50, 1500] });
  field.set(150);
  assert.equal(box.value, "150");
  field.country("US");
  assert.equal(box.value, "492");
  assert.equal(field.get(), 150, "untouched: exactly what was set, not 492 ft back into metres");
  assert.deepEqual([box.min, box.max], [165, 4921]);
  box.value = "500";
  assert.equal(field.get(), 152.4);
  field.country("TW");
  assert.equal(box.value, "152", "shown round");
  assert.equal(field.get(), 152.4);
  box.value = "";
  assert.equal(field.get(), undefined);
});

test("an experiment's fields are typed in the site's units and sent in SI", () => {
  const target = { kind: "core", id: "package-site", parameters: [{ key: "half", label: "半寬（公尺）", type: "number", min: 50, max: 1500, default: 150 },
    { key: "crashKmh", label: "追撞後車初速（km/h）", type: "integer", min: 10, max: 36, default: null }, { key: "trips", label: "旅次數", type: "integer" }] };
  const local = localTarget(target, "US");
  assert.deepEqual(local.parameters[0], { key: "half", label: "半寬（英尺）", type: "number", min: 165, max: 4921, default: 492 });
  assert.deepEqual([local.parameters[1].label, local.parameters[1].min, local.parameters[1].max], ["追撞後車初速（mph）", 7, 22]);
  assert.equal(local.parameters[2], target.parameters[2]);
  assert.equal(localTarget(target, "TW"), target);
  const design = { fixed: { half: 500, trips: 4 }, vary: [{ key: "crashKmh", values: [10, 18] }] };
  const stored = storedDesign(design, "US");
  assert.deepEqual(stored, { fixed: { half: 152.4, trips: 4 }, vary: [{ key: "crashKmh", values: [16, 29] }] });
  // Typed again from what was stored (a saved design reopened): the same numbers.
  const params = { half: { fixed: "152.4", list: "" }, crashKmh: { fixed: null, list: "16, 29", checked: [] } };
  typedForm(params, null, "US");
  assert.deepEqual([params.half.fixed, params.crashKmh.list], ["500", "10, 18"]);
  typedForm(params, "US", "GB");
  assert.deepEqual([params.half.fixed, params.crashKmh.list], ["167", "10, 18"]);
});
