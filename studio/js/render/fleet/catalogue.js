// Additional Studio-authored vehicles. A file index cannot set a generator or override one of these keys.
import { buildVehicle } from "./geometry.js";
import { trucks } from "./trucks.js";
import { vans } from "./vans.js";
import { cars } from "./cars.js";
import { commercial } from "./commercial.js";
import { buses } from "./buses.js";
import { rescueVans } from "./rescue.js";
import { twoWheelers } from "./two-wheelers.js";

export const fleet = [...trucks, ...vans, ...cars, ...commercial, ...rescueVans, ...buses, ...twoWheelers];
const byKey = new Map(fleet.map(spec => [spec.key, spec]));

export function builtInVehicle(key) {
  const spec = byKey.get(key);
  return spec && buildVehicle(spec);
}

export const cabOf = key => byKey.get(key)?.cockpit;
