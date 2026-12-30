#include "trailer_roll.h"

#include <cmath>
#include <cstdio>
#include <stdexcept>

namespace {

void close(const char* label, double actual, double expected, double tolerance = 1e-7) {
    if (std::fabs(actual - expected) <= tolerance) return;
    std::fprintf(stderr, "%s: got %.12g, expected %.12g\n", label, actual, expected);
    throw std::runtime_error(label);
}

double support_roll_moment(const junction::StaticTiltSupport& support, const junction::TrailerStaticTilt& result) {
    return support.track * (result.wheel_loads[1] - result.wheel_loads[0]) / 2;
}

double gravity_moment(const junction::StaticTiltSupport& support, double bank, double lean) {
    return support.weight * (support.axis_height * std::sin(bank) +
        (support.center_of_mass_height - support.axis_height) * std::sin(bank + lean));
}

void check_uncoupled(const junction::StaticTiltSupport& support, const junction::TrailerStaticTilt& result, double bank) {
    const junction::TrailerRollSpec legacy{support.track, support.axis_height, 1, support.stiffness, 0,
        support.maximum_angle, 0, std::nullopt, support.center_of_mass_height};
    const auto isolated = junction::trailer_static_tilt(legacy, support.weight, bank).value();
    close("uncoupled lean matches isolated suspension", result.suspension_angle, isolated.suspension_angle);
    close("uncoupled uphill load matches isolated suspension", result.wheel_loads[0], isolated.wheel_loads[0]);
    close("uncoupled downhill load matches isolated suspension", result.wheel_loads[1], isolated.wheel_loads[1]);
    if (result.wheel_lift != isolated.wheel_lift) throw std::runtime_error("uncoupled lift threshold differs");
}

void coupled_roll_equilibrium() {
    constexpr double bank = 0.30, tractor_lean = 0.02, trailer_lean = 0.06;
    constexpr double hitch_stiffness = 100000;
    constexpr double hitch_moment = hitch_stiffness * (trailer_lean - tractor_lean);
    junction::StaticTiltSupport tractor{1.95, 119000, 1.1, 0, 450000, 0.44};
    junction::StaticTiltSupport trailer{2.1, 129492, 1.32, 0, 350000, 0.44};
    tractor.center_of_mass_height = tractor.axis_height +
        (tractor.stiffness * tractor_lean - hitch_moment) / (tractor.weight * std::sin(bank + tractor_lean));
    trailer.center_of_mass_height = trailer.axis_height +
        (trailer.stiffness * trailer_lean + hitch_moment) / (trailer.weight * std::sin(bank + trailer_lean));

    const auto result = junction::articulated_static_tilt(tractor, trailer, hitch_stiffness, bank).value();
    const auto independent = junction::articulated_static_tilt(tractor, trailer, 0, bank).value();
    const auto reverse = junction::articulated_static_tilt(tractor, trailer, hitch_stiffness, -bank).value();
    close("coupled tractor roll", result.tractor.suspension_angle, tractor_lean);
    close("coupled trailer roll", result.trailer.suspension_angle, trailer_lean);
    close("hitch torque on tractor", result.tractor_hitch_moment, hitch_moment);
    close("reverse hitch torque", reverse.tractor_hitch_moment, -hitch_moment);
    close("reverse tractor left load", reverse.tractor.wheel_loads[0], result.tractor.wheel_loads[1]);
    close("reverse trailer left load", reverse.trailer.wheel_loads[0], result.trailer.wheel_loads[1]);
    check_uncoupled(tractor, independent.tractor, bank);
    check_uncoupled(trailer, independent.trailer, bank);

    close("tractor normal load", result.tractor.wheel_loads[0] + result.tractor.wheel_loads[1], tractor.weight * std::cos(bank));
    close("trailer normal load", result.trailer.wheel_loads[0] + result.trailer.wheel_loads[1], trailer.weight * std::cos(bank));
    const double truck_roll_moment = gravity_moment(tractor, bank, tractor_lean);
    const double trailer_roll_moment = gravity_moment(trailer, bank, trailer_lean);
    close("tractor support gains the hitch moment", support_roll_moment(tractor, result.tractor), truck_roll_moment + hitch_moment);
    close("trailer support loses the hitch moment", support_roll_moment(trailer, result.trailer), trailer_roll_moment - hitch_moment);
    close("combined support balances total gravity moment",
        support_roll_moment(tractor, result.tractor) + support_roll_moment(trailer, result.trailer),
        truck_roll_moment + trailer_roll_moment);

    trailer.maximum_angle = 0.035;
    const auto stopped = junction::articulated_static_tilt(tractor, trailer, hitch_stiffness, bank).value();
    close("trailer suspension reaches its stop", stopped.trailer.suspension_angle, trailer.maximum_angle);
    close("stopped suspension transmits the full moment", support_roll_moment(trailer, stopped.trailer),
        gravity_moment(trailer, bank, stopped.trailer.suspension_angle) - stopped.tractor_hitch_moment);
    const auto level = junction::articulated_static_tilt(tractor, trailer, hitch_stiffness, 0).value();
    close("level table has no hitch moment", level.tractor_hitch_moment, 0);
    close("level table has equal trailer loads", level.trailer.wheel_loads[0], trailer.weight / 2);
}

void fifth_wheel_free_roll() {
    constexpr double hitch_stiffness = 180000, bank = 0.30, clearance = 0.015;
    constexpr double tractor_lean = 0.02, trailer_lean = 0.06;
    const junction::RollHitchSpec hitch{hitch_stiffness, 0, 1.05, clearance};
    const double moment = hitch.torque(trailer_lean - tractor_lean, 0);
    junction::StaticTiltSupport tractor{2.0, 119000, 1.05, 0, 450000, 0.44};
    junction::StaticTiltSupport trailer{2.1, 129492, 1.32, 0, 350000, 0.44};
    tractor.center_of_mass_height = tractor.axis_height +
        (tractor.stiffness * tractor_lean - moment) / (tractor.weight * std::sin(bank + tractor_lean));
    trailer.center_of_mass_height = trailer.axis_height +
        (trailer.stiffness * trailer_lean + moment) / (trailer.weight * std::sin(bank + trailer_lean));
    for (const double side : {-1.0, 1.0}) {
        const auto loaded = junction::articulated_static_tilt(tractor, trailer, hitch_stiffness, side * bank, clearance).value();
        close("gapped equilibrium depends on lean beyond clearance", loaded.tractor_hitch_moment, side * moment);
        close("tractor returns the hitch moment to the road", loaded.tractor.suspension_angle, side * tractor_lean);
        close("trailer leans against the contacted side of the hitch", loaded.trailer.suspension_angle, side * trailer_lean);
        const auto free = junction::articulated_static_tilt(tractor, trailer, hitch_stiffness, side * bank, 0.10).value();
        close("no static coupling inside clearance", free.tractor_hitch_moment, 0);
        check_uncoupled(tractor, free.tractor, side * bank);
        check_uncoupled(trailer, free.trailer, side * bank);
    }
    if (junction::articulated_static_tilt(tractor, trailer, hitch_stiffness, bank, -0.01)) {
        throw std::runtime_error("Negative hitch free angle should be invalid");
    }
}

void first_wheel_lift() {
    constexpr junction::StaticTiltSupport tractor{2, 80000, 1, 1, 450000, 0.44};
    constexpr junction::StaticTiltSupport trailer{2, 130000, 1.8, 1.8, 350000, 0.44};
    const double limit = std::atan(trailer.track / (2 * trailer.center_of_mass_height));
    const auto before = junction::articulated_static_tilt(tractor, trailer, 90000, limit - 1e-5).value();
    const auto after = junction::articulated_static_tilt(tractor, trailer, 90000, limit + 1e-5).value();
    if (before.tractor.wheel_lift || before.trailer.wheel_lift || after.tractor.wheel_lift || !after.trailer.wheel_lift) {
        throw std::runtime_error("trailer must reach the support limit before the tractor");
    }
    close("high side is unloaded after lift", after.trailer.wheel_loads[0], 0);
    close("no internal torque without relative lean", after.tractor_hitch_moment, 0);

    auto unstable = trailer;
    unstable.center_of_mass_height = 10;
    if (junction::articulated_static_tilt(tractor, unstable, 1, 0.15) ||
        junction::articulated_static_tilt(tractor, trailer, -1, 0.15)) {
        throw std::runtime_error("unstable suspension and negative coupling must be rejected");
    }
}

}  // namespace

int main() {
    coupled_roll_equilibrium();
    first_wheel_lift();
    fifth_wheel_free_roll();
    std::puts("Articulated static tilt: support balance, hitch transfer, symmetry, free travel, stops, and first wheel lift passed");
}
