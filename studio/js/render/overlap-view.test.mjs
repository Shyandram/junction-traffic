import assert from "node:assert/strict";
import test from "node:test";
import {
  DECK_OPACITY, SELECTION_FADE_OPACITY, TOP_VIEW_PITCH_RAD, agentClipped, clipHeightZ, cutawayMax, deckOpacities, decksAbovePoint,
  isTopDown, onDeck,
} from "./overlap-view.js";

// An upper deck along +x at z = 8 over a ground lane at z = 0 (the `staged` smoke scene's shape).
const deck = (id, extra = {}) => ({ id, center: [[0, 0, 8], [100, 0, 8]], width: 3.5, zMin: 8, zMax: 8, under: ["ground"], ...extra });

test("top-down: the top camera, or an orbit steeper than the threshold; never driving or follow views", () => {
  assert.equal(isTopDown({ mode: "top", pitch: 0.2 }), true);
  assert.equal(isTopDown({ mode: "orbit", pitch: TOP_VIEW_PITCH_RAD }), true);
  assert.equal(isTopDown({ mode: "orbit", pitch: TOP_VIEW_PITCH_RAD - 0.01 }), false);
  assert.equal(isTopDown({ mode: "orbit", pitch: 0.72 }), false, "the default orbit is not top-down");
  for (const mode of ["follow", "ego", "driver", "assist"]) assert.equal(isTopDown({ mode, pitch: 1.5 }), false, mode);
});

test("clipHeightZ: no cut-away means nothing is clipped; otherwise ground level plus the height", () => {
  assert.equal(clipHeightZ(-0.02, null), Infinity);
  assert.equal(clipHeightZ(-0.02, undefined), Infinity);
  assert.equal(clipHeightZ(-0.02, Number.NaN), Infinity);
  assert.equal(clipHeightZ(0, 5), 5);
  assert.equal(clipHeightZ(-2, 5), 3);
});

test("agentClipped: only things above the plane are hidden; the plane itself is kept", () => {
  assert.equal(agentClipped(8.2, 5), true);
  assert.equal(agentClipped(5, 5), false);
  assert.equal(agentClipped(0, 5), false);
  assert.equal(agentClipped(1e6, Infinity), false);
});

test("cutawayMax: the slider tops out at the highest deck above ground, rounded up; 0 with no deck", () => {
  assert.equal(cutawayMax([], 0), 0);
  assert.equal(cutawayMax([deck("a", { zMax: 8.008 }), deck("b", { zMax: 11.2 })], -0.02), 12);
  assert.equal(cutawayMax([deck("a", { zMax: 0.3 })], 0), 1);
});

test("onDeck: inside the width and near the deck's height; not under it, not beside it", () => {
  assert.equal(onDeck([50, 0.5, 8.2], deck("a")), true);
  assert.equal(onDeck([50, 0.5, 0], deck("a")), false, "the ground lane under the deck is not on it");
  assert.equal(onDeck([50, 6, 8], deck("a")), false);
  assert.equal(onDeck([150, 0, 8], deck("a")), false);
});

test("decksAbovePoint: a point under a deck by more than the clearance finds it", () => {
  const decks = [deck("a"), deck("b", { center: [[0, 30, 8], [100, 30, 8]] })];
  assert.deepEqual(decksAbovePoint([50, 0.3, 0], decks).map(item => item.id), ["a"]);
  assert.deepEqual(decksAbovePoint([50, 0.3, 6], decks), [], "a point only 2 m under is not below an overlap");
  assert.deepEqual(decksAbovePoint([50, 10, 0], decks), []);
});

test("deckOpacities: default is opaque; top-down with a deck fades it; auto off keeps it opaque", () => {
  const decks = [deck("a")];
  const opacity = options => deckOpacities(decks, options).get("a");
  assert.equal(opacity({ topDown: false }), 1);
  assert.equal(opacity({ topDown: true }), DECK_OPACITY);
  assert.equal(opacity({ topDown: true, auto: false }), 1);
});

test("deckOpacities: a deck over no lower lane is never faded automatically", () => {
  const bare = [deck("a", { under: [] })];
  assert.equal(deckOpacities(bare, { topDown: true }).get("a"), 1);
});

test("selection fade is off by default and fades only the decks above the selection", () => {
  const decks = [deck("a"), deck("b", { center: [[0, 30, 8], [100, 30, 8]], under: ["other"] })];
  const base = { topDown: false, selectedPoint: [50, 0, 0] };
  assert.equal(deckOpacities(decks, base).get("a"), 1, "off by default");
  const on = deckOpacities(decks, { ...base, selectionFade: true });
  assert.equal(on.get("a"), SELECTION_FADE_OPACITY);
  assert.equal(on.get("b"), 1, "the other deck is not above the selection");
  // a selected lane below the deck
  const lane = deckOpacities(decks, { topDown: false, selectionFade: true, selectedLaneId: "other" });
  assert.equal(lane.get("b"), SELECTION_FADE_OPACITY);
  assert.equal(lane.get("a"), 1);
  // the selection fade never makes a deck more opaque than the top-down fade
  assert(deckOpacities(decks, { ...base, topDown: true, selectionFade: true }).get("a") <= DECK_OPACITY);
});

test("a selection on the deck itself does not fade it", () => {
  const on = deckOpacities([deck("a")], { topDown: false, selectionFade: true, selectedPoint: [50, 0, 8] });
  assert.equal(on.get("a"), 1);
});
