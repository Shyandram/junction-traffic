#pragma once

#include <cstddef>
#include <vector>

namespace junction {

constexpr std::size_t roadside_span_stride = 9;
constexpr std::size_t roadside_segment_stride = 7;
constexpr std::size_t roadside_box_stride = 8;
constexpr std::size_t roadside_projection_stride = 6;

struct RoadsideProjection {
    std::size_t segment, box;
    double from, until, min_lateral, max_lateral;
};

// Segment rows refer to ranges of compiled spans. Results are in segment, box, then span order.
std::vector<RoadsideProjection> project_roadside_occupancy(const double* spans, const double* segments,
    std::size_t segment_count, const double* boxes, std::size_t box_count);

}  // namespace junction
