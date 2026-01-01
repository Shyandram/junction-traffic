#pragma once

#include <cstddef>
#include <string>
#include <vector>

namespace junction {

constexpr std::size_t filtering_config_size = 19;
constexpr std::size_t filtering_result_size = 5;

struct FilteringInput {
    double lane_width, side, start, end, return_margin, edge_clearance, lateral_clearance,
        longitudinal_clearance, max_lateral_speed, max_speed, lookahead, speed_advantage;
    double station, length, width, speed, cruise, offset, dt;
};

void choose_motorcycle_filtering(const FilteringInput& input, const double* occupants, std::size_t count,
    double owner, double tracked, const std::vector<std::u16string>& labels, double* output) noexcept;

}  // namespace junction
