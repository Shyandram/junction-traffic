#pragma once

#include "damage.h"

namespace junction {

constexpr std::size_t structural_part_count = 12;
constexpr std::size_t structural_corner_stride = 3;
constexpr std::size_t structural_component_size = structural_part_count + 4 * structural_corner_stride;

struct StructuralComponentInput {
    double length, width, front_axle, rear_axle, track;
    bool lean;
};

// Residual function for the 12 fixed parts, then wheel rows (crush, suspension, detach).
// Rows follow the JS wheelPositions order; a two-wheeler writes only its first two rows.
void assess_structural_components(const std::array<CrushFace, crush_face_count>& faces,
    const StructuralComponentInput& input, double* output) noexcept;

constexpr std::size_t wheel_split_size = 14;

// In: position, velocity, yaw rate, cos/sin yaw, local wheel coordinates, chassis mass and inertia,
// wheel mass, diameter and width. Out: chassis mass, inertia, velocity, center; wheel position, velocity and inertia.
void split_detached_wheel(double* state) noexcept;

constexpr std::size_t loose_wheel_stride = 6;

// Row: world vx, vy, yaw rate, cos/sin yaw, surface sliding coefficient. The first three fields are updated.
void advance_loose_wheels(double* states, std::size_t count, double seconds, double gravity) noexcept;

}  // namespace junction
