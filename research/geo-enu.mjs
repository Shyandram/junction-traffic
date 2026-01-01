import { requireValid } from "./road-map.mjs";

const WGS84_SEMIMAJOR_M = 6_378_137;
const WGS84_FLATTENING = 1 / 298.257223563;
const ECCENTRICITY_SQUARED = WGS84_FLATTENING * (2 - WGS84_FLATTENING);
const RAD = Math.PI / 180;

function ecef(lat, lon, elevation) {
  const sinLat = Math.sin(lat);
  const radius = WGS84_SEMIMAJOR_M / Math.sqrt(1 - ECCENTRICITY_SQUARED * sinLat ** 2);
  const horizontal = (radius + elevation) * Math.cos(lat);
  return [horizontal * Math.cos(lon), horizontal * Math.sin(lon),
    (radius * (1 - ECCENTRICITY_SQUARED) + elevation) * sinLat];
}

const validCoordinates = ({ lat, lon }) => Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lon) && Math.abs(lon) <= 180;

export function createWgs84EnuProjector(origin) {
  requireValid(validCoordinates(origin) && Number.isFinite(origin.elevation_m), "Invalid WGS84 origin");
  const lat = origin.lat * RAD;
  const lon = origin.lon * RAD;
  const point = ecef(lat, lon, origin.elevation_m);
  const sinLat = Math.sin(lat), cosLat = Math.cos(lat), sinLon = Math.sin(lon), cosLon = Math.cos(lon);
  return node => {
    const elevation = node.elevation_m ?? origin.elevation_m;
    requireValid(validCoordinates(node) && Number.isFinite(elevation), "Invalid WGS84 point");
    const target = ecef(node.lat * RAD, node.lon * RAD, elevation);
    const [x, y, z] = target.map((coordinate, axis) => coordinate - point[axis]);
    return [-sinLon * x + cosLon * y, -sinLat * cosLon * x - sinLat * sinLon * y + cosLat * z,
      cosLat * cosLon * x + cosLat * sinLon * y + sinLat * z];
  };
}
