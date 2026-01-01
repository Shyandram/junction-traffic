#pragma once

#include <cstddef>

namespace junction {

// Span: x/y/z, direction x/y/z, part offset, span offset, span end, yaw, pitch.
constexpr std::size_t return_span_stride = 11;
constexpr std::size_t return_point_stride = 2;
constexpr std::size_t return_station_stride = 4;
constexpr std::size_t return_fit_size = 16;
constexpr std::size_t return_footprint_stride = 9;

enum class ReturnFit { outside, unaligned, aligned, check_reference };

// Points are in XY. Output rows are [station, distance, lateral, yaw]. Ties keep the first span.
void project_return_stations(const double* spans, std::size_t span_count, const double* points,
    std::size_t point_count, double* output) noexcept;

// Runtime fit for a lane-local receipt. The fit packet contains station, lane/vehicle lengths, actor position,
// yaw/pitch/roll, velocity, yaw rate, and the position/angle/stationary tolerances.
ReturnFit check_return_geometry(const double* spans, std::size_t span_count, const double* fit) noexcept;

// Footprints store centre x/y, forward unit vector x/y, half-length, half-width, radius, base and top.
// Return count when no obstacle overlaps the placement.
std::size_t find_physics_overlap(const double* placement, const double* obstacles, std::size_t count) noexcept;

}  // namespace junction
