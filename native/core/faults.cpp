#include "faults.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>

namespace junction {

std::size_t select_due_vehicle_faults(const double* start_times, std::size_t count, double time, double* output) noexcept {
    std::size_t written = 0;
    for (std::size_t index = 0; index < count; ++index) {
        if (start_times[index] <= time) output[written++] = static_cast<double>(index);
    }
    return written;
}

FailureStopStatus classify_vehicle_failure_stop(double speed, double front, double stop_front, double stopped_seconds,
        double tolerance, double wait_seconds, bool transfer_required, bool may_abandon, bool changing_lanes, bool forced) noexcept {
    if (speed > tolerance) return FailureStopStatus::moving;
    const bool waiting_for_refuge = transfer_required || front < stop_front - tolerance;
    const bool can_abandon = may_abandon && !changing_lanes;
    if (waiting_for_refuge && !forced) {
        if (!can_abandon) return FailureStopStatus::waiting;
        if (stopped_seconds < wait_seconds) return FailureStopStatus::timing;
    }
    return waiting_for_refuge && can_abandon ? FailureStopStatus::abandoned : FailureStopStatus::stopped;
}

void evaluate_vehicle_fault_effects(const double* faults, std::size_t count, std::size_t wheel_count,
    double time, double max_steer, double* effects) noexcept {
    effects[0] = std::numeric_limits<double>::infinity();
    effects[1] = 1;
    effects[2] = 0;
    double* wheels = effects + fault_steer_effect_size;
    for (std::size_t i = 0; i < wheel_count; ++i) {
        double* wheel = wheels + i * fault_wheel_effect_stride;
        std::fill(wheel, wheel + fault_wheel_effect_stride, 1.0);
        wheel[3] = 0;
    }

    for (std::size_t i = 0; i < count; ++i) {
        const double* fault = faults + i * fault_input_stride;
        if (time < fault[2]) continue;
        const double level = fault[3] > 0 ? std::min(1.0, (time - fault[2]) / fault[3]) : 1;
        if (level == 0) continue;
        const double kind = fault[0];
        if (kind == 2) {
            const double cap = fault[5];
            if (!std::isnan(cap)) {
                const double full = std::isnan(max_steer) ? cap : max_steer;
                effects[0] = std::min(effects[0], full + (std::min(full, cap) - full) * level);
            }
            effects[1] = std::min(effects[1], 1 - (1 - fault[4]) * level);
            if (fault[6] != 0) effects[2] = 1;
            continue;
        }
        if (kind != 0 && kind != 1) continue;
        const double targets = fault[1];
        if (!(targets >= 0 && targets <= std::numeric_limits<std::uint32_t>::max())) continue;
        const auto mask = static_cast<std::uint32_t>(targets);
        const double remaining = 1 - (1 - fault[4]) * level;
        for (std::size_t j = 0; j < wheel_count; ++j) {
            if (!(mask & (std::uint32_t{1} << j))) continue;
            double* wheel = wheels + j * fault_wheel_effect_stride;
            if (kind == 0) {
                const double loss = 1 - remaining;
                wheel[0] = std::min(wheel[0], remaining);
                wheel[1] = std::min(wheel[1], 1 - 0.65 * loss);
                wheel[2] = std::min(wheel[2], 1 - 0.25 * loss);
                wheel[3] = std::max(wheel[3], 0.14 * loss * loss);
            } else {
                wheel[4] = std::min(wheel[4], remaining);
            }
        }
    }
}

}  // namespace junction
