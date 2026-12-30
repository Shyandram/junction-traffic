// Places whose snapshots the public copy does not carry. A test that needs one says it is skipped there instead of failing.
import { existsSync } from "node:fs";

export const PRIVATE_PLACES = Object.freeze(["place-cishan", "place-hsinchu-station", "place-oak-park", "place-st-albans",
  "place-taipei-songjiang", "place-tokyo-ginza"]);
export const missingPlaces = (ids = PRIVATE_PLACES) => ids.filter(id => !existsSync(new URL(`./fixtures/${id}/osm.json`, import.meta.url)));
// For a test's skip option: false here, the reason in a copy without them.
export const needsPlaces = (...ids) => {
  const gone = missingPlaces(ids.length ? ids : PRIVATE_PLACES);
  return gone.length ? `needs the private fixtures ${gone.join(", ")}, which this copy does not have` : false;
};
