// How a weather volume (fog bank, rain cell, shelter) is marked in the non-realistic display: a faint footprint on its
// floor and an outline of its box. Filled translucent faces stacked several deep read as an opaque slab and hid the
// vehicles inside (the 4 m fog bank of the median-visibility package).
// Observer cameras (oblique, top, follow, orbit) look at a fog bank from outside and above it. Applying the volume's
// full extinction along their ray (0.8 /m in median-visibility: ~3.75 m visibility by Koschmieder, 3/σ) washes out
// everything inside, though the scene is there to be inspected. Their view keeps at most this much volume fog; driving
// and first-person views keep the physical value, which is what the driver sees. A display choice, not a measurement.
export const OBSERVER_VOLUME_FOG_MAX = 0.5;

const FOG_TINT = [0.82, 0.86, 0.88];
const SHELTER_TINT = [0.45, 0.6, 0.78];

// Returns { fills: [{ points, rgba }], rings: [{ points, rgba }], posts: [[from, to]], postRgba } or null.
export function weatherVolumeMarks(volume) {
  const { min_m: min, max_m: max } = volume ?? {};
  if (!min || !max) return null;
  const tint = volume.shelter_from_ambient ? SHELTER_TINT : FOG_TINT;
  const corners = z => [[min[0], min[1], z], [max[0], min[1], z], [max[0], max[1], z], [min[0], max[1], z]];
  const ring = z => [...corners(z), corners(z)[0]];
  const edge = [...tint, 0.75];
  return {
    fills: [{ points: corners(min[2]), rgba: [...tint, 0.12] }],
    rings: [{ points: ring(min[2]), rgba: edge }, { points: ring(max[2]), rgba: edge }],
    posts: corners(min[2]).map(([x, y]) => [[x, y, min[2]], [x, y, max[2]]]),
    postRgba: edge,
  };
}
