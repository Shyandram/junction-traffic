#include "vehicle.h"
#include "trailer_roll.h"

#include <array>
#include <cmath>
#include <cstdio>
#include <limits>
#include <stdexcept>

namespace {

constexpr double mass = 10000, gravity = 9.81, friction = 0.6;
constexpr double front_fraction = 0.4, step_seconds = 0.002;
constexpr double wheelbase = 4, cg_height = 1.2;
constexpr junction::VehicleAxleLoads measured{50000, 90000};
using VehicleRow = std::array<double, junction::vehicle_input_stride>;

void check(const char* label, double actual, double expected) {
    if (std::abs(actual - expected) <= 1e-8) return;
    std::fprintf(stderr, "%s: got %.12g, expected %.12g\n", label, actual, expected);
    throw std::runtime_error("Tractor axle load check failed");
}

VehicleRow tractor_input() {
    VehicleRow input{1, mass, 28000, 2.4, 1.6, wheelbase, 2, cg_height, front_fraction,
        0.6, 0.6, 1e7, 0.55, 0, 0, 0, 0, 200000, 320000};
    input[34] = input[35] = friction;
    input[40] = 8;
    input[45] = 1;
    input[47] = std::numeric_limits<double>::quiet_NaN();
    for (std::size_t i = 0; i < 4; ++i) input[49 + 4 * i] = 1;
    return input;
}

double run(junction::VehicleState& tractor, const VehicleRow& input,
    std::optional<junction::VehicleSuspensionReaction> reaction = std::nullopt) {
    tractor.sync(input.data());
    std::array<double, 8> pose{0, 0, 0, 0, 15, 0, 0, 0};
    tractor.step(pose.data(), step_seconds, 0, false, false, reaction);
    return (pose[4] - 15) / step_seconds;
}

void check_loads(const junction::VehicleState& tractor, double front, double rear) {
    const auto actual = tractor.axle_loads();
    check("steer axle load", actual.front, front);
    check("drive axle load", actual.rear, rear);
}

void check_suspension_load_reactions() {
    auto input = tractor_input();
    junction::VehicleState tractor;
    tractor.static_axle_loads = measured;
    junction::VerticalHitchSpec spec{280000, 10000, 420000, 35000, 510000, 55000, 23500};
    const junction::TractorSuspensionState pose{-0.02, -0.12, 0.07, -0.1};
    junction::VerticalHitch legacy(spec, mass, -2, pose);
    if (legacy.axle_load_reaction()) throw std::runtime_error("Suspension loads are opt-in");

    spec.tractor_suspension_axle_loads = true;
    junction::VerticalHitch hitch(spec, mass, -2, pose);
    hitch.set_road_reference(0.05, 0.10, 0.20);
    const auto reaction = hitch.axle_load_reaction().value();
    check("upward spring and damper reaction", reaction.heave_force, 12600);
    check("pitch reaction uses road-relative pitch", reaction.pitch_moment, -4700);
    check("rear drive grip follows the suspension load", run(tractor, input, reaction), friction * 98735 / mass);
    check_loads(tractor, 53865, 98735);
    check("the axle increments reproduce the pitch moment",
        2.4 * (tractor.axle_loads().front - measured.front) - 1.6 * (tractor.axle_loads().rear - measured.rear), -4700);

    input[36] = 0.20;
    input[32] = 2;
    run(tractor, input, reaction);
    const double transfer = mass * input[32] * cg_height / wheelbase;
    check_loads(tractor, 53865 * std::cos(input[36]) - transfer, 98735 * std::cos(input[36]) + transfer);

    input = tractor_input();
    hitch.state = {};
    hitch.set_road_reference(0, 0, 0);
    hitch.state.pitch = -1;
    check("pitch unloads the rear drive axle", run(tractor, input, hitch.axle_load_reaction()), 0);
    check_loads(tractor, measured.front + measured.rear, 0);
    hitch.state.heave = 0.4;
    check("an unloaded tractor cannot apply drive force", run(tractor, input, hitch.axle_load_reaction()), 0);
    check_loads(tractor, 0, 0);
}

}  // namespace

int main() {
    using junction::VehicleAxleLoads;
    if (!measured.valid() || VehicleAxleLoads{0, 1}.valid() ||
        VehicleAxleLoads{std::numeric_limits<double>::max(), std::numeric_limits<double>::max()}.valid()) {
        throw std::runtime_error("Expected positive axle loads with a finite sum");
    }
    auto input = tractor_input();
    junction::VehicleState tractor;
    const double legacy_front = mass * gravity * front_fraction;
    const double legacy_rear = mass * gravity * (1 - front_fraction);
    check("legacy drive grip", run(tractor, input), friction * legacy_rear / mass);
    check_loads(tractor, legacy_front, legacy_rear);

    tractor.static_axle_loads = measured;
    check("measured drive grip retains the tractor inertial mass", run(tractor, input), friction * measured.rear / mass);
    check_loads(tractor, measured.front, measured.rear);

    input[32] = 2;
    run(tractor, input);
    const double transfer = mass * input[32] * cg_height / wheelbase;
    check_loads(tractor, measured.front - transfer, measured.rear + transfer);

    input[13] = 1;  // Drive the front axle for the loss-of-support check.
    input[32] = 30;
    check("an unloaded drive axle applies no traction", run(tractor, input), 0);
    check_loads(tractor, 0, measured.front + measured.rear);

    input = tractor_input();
    tractor.static_axle_loads.reset();
    check("clearing the reference loads restores legacy drive grip", run(tractor, input), friction * legacy_rear / mass);
    check_loads(tractor, legacy_front, legacy_rear);
    check_suspension_load_reactions();
    std::puts("Tractor axle loads: legacy grip, measured grip, load transfer and axle unloading passed");
}
