import assert from "node:assert/strict";
import test from "node:test";

import { PLACES } from "../places.js";
import { failureLine, snapshotAt } from "./site-snapshot.js";

test("a coordinate inside a shipped place takes its snapshot, one outside takes none", () => {
  const oak = PLACES.find(place => place.id === "place-oak-park");
  assert.equal(snapshotAt(oak.lat, oak.lon), oak.snapshots[0].path);
  assert.equal(snapshotAt(oak.lat + 0.0005, oak.lon - 0.0005), oak.snapshots[0].path);
  assert.equal(snapshotAt(0, 0), null);
});

test("failed runs say why once, in Chinese where the reason is known", () => {
  assert.equal(failureLine([{ status: "done" }]), "");
  assert.match(failureLine([{ error: "Site has blocking diagnostics. Inspect the preview before exporting." }, { error: "x" }]), /^2 次執行失敗：這個地點的圖資/);
  assert.equal(failureLine([{ error: "逾時（600 秒）" }]), "1 次執行失敗：逾時（600 秒）");
});

test("the place a coordinate is in, and a site that has not been said yet", async () => {
  const { placeAt, siteMissing } = await import("./site-snapshot.js");
  const oak = PLACES.find(place => place.id === "place-oak-park");
  assert.equal(placeAt(oak.lat, oak.lon).id, "place-oak-park");
  assert.equal(placeAt(0, 0), null);
  // The catalog's default is one Taiwanese fixture: an empty field must not quietly mean it.
  assert.match(siteMissing("package-site", {}), /先在「地點」選一個地點/u);
  assert.match(siteMissing("package-site", { site: { fixed: " " } }), /先在/u);
  assert.equal(siteMissing("package-site", { site: { fixed: "25.006206,121.312167" } }), null); // inside a shipped place
  assert.equal(siteMissing("package-work-zone", {}), null);
});

test("a place that is not shipped needs its own snapshot named; the default fixture is never cut at another coordinate", async () => {
  const { siteMissing } = await import("./site-snapshot.js");
  const away = { fixed: "35.0,139.0" };
  assert.match(siteMissing("package-site", { site: away }), /進階.*OSM 快照/u);
  assert.equal(siteMissing("package-site", { site: away, osm: { fixed: "studio/runs/osm/x/osm.json" } }), null);
  const oak = PLACES.find(place => place.id === "place-oak-park");
  assert.equal(siteMissing("package-site", { site: { fixed: `${oak.lat},${oak.lon}` }, osm: { fixed: oak.snapshots[0].path } }), null);
});
