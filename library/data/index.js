// Assembled library data. Later tasks add one module per topic and list them here.
import { CLASSES } from "./classes.js";
import { COMPOSITION, OCCUPANCY } from "./composition.js";
import { LEGACY } from "./legacy.js";
import { MODELS } from "./models.js";
import { SOURCES as CAR_SOURCES } from "./sources/cars.js";
import { SOURCES as ENVIRONMENT_SOURCES } from "./sources/environment.js";
import { SOURCES as HEAVY_SOURCES } from "./sources/heavy.js";
import { SOURCES as LEGACY_SOURCES } from "./sources/legacy.js";
import { SOURCES as MODEL_SOURCES } from "./sources/models.js";
import { SOURCES as TWO_WHEELER_SOURCES } from "./sources/two-wheelers.js";
import { VARIANTS as ARTICULATED } from "./variants/articulated_vehicle.js";
import { VARIANTS as BARRIER } from "./variants/barrier.js";
import { VARIANTS as BICYCLE } from "./variants/bicycle.js";
import { VARIANTS as BOLLARD } from "./variants/bollard.js";
import { VARIANTS as BUS } from "./variants/bus.js";
import { VARIANTS as CAR } from "./variants/car.js";
import { VARIANTS as CURB } from "./variants/curb.js";
import { VARIANTS as HEAVY } from "./variants/heavy_vehicle.js";
import { VARIANTS as MOTORCYCLE } from "./variants/motorcycle.js";
import { VARIANTS as PEDESTRIAN } from "./variants/pedestrian.js";
import { VARIANTS as POLE } from "./variants/pole.js";
import { VARIANTS as RIDER } from "./variants/rider.js";
import { VARIANTS as SURFACE } from "./variants/surface.js";
import { VARIANTS as TREE } from "./variants/tree.js";
import { VARIANTS as WALL } from "./variants/wall.js";
import { VARIANTS as WEATHER } from "./variants/weather.js";

export const DATA = {
  sources: [...MODEL_SOURCES, ...LEGACY_SOURCES, ...CAR_SOURCES, ...TWO_WHEELER_SOURCES, ...HEAVY_SOURCES, ...ENVIRONMENT_SOURCES],
  models: MODELS,
  classes: CLASSES,
  variants: [...CAR, ...MOTORCYCLE, ...BICYCLE, ...BUS, ...HEAVY, ...ARTICULATED, ...PEDESTRIAN, ...RIDER,
    ...SURFACE, ...WEATHER, ...BARRIER, ...POLE, ...TREE, ...CURB, ...BOLLARD, ...WALL],
  composition: COMPOSITION,
  occupancy: OCCUPANCY,
  legacy: LEGACY,
};
