#include "vehicle.h"

#include "body.h"
#include "wheel.h"

#include <algorithm>
#include <cmath>
#include <limits>

namespace junction {
namespace {

constexpr double gravity = 9.81;
constexpr double air = 1.225;
constexpr double low_speed = 1.2;
constexpr double relax_length = 0.45;
constexpr double front_roll_share = 0.55;
constexpr double detached_mu = 0.5;

double sign(double x) { return x > 0 ? 1 : x < 0 ? -1 : 0; }

}  // namespace

void VehicleState::sync(const double* row) {
    spec = {row[1], row[2], row[3], row[4], row[5], row[6], row[7], row[8], row[9], row[10], row[11], row[12],
        row[13], row[14], row[15], row[16], row[17], row[18], row[19], row[20], row[21], row[22], row[23], row[24]};
    steer = row[25]; alpha_front = row[26]; alpha_rear = row[27];
    pitch = row[28]; pitch_rate = row[29]; roll = row[30]; roll_rate = row[31]; ax = row[32]; ay = row[33];
    env = {row[34], row[35], row[36], row[37], row[38], row[39]};
    control = {row[40], row[41], row[42], row[43], row[44] != 0, row[45] != 0, row[46] != 0};
    fault_max_steer = row[47];
    for (unsigned i = 0; i < corners.size(); ++i) {
        const auto at = 48 + i * 4;
        corners[i] = {row[at], row[at + 1], row[at + 2] != 0, row[at + 3] != 0};
    }
    stepped = false;
}

void VehicleState::set_faults(const double* rows, std::size_t count) {
    faults.clear();
    starts.clear();
    for (std::size_t i = 0; i < count; ++i, rows += world_fault_stride) {
        faults.insert(faults.end(), rows, rows + fault_input_stride);
        starts.push_back(rows[fault_input_stride] ? std::numeric_limits<double>::infinity() : rows[2]);
    }
}

void VehicleState::add_fault(const std::array<double, fault_input_stride>& fault) {
    faults.insert(faults.end(), fault.begin(), fault.end());
    starts.push_back(fault[2]);
}

void VehicleState::step(double* pose, double dt, double time, bool integrate) {
    const auto& s = spec;
    const double yaw = pose[3], yaw_rate = pose[7];
    const double c = std::cos(yaw), sn = std::sin(yaw);
    const double u = pose[4] * c + pose[5] * sn, v = -pose[4] * sn + pose[5] * c;
    const double abs_u = std::abs(u);
    const unsigned wheel_count = s.lean ? 2 : 4;
    double effects[fault_steer_effect_size + 4 * fault_wheel_effect_stride];
    evaluate_vehicle_fault_effects(faults.data(), starts.size(), wheel_count, time, fault_max_steer, effects);
    const auto [wanted_ax, target, throttle, brake, pedals, has_ax, disabled] = control;
    const double max_steer = std::max(0.0, std::min(s.max_steer, effects[0]));
    if (!effects[2]) {
        const double target_angle = std::clamp(disabled ? steer : target, -max_steer, max_steer);
        const double step = std::max(0.0, s.steer_rate * effects[1] * dt);
        steer += std::clamp(target_angle - steer, -step, step);
        steer = std::clamp(steer, -max_steer, max_steer);
    }

    const double drag = 0.5 * air * s.cda * u * abs_u;
    const double rolling = abs_u > 0.05 ? sign(u) * s.rolling * s.mass * gravity : 0;
    const double grade = s.mass * gravity * std::sin(env.grade);
    double demand, reverse_brake = 0;
    if (disabled || pedals) {
        const double drive = (disabled ? 0 : throttle) * std::min(s.power / std::max(abs_u, 3.0), s.mass * gravity * 0.9);
        const double braking_force = (disabled ? 0.35 : brake) * s.mass * gravity * 1.15;
        if (u < -0.05 && braking_force > 0) {
            reverse_brake = braking_force;
            demand = drive;
        } else {
            demand = drive - sign(u == 0 ? 1 : u) * braking_force * (abs_u > 0.05 ? 1 : 0);
            if (abs_u <= 0.05 && braking_force > 0) demand = std::max(0.0, demand - braking_force);
        }
    } else {
        demand = s.mass * wanted_ax + drag + rolling + grade;
        if (wanted_ax > 0) demand = std::min(demand, s.power / std::max(abs_u, 3.0) + drag + rolling + std::max(0.0, grade));
    }
    const bool braking = demand < 0 || reverse_brake > 0;
    const bool holding = abs_u < 0.15 && (braking || demand == 0) &&
        (disabled ? -0.35 : has_ax ? wanted_ax : -brake) <= 0;

    const double weight = s.mass * gravity * std::cos(env.grade);
    const double transfer = s.mass * ax * s.cg_height / s.wheelbase;
    const double fz_front = std::max(0.05 * weight, weight * s.front - transfer);
    const double fz_rear = std::max(0.05 * weight, weight * (1 - s.front) + transfer);
    const double fx_front = demand >= 0 ? (s.drive_front ? demand : 0) : demand * s.brake_front;
    const double fx_rear = demand >= 0 ? (s.drive_front ? 0 : demand) : demand * (1 - s.brake_front);

    const double speed = std::hypot(u, v), u_sign = u < 0 ? -1 : 1, u_safe = std::max(abs_u, low_speed);
    const double relax = std::min(1.0, std::max(speed, 0.5) * dt / relax_length);
    const double target_front = std::atan2(v + s.a * yaw_rate, u_safe) - steer * u_sign;
    const double target_rear = std::atan2(v - s.b * yaw_rate, u_safe);
    alpha_front += (target_front - alpha_front) * relax;
    alpha_rear += (target_rear - alpha_rear) * relax;

    const double roll_transfer = s.lean ? 0 : 2 * s.mass * ay * s.cg_height / std::max(0.3, s.track);
    const double floor = 0.02 * weight;
    const double half_track = s.lean ? 0 : s.track / 2;
    const double cs = std::cos(steer), ss = std::sin(steer);
    double fx = -drag - rolling - grade, fy = 0, mz = 0;
    if (env.wind) {
        const double dx = -std::cos(env.wind_from) * env.wind - pose[4];
        const double dy = -std::sin(env.wind_from) * env.wind - pose[5];
        const double rx = dx * c + dy * sn, ry = -dx * sn + dy * c;
        const double beta = std::atan2(ry, std::abs(rx) + 1e-6);
        const double side_area = pose[8] * pose[10] * 0.85;
        fy = 0.5 * air * side_area * (1.1 * std::sin(beta)) * (rx * rx + ry * ry);
        mz = fy * pose[8] * 0.12;
    }
    double saturation = 0;
    bool sliding = false, locked = false;
    for (unsigned i = 0; i < wheel_count; ++i) {
        const bool front = i < (s.lean ? 1u : 2u), left = i % 2 == 0;
        const double axle_load = front ? fz_front : fz_rear;
        const double limit = std::max(0.0, axle_load / 2 - floor);
        const double shift = std::clamp(roll_transfer * (front ? front_roll_share : 1 - front_roll_share) / 2, -limit, limit);
        const double left_load = axle_load / 2 - shift, right_load = axle_load / 2 + shift;
        const double fz = s.lean ? axle_load : left ? left_load : right_load;
        const double share = fz / std::max(1e-9, s.lean ? axle_load : left_load + right_load);
        const auto& corner = corners[i];
        const auto* effect = effects + fault_steer_effect_size + i * fault_wheel_effect_stride;
        const double axle_fx = front ? fx_front : fx_rear;
        const double axle_brake = axle_fx < 0 ? axle_fx : reverse_brake * (front ? s.brake_front : 1 - s.brake_front);
        const double side = s.lean ? 1 : 0.5;
        const double applied_brake = axle_brake * side * effect[4];
        const double px = front ? s.a : -s.b, py = s.lean || left ? half_track : -half_track;
        const double alpha = front ? alpha_front : alpha_rear;
        const double angle = corner.detached ? 0 : (front ? steer : 0) + corner.toe;
        const double input[]{std::max(0.0, axle_fx) * side + applied_brake, alpha - corner.toe * u_sign,
            (front ? s.cornering_front : s.cornering_rear) * share, fz, env.peak, env.slide,
            effect[2], effect[1] * corner.cornering_scale, double(applied_brake != 0), env.abs_mode,
            u - py * yaw_rate, v + px * yaw_rate, corner.detached ? detached_mu : 0};
        double tyre[wheel_output_stride];
        solve_wheel_forces(input, tyre, 1);
        const double tyre_drag = !corner.detached && effect[3] && abs_u > 0.05 ? -sign(u) * effect[3] * fz : 0;
        const double wx = corner.detached ? tyre[0] : tyre[0] + tyre_drag, wy = tyre[1];
        double bx = wx, by = wy;
        if (angle != 0 && !tyre[5]) {
            const double ca = angle == steer ? cs : std::cos(angle), sa = angle == steer ? ss : std::sin(angle);
            bx = wx * ca - wy * sa;
            by = wx * sa + wy * ca;
        }
        fx += bx;
        fy += by;
        mz += px * by - py * bx;
        saturation = std::max(saturation, tyre[2]);
        locked = locked || tyre[3];
        sliding = sliding || tyre[4];
        const double wheel[]{fz, wx, wy, bx, by, alpha, effect[0], effect[4], tyre[2], tyre[3], tyre[4],
            corner.toe, corner.present ? (corner.detached ? 2.0 : 1.0) : 0};
        std::copy(std::begin(wheel), std::end(wheel), output.begin() + 16 + i * vehicle_wheel_stride);
    }

    double body[vehicle_body_state_size]{pose[0], pose[1], yaw, yaw_rate, pitch, pitch_rate, roll, roll_rate, ax, ay, pose[4], pose[5],
        u, v, fx, fy, mz, s.mass, s.inertia, dt, c, sn, std::tan(steer), s.wheelbase,
        s.pitch_stiffness, s.pitch_damping, s.pitch_inertia, s.roll_stiffness, s.roll_damping, s.roll_inertia, s.cg_height,
        double(holding), double(braking), s.lean, double(integrate), low_speed * 2, gravity};
    integrate_vehicle_body(body);
    pose[0] = body[0]; pose[1] = body[1]; pose[3] = body[2]; pose[7] = body[3];
    pitch = body[4]; pitch_rate = body[5]; roll = body[6]; roll_rate = body[7]; ax = body[8]; ay = body[9];
    pose[4] = body[10]; pose[5] = body[11];
    const double skid = speed > 3 && (sliding || saturation > 0.97) ?
        std::min(1.0, (sliding ? 0.6 : 0.3) + speed / 40) : 0;
    const double result[]{double(wheel_count), steer, alpha_front, alpha_rear, pitch, pitch_rate, roll, roll_rate, ax, ay,
        saturation, double(sliding), double(locked), env.peak, fz_front / (fz_front + fz_rear), skid};
    std::copy(std::begin(result), std::end(result), output.begin());
    stepped = true;
}

}  // namespace junction
