#pragma once

#include <cstddef>

namespace junction {

constexpr std::size_t rollover_state_size = 13;
constexpr std::size_t rollover_settings_size = 10;
constexpr std::size_t rollover_result_size = 3;

// State: center, orientation (wxyz), linear velocity and world angular momentum.
// Settings: inverse mass, body inverse inertia diagonal, half extents, ground height, friction, restitution.
// Result: accumulated ground impulse, greatest penetration before correction, last contact count.
void advance_rollover_body(double* state, const double* settings, std::size_t substeps, double dt, double* report) noexcept;

}  // namespace junction
