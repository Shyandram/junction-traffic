#pragma once

#include "faults.h"

#include <array>
#include <vector>

namespace junction {

constexpr std::size_t vehicle_input_stride = 64;
constexpr std::size_t vehicle_wheel_stride = 13;
constexpr std::size_t vehicle_output_stride = 16 + 4 * vehicle_wheel_stride;
constexpr std::size_t world_fault_stride = fault_input_stride + 1;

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

    void sync(const double* row);
    void set_faults(const double* rows, std::size_t count);
    void add_fault(const std::array<double, fault_input_stride>& fault);
    void step(double* pose, double dt, double time, bool integrate);
};

}  // namespace junction
