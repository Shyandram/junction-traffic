import assert from "node:assert/strict";
import { test } from "node:test";
import { covers, placeCard, sheetHeight, sheetSide, freeTop } from "./card-place.js";

const area = { left: 0, top: 60, right: 1440, bottom: 780 };
const size = { w: 300, h: 260 };
const inside = ({ x, y }) => x >= area.left && y >= area.top && x + size.w <= area.right && y + size.h <= area.bottom;

test("the card stands beside the object and never on it, wherever the object is", () => {
  for (let x = 0; x <= 1440; x += 90) for (let y = 60; y <= 780; y += 60) {
    const anchor = { x, y, r: 24 };
    const spot = placeCard(anchor, size, area);
    assert.ok(inside(spot), `inside for ${x},${y}`);
    assert.ok(!covers({ ...spot, ...size }, anchor), `clear of ${x},${y}`);
  }
});

test("a place that still works is kept, so the card does not jump while the car moves", () => {
  const previous = placeCard({ x: 400, y: 400, r: 24 }, size, area);
  assert.deepEqual(placeCard({ x: 380, y: 405, r: 24 }, size, area, { previous }), previous);
});

test("when the object goes under the card the card gets out of the way", () => {
  const previous = { x: 500, y: 300 };
  const anchor = { x: 600, y: 400, r: 24 };
  assert.ok(!covers({ ...placeCard(anchor, size, area, { previous }), ...size }, anchor));
});

test("areas the card must leave free (the open tray) are avoided", () => {
  const tray = { x: 0, y: 260, w: 440, h: 520 };
  const spot = placeCard({ x: 470, y: 500, r: 24 }, size, area, { avoid: [tray] });
  assert.ok(spot.x >= tray.w || spot.y + size.h <= tray.y, JSON.stringify(spot));
});

test("without an anchor on screen the card sits at the right", () => {
  assert.deepEqual(placeCard(null, size, area), { x: area.right - size.w - 12, y: area.top + 12 });
});

test("the phone sheet takes the half the object is not in", () => {
  assert.equal(sheetSide({ x: 100, y: 200 }, area), "bottom");
  assert.equal(sheetSide({ x: 100, y: 700 }, area), "top");
  assert.equal(sheetSide(null, area), "bottom");
});

test("a message moves off the sheets: to the nearest free band, or stays where nothing is free", () => {
  const area = { top: 50, bottom: 700 }, message = { x: 40, y: 110, w: 300, h: 40 };
  assert.equal(freeTop(message, [], area), 110, "nothing in the way");
  assert.equal(freeTop(message, [{ x: 0, y: 100, w: 390, h: 200 }], area), 54, "above a sheet it lay on");
  assert.equal(freeTop(message, [{ x: 0, y: 52, w: 390, h: 200 }], area), 258, "below a sheet at the top");
  assert.equal(freeTop(message, [{ x: 400, y: 100, w: 100, h: 200 }], area), 110, "a box beside it is not in the way");
  assert.equal(freeTop(message, [{ x: 0, y: 50, w: 390, h: 650 }], area), 110, "no room anywhere");
});

test("a sheet is no taller than the room on its side of the object", () => {
  const anchor = { x: 100, y: 400, r: 10 };
  // Above the object: from the sheet's own top to just short of it. Below: from just past it to the sheet's own bottom.
  assert.equal(sheetHeight(anchor, { top: 140, bottom: 400 }, "top", { min: 190, cap: 300 }), 242);
  assert.equal(sheetHeight(anchor, { top: 370, bottom: 635 }, "bottom", { min: 190, cap: 300 }), 217);
  assert.equal(sheetHeight({ ...anchor, y: 700 }, { top: 140, bottom: 400 }, "top", { min: 190, cap: 300 }), 300);
  assert.equal(sheetHeight({ ...anchor, y: 200 }, { top: 140, bottom: 400 }, "top", { min: 190, cap: 300 }), 190);
  assert.equal(sheetHeight(null, { top: 140, bottom: 400 }, "top", { min: 190, cap: 300 }), null);
});
