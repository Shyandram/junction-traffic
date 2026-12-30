#pragma once

#include <cstddef>

namespace junction {

constexpr std::size_t vehicle_body_state_size = 37;
constexpr std::size_t rigid_body_stride = 8;
constexpr std::size_t suspension_mode_stride = 7;

// The leading 12 values hold mutable body state, followed by forces,
// inertial and suspension parameters, control flags, and model constants.
void integrate_vehicle_body(double* state, bool use_planar_speed = false) noexcept;

// Rows are [x, y, z, yaw, vx, vy, vz, yaw_rate], with pose updated in-place.
void advance_rigid_bodies(double* states, std::size_t count, double seconds) noexcept;

// [value, rate, natural frequency, target coefficients c0/c1/c2, elapsed].
void sample_suspension_modes(double* modes, std::size_t count) noexcept;

}  // namespace junction
