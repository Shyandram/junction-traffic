#pragma once

#include <algorithm>

namespace junction::world::behaviour {

// v0.9 T12 (D15): the planning deceleration of a vehicle, the single place that reads the per-vehicle comfort trait.
//   comfort_decel_mps2  the drawn trait (closed_loop.behaviour_set); <= 0 means "no trait drawn"
//   capability_braking  the vehicle's braking capability this step, already multiplied by grip (D14: max_decel_mps2 * grip)
//   grip                the grip of this step
// The trait is capped when it is READ, not when it is drawn (T12 decision, see docs/superpowers/research/2026-12-09-v09-wiring.md): the cap is
// capability x grip and grip changes with the weather from step to step, and a draw-time cap would make the comfort draw depend on the
// max-deceleration draw and pile mass on the cap. This is the form of research/corridor-world.mjs preferredBrakingOf. Without a trait the planning
// deceleration is the capability (C-02), the value before D15, so absent and neutral sets stay byte-identical.
inline double preferred_braking(double capability_braking, double comfort_decel_mps2, double grip) noexcept {
    return comfort_decel_mps2 > 0 ? std::min(capability_braking, comfort_decel_mps2 * grip) : capability_braking;
}

}  // namespace junction::world::behaviour
