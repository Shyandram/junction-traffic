#pragma once

#include "faults.h"

#include <array>
#include <optional>
#include <vector>

namespace junction {

constexpr std::size_t vehicle_input_stride = 64;
constexpr std::size_t vehicle_wheel_stride = 13;
constexpr std::size_t vehicle_wheel_output_offset = 16;
constexpr std::size_t vehicle_output_stride = vehicle_wheel_output_offset + 4 * vehicle_wheel_stride;
constexpr std::size_t world_fault_stride = fault_input_stride + 1;

struct VehicleAxleLoads {
    double front, rear;
    bool valid() const noexcept;
};

struct TandemTyres {
    double spacing, front_load_fraction;
    // The single-axle reference is the static load centroid. Positive is forward.
    std::array<double, 2> stations(double axle) const noexcept {
        return {axle + spacing * (1 - front_load_fraction), axle - spacing * front_load_fraction};
    }
    bool valid(double axle, double rear_limit, double front_limit) const noexcept;
};

struct DriveAxle {
    double station, load, slip;
};
using DriveAxles = std::array<DriveAxle, 2>;

struct VehicleSuspensionReaction {
    double heave_force, pitch_moment;  // Relative to static equilibrium, up and nose-up are positive.
};

struct VehicleAxleSuspension {
    struct Travel { double compression, extension; };
    double front_stiffness, rear_stiffness, front_damping, rear_damping;
    std::optional<double> anti_roll_front_share = std::nullopt;
    std::optional<std::array<Travel, 2>> travel_limits = std::nullopt;
};

struct VehicleTyreCompliance {
    double stiffness, damping, max_compression;
};

struct VehicleHeave {
    double displacement = 0, rate = 0;
};

using UnsprungWheelState = std::array<VehicleHeave, 4>;

struct WheelRoadSupportState {
    bool airborne = false;
    std::optional<double> first_liftoff_s, first_touchdown_s, last_transition_s;
    std::optional<double> normal_force;
    unsigned liftoffs = 0, touchdowns = 0;
};

using WheelRoadSupportHistory = std::array<WheelRoadSupportState, 4>;

struct VehicleWheelSpinSpec {
    double inertia, longitudinal_stiffness;
};

struct VehicleWheelSpinState {
    double angle = 0, rate = 0;
};

using WheelSpinStates = std::array<VehicleWheelSpinState, 4>;

struct VehicleWheelSpin {
    VehicleWheelSpinSpec spec;
    double radius;
    WheelSpinStates wheels{};
};

struct VehicleState {
    struct Spec {
        double mass, inertia, a, b, wheelbase, track, cg_height, front, max_steer, steer_rate;
        double power, brake_front, drive_front, lean, cda, rolling, cornering_front, cornering_rear;
        double pitch_stiffness, pitch_damping, pitch_inertia, roll_stiffness, roll_damping, roll_inertia;
    } spec{};
    struct Environment {
        double peak, slide, grade, wind, wind_from, abs_mode;
    } env{};
    struct Control {
        double ax, steer, throttle, brake;
        bool pedals, has_ax, disabled;
    } control{};
    struct Corner {
        double toe = 0, cornering_scale = 1;
        bool detached = false, present = false;
    };
    std::array<Corner, 4> corners{};
    double steer = 0, alpha_front = 0, alpha_rear = 0;
    double pitch = 0, pitch_rate = 0, roll = 0, roll_rate = 0, ax = 0, ay = 0;
    double fault_max_steer = 0;
    std::vector<double> faults, starts;
    std::array<double, vehicle_output_stride> output{};
    bool stepped = false;
    std::optional<VehicleAxleLoads> static_axle_loads;
    struct DriveTandem {
        TandemTyres tyres;
        std::array<double, 2> slip{};
    };
    std::optional<DriveTandem> drive_tandem;
    std::optional<double> hitch_roll_axis_height;
    std::optional<VehicleAxleSuspension> axle_suspension;
    VehicleHeave heave;
    double mass_center_x = 0, mass_center_y = 0;
    double wheel_assembly_mass = 0;
    bool four_corner_road_support = false;
    std::optional<UnsprungWheelState> unsprung_wheels;
    std::optional<WheelRoadSupportHistory> road_support_history;
    std::optional<VehicleTyreCompliance> tyre_compliance;
    std::optional<VehicleWheelSpin> wheel_spin;

    bool has_corner_suspension() const noexcept;
    std::optional<DriveAxles> drive_axles() const noexcept;
    void advance_hitch_roll(double dt, double lateral_acceleration) noexcept;
    double sprung_mass() const noexcept;
    bool uses_wheel_constraints() const noexcept;
    double next_wheel_boundary() const noexcept;
    double static_tyre_compression(unsigned corner) const noexcept;
    double tyre_compression(unsigned corner) const noexcept;
    double wheel_stop_height(unsigned corner) const noexcept;
    double suspension_travel(unsigned corner) const noexcept;
    void advance_unsprung_wheels(double dt, std::optional<double> step_start_s = std::nullopt) noexcept;
    void initialize_wheel_spin(double u, double v, double yaw_rate) noexcept;
    VehicleHeave unloaded_corner_travel(unsigned corner) const noexcept;
    double corner_suspension_potential() const noexcept;
    std::array<double, 4> kick_corner_suspension(double dt, double pitch_moment, double roll_moment) noexcept;
    std::array<double, 4> kick_unsprung_suspension(double dt, double pitch_moment, double roll_moment) noexcept;
    void kick_axle_suspension(double dt, double pitch_moment) noexcept;

    void sync(const double* row);
    void set_faults(const double* rows, std::size_t count);
    void add_fault(const std::array<double, fault_input_stride>& fault);
    // wreck_brake is the fraction of m*g*1.15 applied as braking once a vehicle is disabled.
    void step(double* pose, double dt, double time, bool integrate, bool wreck_planar_speed = false,
        std::optional<VehicleSuspensionReaction> suspension_reaction = std::nullopt, double wreck_brake = 0.35);
    VehicleAxleLoads axle_loads() const noexcept;
};

}  // namespace junction
