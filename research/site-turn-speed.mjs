// Speed in turns (rule sheet question 7): the side acceleration a driver takes a curve at, by class, for
// closed_loop.behaviour.turn_speed (native/core/world/turn_speed.cpp). A setting, off unless asked for: not signed off.
// The figures are the mean over vehicles of each one's peak side acceleration in a left turn, from drone video at signalised and
// unsignalised junctions in the Denver area (USA), on the radius of the path driven. 1 g = 9.81 m/s².
//   car: 0.17 g, standard deviation about 0.08 g, 86 vehicles. N. Carter, B. Beier, R. Cordero, "Lateral and Tangential
//     Accelerations of Left Turning Vehicles from Naturalistic Observations", SAE 2019-01-0421, summary p. 9.
//   heavy vehicles: 0.131 g, standard deviation 0.045 g, radii 47-79 ft. D. Danaher, A. Donaldson, S. McDonough,
//     "Acceleration of Left Turning Heavy Trucks", SAE 2020-01-0882, 14 April 2020, table 3.
// The bus takes the trucks' figure: no measurement of bus drivers was found (ASSUMED). It is below the 1.5 m/s² at which
// standing bus passengers report discomfort (Nguyen et al., Case Studies on Transport Policy, 2019).
// No figure was found for motorcycles or bicycles: they are left to tyre grip.
const G = 9.81;
const side = g => Math.round(100 * g * G) / 100;

export const TURN_SPEED = { model: "side-acceleration-v1",
  side_mps2: { car: side(0.17), bus: side(0.131), heavy_vehicle: side(0.131), articulated_vehicle: side(0.131) } };
