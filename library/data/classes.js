// Classes (spec 5.1) with the models each uses. Default variants live in the variant files. Class behaviour holds the
// legacy sandbox and corridor values; a variant may override a key, otherwise it inherits the class value.
import { legacyBehaviour } from "./legacy-entries.js";

const use = (role, model) => ({ role, model });
const crushAndContact = [use("contact", "oriented-box-contact"), use("crush", "campbell-zones")];
const frontGeometry = use("contact", "front-geometry-contact");
const render = use("render", "box-template");
// Engine type names equal the class ids here; an engine without that type simply gets no block.
const legacy = (id, engines) => ({ behaviour: Object.fromEntries(engines.map(engine => [engine, legacyBehaviour(engine, id)])) });
const fixedObject = use("structure", "rigid-fixed-object");

export const CLASSES = [
  {
    id: "car", domain: "vehicle", label: "小客車", defaultVariant: "car.sedan",
    ...legacy("car", ["sandbox", "corridor"]),
    models: [use("dynamics", "planar-two-axle"), ...crushAndContact, frontGeometry, use("behaviour", "idm-sandbox"), use("behaviour", "corridor-longitudinal"), render],
  },
  {
    id: "motorcycle", domain: "vehicle", label: "機車", defaultVariant: "motorcycle.scooter",
    ...legacy("motorcycle", ["sandbox", "corridor"]),
    models: [use("dynamics", "single-track-lean"), ...crushAndContact, use("behaviour", "idm-sandbox"), use("behaviour", "corridor-longitudinal"), render],
  },
  {
    id: "bicycle", domain: "vehicle", label: "自行車", defaultVariant: "bicycle.standard",
    ...legacy("bicycle", ["corridor"]),
    models: [use("dynamics", "single-track-lean"), ...crushAndContact, use("behaviour", "corridor-longitudinal"), render],
  },
  {
    id: "bus", domain: "vehicle", label: "公車", defaultVariant: "bus.city",
    ...legacy("bus", ["corridor"]),
    models: [use("dynamics", "planar-two-axle"), ...crushAndContact, frontGeometry, use("behaviour", "corridor-longitudinal"), render],
  },
  {
    id: "heavy_vehicle", domain: "vehicle", label: "大型車", defaultVariant: "heavy_vehicle.rigid_truck",
    ...legacy("heavy_vehicle", ["sandbox", "corridor"]),
    models: [use("dynamics", "planar-two-axle"), ...crushAndContact, frontGeometry, use("behaviour", "idm-sandbox"), use("behaviour", "corridor-longitudinal"), render],
  },
  {
    id: "articulated_vehicle", domain: "vehicle", label: "聯結車", defaultVariant: "articulated_vehicle.semi_trailer",
    ...legacy("articulated_vehicle", ["sandbox", "corridor"]),
    models: [use("dynamics", "articulated-rigid-outline"), use("dynamics", "articulated-multibody"), ...crushAndContact, frontGeometry,
      use("behaviour", "idm-sandbox"), use("behaviour", "corridor-longitudinal"), render],
  },
  {
    id: "pedestrian", domain: "person", label: "行人", defaultVariant: "pedestrian.adult_male",
    models: [use("dynamics", "ragdoll"), use("behaviour", "pedestrian-walk"), render],
  },
  {
    id: "rider", domain: "person", label: "騎士與乘客", defaultVariant: "rider.adult_male",
    models: [use("dynamics", "rider-separation")],
  },
  {
    id: "surface", domain: "environment", label: "路面", defaultVariant: "surface.dense_asphalt",
    models: [use("friction", "surface-friction-states"), use("friction", "horne-hydroplaning")],
  },
  {
    id: "weather", domain: "environment", label: "天氣", defaultVariant: "weather.clear",
    models: [use("visibility", "koschmieder-visibility")],
  },
  {
    id: "barrier", domain: "environment", label: "護欄", defaultVariant: "barrier.w_beam",
    models: [fixedObject, use("structure", "barrier-deflection")],
  },
  {
    id: "pole", domain: "environment", label: "桿件", defaultVariant: "pole.rigid_light",
    models: [fixedObject, use("structure", "breakaway-pole")],
  },
  { id: "tree", domain: "environment", label: "行道樹", defaultVariant: "tree.medium", models: [fixedObject] },
  { id: "curb", domain: "environment", label: "路緣石", defaultVariant: "curb.barrier", models: [fixedObject] },
  { id: "bollard", domain: "environment", label: "車阻", defaultVariant: "bollard.steel", models: [fixedObject] },
  { id: "wall", domain: "environment", label: "牆與橋墩", defaultVariant: "wall.concrete", models: [fixedObject] },
];
