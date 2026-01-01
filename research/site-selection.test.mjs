import assert from "node:assert/strict";
import test from "node:test";

import { selectSite } from "./site-selection.mjs";

test("a Google pin and the same numeric coordinates select the same ENU square", () => {
  const pin = selectSite("https://www.google.com/maps/search/?api=1&query=25.006206%2C121.312167", 150);
  const raw = selectSite("25.006206,121.312167", 150);
  assert.deepEqual(pin.area, raw.area);
  assert.deepEqual(pin.area, { origin: { lat: 25.006206, lon: 121.312167, elevation_m: 0 }, half_size_m: 150 });
  assert.equal(pin.input, "google-pin");
  assert.equal(raw.input, "coordinates");
  const center = selectSite("https://www.google.com/maps/@25.006206,121.312167,16z", 150);
  assert.deepEqual(center.area, raw.area);
  assert.equal(center.input, "google-viewport");
});

test("refuses ambiguous addresses, redirects, spoofed domains and invalid bounds", () => {
  for (const input of ["91,121", "https://maps.app.goo.gl/abc",
    "https://www.google.com.bad.example/maps?q=25,121", "https://user@www.google.com/maps?q=25,121",
    "https://www.google.com/maps/search/?api=1&query=25,121&query_place_id=other",
    "https://www.google.com/maps?q=25,121&q=26,121",
    "https://www.google.com/maps/dir/25,121/26,122/@25,121,10z",
    "https://www.google.com/maps/place/Other/@25,121,10z"]) {
    assert.throws(() => selectSite(input, 150), /coordinates|Google Maps/);
  }
  assert.throws(() => selectSite("25,121", 0), /half-size/);
});
