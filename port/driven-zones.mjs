// Where the driven car of a real place may change lane (design 2026-12-25-drive-real-places-design.md §7). The package key
// driven_lane_change_zones: the core reads it for the car named by --driven only, so no other vehicle gets a new lane to change
// into. Where the drawn line allows it: research/drawn-lane-zones.mjs.
import { drawnLaneZones } from "../research/drawn-lane-zones.mjs";

// map: the package's map; wayTags: OSM way id -> its tags; elements: the OSM elements, with which a zone may run over consecutive
// pieces of a road. Returns the zones, in the order of the map's lanes.
export const drivenZones = (map, wayTags, elements) => drawnLaneZones(map, wayTags, "drive", elements);
