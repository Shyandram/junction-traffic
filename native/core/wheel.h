#pragma once

#include <cstddef>

namespace junction {

inline constexpr double regulated_abs_mode = 2.0;

constexpr std::size_t wheel_input_stride = 13;
constexpr std::size_t wheel_output_stride = 6;

// Each row holds requested force, slip, stiffness, load, peak/slide grip, fault
// scales, brake/ABS flags, body-frame patch velocity, and detached-hub friction.
// Output rows contain two force components, saturation, lock, slide, and body frame.
void solve_wheel_forces(const double* input, double* output, std::size_t count) noexcept;

}  // namespace junction
