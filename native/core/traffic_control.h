#pragma once

#include <cstddef>

namespace junction {

constexpr std::size_t all_way_candidate_stride = 7;

// Rows contain stop time, approach heading, rolling/emergency flags and
// the identifier's range in a shared UTF-16 code-unit array.
void select_all_way_heads(const double* candidates, const double* group_sizes,
    std::size_t group_count, const double* identities, double heading_tolerance, double* output) noexcept;

constexpr std::size_t unsignalized_candidate_stride = 10;

// Each row references its identifier and blocker ranges. The result is one
// selected row per group, or -1 when priority or alternation leaves it waiting.
void select_unsignalized_releases(const double* candidates, std::size_t row_count,
    const double* group_modes, std::size_t group_count, const double* identities,
    const double* blockers, double* output);

constexpr std::size_t single_lane_input_stride = 15;
constexpr std::size_t single_lane_output_stride = 4;

void plan_single_lane_sections(const double* rows, std::size_t count, double tick, double* output) noexcept;

constexpr std::size_t zipper_observation_stride = 7;
constexpr std::size_t zipper_forecast_stride = 3;

// Observations contain group, kind (cleared rear, clearing owner, ready claim), approach,
// distance or time, request tick and ID range. Each group yields [winner row, clearance, downstream row].
void plan_zipper_merges(const double* observations, std::size_t count, const double* prefer_rival,
    std::size_t groups, const double* identities, double* output) noexcept;

constexpr std::size_t path_candidate_stride = 11;
constexpr std::size_t path_decision_stride = 4;

// [group, side, owner (-1 if free), entry/exit gap, speed, cruise, acceleration, entry/exit ETA, status].
// Status 0 is outside lookahead, 1 is held by the other side, 2 needs a downstream clearance check.
void prepare_path_conflict_forecast(double* candidates, std::size_t count, double lookahead) noexcept;

// The caller changes status 2 to 3 (blocked) or 4 (ready). Result: [demand mask, preferred side, best rows 0/1].
void select_path_conflict_entries(const double* candidates, std::size_t count,
    std::size_t groups, double dt, double* output) noexcept;

constexpr std::size_t priority_transition_stride = 4;
constexpr std::size_t priority_vehicle_stride = 6;
constexpr std::size_t priority_approach_stride = 5;

// Transitions: [entry, direct lookahead, roundabout lookahead, circulating source/target bits].
// Vehicles: [transition start/count, front station, speed, cruise, acceleration].
// Output: [vehicle index, local transition index, distance, ETA, record/continue/via-roundabout bits].
// Returns the required row count, which may exceed capacity.
std::size_t predict_priority_approaches(const double* transitions, const double* vehicles, std::size_t count,
    double roundabout_distance, double tolerance, double* output, std::size_t capacity) noexcept;

}  // namespace junction
