#pragma once

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace junction {

constexpr std::size_t filtering_config_size = 19;
constexpr std::size_t filtering_result_size = 5;

// v10 (motorcycle lateral default): leader-class codes of the occupancy `car_column` and the mask of the codes a zone accepts as a leader to pass.
// The occupancy rows carry the code (0 none, 1 car, 2 motorcycle, 3 bus/heavy/articulated, 4 bicycle) in `car_column`; a JS-written row is 0 or 1, which stays valid.
constexpr std::uint32_t leader_car = 1u << 1, leader_motorcycle = 1u << 2, leader_heavy = 1u << 3, leader_bicycle = 1u << 4;
constexpr std::uint32_t leader_any_vehicle = leader_car | leader_motorcycle | leader_heavy | leader_bicycle;

// A derived zone ends where the lane stops being straight or loses its neighbour. Its end holds a rider until it is back in the
// centre, which two riders held there side by side can never both be: this row is such a partner (a standing motorcycle on the
// centre side, itself off centre).
inline bool held_partner(double code, double speed, double lateral_min, double lateral_max, double offset) noexcept {
    const double centre = (lateral_min + lateral_max) / 2;
    return code == 2 && speed <= 0.05 && std::abs(centre) > 1e-8 && (offset < 0 ? -1 : 1) * (centre - offset) < 0;
}

struct FilteringInput {
    double lane_width, side, start, end, return_margin, edge_clearance, lateral_clearance,
        longitudinal_clearance, max_lateral_speed, max_speed, lookahead, speed_advantage;
    double station, length, width, speed, cruise, offset, dt;
    // v10 additions (the 19 values above are the Node binding's config and stay unchanged; the defaults reproduce the old behaviour).
    bool derived = false;   // the zone came from moto_lateral derivation, not from a hand-written `filtering` block
    bool open_end = false;  // the zone runs to the stop line: no return margin and no end gate (design D4)
    std::uint32_t leader_mask = leader_car;  // vehicle classes that count as a leader to pass (design D1); hand-written zones keep cars only
};

void choose_motorcycle_filtering(const FilteringInput& input, const double* occupants, std::size_t count,
    double owner, double tracked, const std::vector<std::u16string>& labels, double* output) noexcept;

}  // namespace junction
