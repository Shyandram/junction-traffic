#include "vehicle.h"

#include <array>
#include <cmath>
#include <cstdio>
#include <limits>
#include <optional>
#include <stdexcept>

namespace {

constexpr double dt = 0.002, gravity = 9.81;

std::array<double, 2> step_wreck(double vx, double vy, bool disabled, bool use_planar_speed, std::optional<double> wreck_brake = std::nullopt) {
    std::array<double, junction::vehicle_input_stride> input{
        1, 1500, 2000, 1.1, 1.4, 2.5, 1.6, 0.6, 0.56, 0.6, 0.6, 100000, 0.6, 0, 0,
        0, 0, 75000, 75000,
    };
    input[34] = 1;
    input[35] = 0.8;
    input[46] = disabled ? 1 : 0;
    input[47] = std::numeric_limits<double>::quiet_NaN();
    for (std::size_t i = 0; i < 4; ++i) input[49 + i * 4] = 1;
    junction::VehicleState vehicle;
    vehicle.sync(input.data());
    std::array<double, 8> pose{0, 0, 0, 0, vx, vy, 0, 0};
    // Omitting the fraction exercises the default of VehicleState::step itself.
    if (wreck_brake) vehicle.step(pose.data(), dt, 0, false, use_planar_speed, std::nullopt, *wreck_brake);
    else vehicle.step(pose.data(), dt, 0, false, use_planar_speed);
    return {pose[4], pose[5]};
}

}  // namespace

int main() {
    for (const double longitudinal : {0.0, 0.6}) {
        for (const double lateral : {-25.0, 25.0}) {
            const auto legacy = step_wreck(longitudinal, lateral, true, false);
            const auto planar = step_wreck(longitudinal, lateral, true, true);
            const double old_acceleration = std::hypot(legacy[0] - longitudinal, legacy[1] - lateral) / dt;
            const double acceleration = std::hypot(planar[0] - longitudinal, planar[1] - lateral) / dt;
            if (!(old_acceleration > 10 * gravity && acceleration <= gravity && std::abs(planar[1]) < std::abs(lateral))) {
                throw std::runtime_error("A fast transverse wreck skid must respond to tyre forces without low-speed damping");
            }
            if (step_wreck(longitudinal, lateral, false, true) != step_wreck(longitudinal, lateral, false, false)) {
                throw std::runtime_error("The wreck option must leave ordinary driving unchanged");
            }
        }
    }
    const auto at_rest = step_wreck(0, 0, true, true);
    const auto nearly_still = step_wreck(0, 0.04, true, true);
    if (at_rest != std::array<double, 2>{0, 0} || !(nearly_still[1] > 0 && nearly_still[1] < 0.04) ||
        step_wreck(15, 0, true, true) != step_wreck(15, 0, true, false)) {
        throw std::runtime_error("The wreck option must retain resting and longitudinal braking behavior");
    }
    // The braking fraction of a disabled vehicle is selectable; a free-rolling wreck keeps only drag and rolling resistance.
    const auto braked = step_wreck(20, 0, true, false), default_braked = step_wreck(20, 0, true, false, 0.35),
        rolling = step_wreck(20, 0, true, false, 0), light = step_wreck(20, 0, true, false, 0.1);
    const double braked_deceleration = (20 - braked[0]) / dt, rolling_deceleration = (20 - rolling[0]) / dt,
        light_deceleration = (20 - light[0]) / dt;
    const auto law = [](double fraction) { return fraction * 1.15 * gravity; };
    if (braked != default_braked || std::abs(braked_deceleration - law(0.35)) > 1e-6 ||
        std::abs(light_deceleration - law(0.10)) > 1e-6 || std::abs(rolling_deceleration) > 1e-9 ||
        step_wreck(20, 0, false, false, 0) != step_wreck(20, 0, false, false, 0.35)) {
        throw std::runtime_error("The disabled-vehicle braking fraction must scale straight braking as fraction * 1.15 * g and leave driving unchanged");
    }
    std::printf("Wreck braking: 0.35 -> %.3f m/s^2, 0.10 -> %.3f, free rolling -> %.3f\n", braked_deceleration, light_deceleration, rolling_deceleration);
    std::puts("Wreck skid: transverse tyre bound, rest, straight braking and ordinary driving passed");
}
