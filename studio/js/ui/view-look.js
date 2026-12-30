// How the scene looks: which of the simple and the realistic view a source opens in. A real place (its map comes from
// OpenStreetMap) opens realistic; web recordings use the same defaults and sandboxes start in the simple view. What the user set by hand is kept
// per setting in a `chosen` record, and nothing else is remembered.

export const BASE_LOOK = Object.freeze({ realism: false, colorMode: "type", tier: "minimal", showScenery: true });
export const REAL_LOOK = Object.freeze({ realism: true, colorMode: "natural", tier: "detailed", showScenery: true });
export const LOOK_KEYS = Object.keys(BASE_LOOK);

export const LOOK_REASONS = Object.freeze({
  software: "No hardware acceleration. Using the simple view.",
  failed: "Limited graphics support. Using the simple view.",
});

// The mode to hand the renderer. Its realistic view paints "type" in real paint (renderer.js writeInstance); any mode it
// does not know falls back to the type colours, so a picked 車種 is handed over under another name.
export const paintMode = ({ realism, colorMode }) => (realism && colorMode === "type" ? "kind" : colorMode);

export const softwareRenderer = name => /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name ?? "");

// The user's choices among the saved settings. Settings saved before the record existed hold every field, also the
// untouched ones, so only a value that differs from the old default counts.
export function chosenLook(saved) {
  if (saved.chosen) return { ...saved.chosen };
  return Object.fromEntries(LOOK_KEYS.filter(key => key in saved && saved[key] !== BASE_LOOK[key]).map(key => [key, saved[key]]));
}

export function lookFor({ chosen, place, renderer, failed = false }) {
  const software = softwareRenderer(renderer);
  const realism = !failed && (chosen.realism ?? (place && !software));
  // Untouched settings go with the view that is on.
  const defaults = place && realism ? REAL_LOOK : BASE_LOOK;
  // Realistic vehicles wear real paint unless another colouring was picked, so 圖層 says so.
  const look = { ...defaults, ...(realism && { colorMode: "natural" }), ...chosen, realism };
  const reason = realism ? null : failed && (place || chosen.realism) ? "failed"
    : place && software && chosen.realism === undefined ? "software" : null;
  return { look, reason };
}

// The drive panel's one line about the picture, from what lookFor said.
export const pictureNote = ({ look, reason }) => (look.realism ? "Detailed view. Assist and Surround are schematic." : `Simple view${reason ? ` · ${LOOK_REASONS[reason]}` : " (your selection)."}`);
