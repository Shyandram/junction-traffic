#pragma once

#include <cstddef>

namespace junction {

constexpr std::size_t fault_input_stride = 7;
constexpr std::size_t fault_wheel_effect_stride = 5;
constexpr std::size_t fault_steer_effect_size = 3;
constexpr std::size_t fault_max_wheels = 32;

// Rows: kind (tyre=0, brake=1, steering=2), wheel mask, start, onset, residual pressure/capacity/rate,
// angle cap (NaN if absent), stuck flag. Output: steering [angle, rate, stuck], followed by wheel rows
// [pressure, cornering, grip, rolling resistance, brake]. max_steer is NaN when there is no full-lock reference.
void evaluate_vehicle_fault_effects(const double* faults, std::size_t count, std::size_t wheel_count,
    double time, double max_steer, double* effects) noexcept;

// Published entries use positive infinity. Output indices retain contribution order.
std::size_t select_due_vehicle_faults(const double* start_times, std::size_t count, double time, double* output) noexcept;

enum class FailureStopStatus { moving, waiting, timing, stopped, abandoned };
FailureStopStatus classify_vehicle_failure_stop(double speed, double front, double stop_front, double stopped_seconds,
    double tolerance, double wait_seconds, bool transfer_required, bool may_abandon, bool changing_lanes, bool forced) noexcept;

}  // namespace junction
