#include "world.h"
#include "yyjson.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <iomanip>
#include <iostream>
#include <limits>
#include <memory>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace {

constexpr double gravity = 9.81;
constexpr double step_seconds = 0.002;
constexpr double surface_friction = 0.85;
constexpr double degrees_to_radians = 0.017453292519943295;

double parse_numeric_argument(const char* text, const char* label, bool allow_zero = false) {
    std::size_t chars = 0;
    const std::string input = text;
    const double value = std::stod(input, &chars);
    if (chars != input.size() || !std::isfinite(value) || value < 0 || (!allow_zero && value == 0)) {
        throw std::runtime_error(label);
    }
    return value;
}

double number(yyjson_val* value) {
    if (!yyjson_is_num(value) || !std::isfinite(yyjson_get_num(value))) {
        throw std::runtime_error("Expected a finite Canroad input value");
    }
    return yyjson_get_num(value);
}

double number(yyjson_val* object, const char* key) {
    return number(yyjson_obj_get(object, key));
}

template <std::size_t N>
std::array<double, N> numbers(yyjson_val* row) {
    if (yyjson_arr_size(row) != N) throw std::runtime_error("Invalid Canroad input row length");
    std::array<double, N> values{};
    for (std::size_t i = 0; i < N; ++i) values[i] = number(yyjson_arr_get(row, i));
    return values;
}

template <std::size_t N>
std::vector<std::array<double, N>> samples(yyjson_val* run, const char* key) {
    auto* rows = yyjson_obj_get(yyjson_obj_get(run, key), "samples");
    std::vector<std::array<double, N>> result;
    for (std::size_t i = 0; i < yyjson_arr_size(rows); ++i) {
        auto row = numbers<N>(yyjson_arr_get(rows, i));
        if (!result.empty() && row.front() <= result.back().front()) throw std::runtime_error("Non-increasing Canroad sample time");
        result.push_back(row);
    }
    if (result.size() < 2) throw std::runtime_error("Missing Canroad trace samples");
    return result;
}

// All stations increase rearward from the steer axle. The world uses the
// opposite convention for a lever arm relative to a body's center of mass.
struct Rig {
    double tractor_mass, trailer_mass, trailer_axle_load;
    junction::VehicleAxleLoads tractor_axle_loads;
    double wheelbase, front_arm, rear_arm, tractor_pin, trailer_pin, trailer_axle;
    double trailer_sensor_arm;
    double tractor_length, trailer_length, width, fifth_wheel_height;
    junction::TandemTyres trailer_tandem, drive_tandem;
};

Rig build_rig(yyjson_val* vehicle, double trailer_sensor_fraction, bool separate_trailer_axles = false,
    bool separate_tractor_axles = false) {
    const auto [steer_to_drive, drive_spacing, drive_to_trailer, trailer_spacing] =
        numbers<4>(yyjson_obj_get(vehicle, "consecutive_axle_spacing_m"));
    const auto [steer, drive_front, drive_rear, trailer_front, trailer_rear] = numbers<5>(yyjson_obj_get(
        yyjson_obj_get(yyjson_obj_get(vehicle, "test_conditions"), "loaded"), "static_axle_load_kg_equivalent"));
    const double tractor_mass = number(vehicle, "reported_tractor_normal_operating_mass_kg");
    const double total_mass = steer + drive_front + drive_rear + trailer_front + trailer_rear;
    const double trailer_mass = total_mass - tractor_mass;
    const double trailer_axle_mass = trailer_front + trailer_rear;
    const junction::TandemTyres drive_tandem{drive_spacing, drive_front / (drive_front + drive_rear)};
    const double wheelbase = steer_to_drive + drive_spacing * (separate_tractor_axles ? 1 - drive_tandem.front_load_fraction : 0.5);
    const double pin = steer_to_drive + drive_spacing - number(vehicle, "fifth_wheel_forward_of_rear_drive_axle_m");
    const double trailer_front_station = steer_to_drive + drive_spacing + drive_to_trailer;
    const double trailer_axle_center = trailer_front_station + trailer_spacing / 2;
    const double pin_load = trailer_mass - trailer_axle_mass;
    const double tractor_cg = wheelbase - (steer * wheelbase - pin_load * (wheelbase - pin)) / tractor_mass;
    if (!(tractor_mass > 0 && trailer_axle_mass > 0 && pin_load > 0 && wheelbase > tractor_cg && tractor_cg > 0
        && pin > 0 && trailer_axle_center > pin)) throw std::runtime_error("Canroad axle loads do not yield a supported rig");
    if (!(trailer_sensor_fraction >= 0 && trailer_sensor_fraction <= 1)) {
        throw std::runtime_error("Canroad trailer accelerometer station must be between the kingpin and axle group");
    }
    const double sensor = pin + trailer_sensor_fraction * (trailer_axle_center - pin);
    const junction::TandemTyres tandem{trailer_spacing, trailer_front / trailer_axle_mass};
    const double trailer_axle = separate_trailer_axles ? trailer_front_station + trailer_spacing * (1 - tandem.front_load_fraction) :
        trailer_axle_center;
    const double trailer_cg = pin + (trailer_axle - pin) * trailer_axle_mass / trailer_mass;
    auto* tilt_dimensions = yyjson_obj_get(vehicle, "tilt_table_dimensions");
    return {tractor_mass, trailer_mass, trailer_axle_mass * gravity, {steer * gravity, (drive_front + drive_rear) * gravity},
        wheelbase, tractor_cg, wheelbase - tractor_cg,
        tractor_cg - pin, trailer_cg - pin, trailer_cg - trailer_axle, trailer_cg - sensor,
        number(tilt_dimensions, "tractor_length_m"), number(vehicle, "nominal_semitrailer_length_m"),
        number(vehicle, "nominal_semitrailer_width_m"), number(tilt_dimensions, "fifth_wheel_height_m"), tandem, drive_tandem};
}

double box_inertia(double mass, double length, double width) {
    return mass * (length * length + width * width) / 12;
}

struct TrailerSuspension {
    double track = 1.90, stiffness = 310000, damping = 29000;
};

junction::TrailerRollSpec canroad_suspension(double fifth_wheel_height, const TrailerSuspension& suspension) {
    return {suspension.track, fifth_wheel_height, 18000, suspension.stiffness, suspension.damping,
        0.44, 0.25, std::nullopt};
}

using Body = std::array<double, junction::physics_body_stride>;
enum BodyColumn { PositionX = 1, PositionY, PositionZ, Yaw, VelocityX, VelocityY, VelocityZ, YawRate };

Body body(double x, double speed, double length, double width, double mass, double inertia) {
    return {1, x, 0, 0, 0, speed, 0, 0, 0, length, width, 3.6, 1 / mass, 1 / inertia, 0, -1, 0, surface_friction, 0};
}

junction::PlaneVector longitudinal_point_velocity(const double* pose, double arm) {
    const double tangential_speed = arm * pose[YawRate];
    return {pose[VelocityX] - tangential_speed * std::sin(pose[Yaw]),
        pose[VelocityY] + tangential_speed * std::cos(pose[Yaw])};
}

double steer_at(const std::vector<std::array<double, 2>>& trace, double t) {
    const auto upper = std::upper_bound(trace.begin(), trace.end(), t, [](double time, const auto& sample) {
        return time < sample[0];
    });
    if (upper == trace.begin()) return trace.front()[1];
    if (upper == trace.end()) return trace.back()[1];
    const auto [t0, steer0] = *(upper - 1);
    const auto [t1, steer1] = *upper;
    return steer0 + (steer1 - steer0) * ((t - t0) / (t1 - t0));
}

void replay(yyjson_val* root, const std::array<double, 3>& cornering_stiffness, const TrailerSuspension& suspension,
    bool separate_trailer_axles, bool separate_tractor_axles, const std::optional<junction::RollHitchSpec>& roll_hitch) {
    auto* instrumentation = yyjson_obj_get(root, "instrumentation");
    const double trailer_sensor_fraction = number(yyjson_obj_get(instrumentation, "trailer_lateral_acceleration"),
        "longitudinal_fraction_pin_to_axle_group");
    const auto rig = build_rig(yyjson_obj_get(root, "vehicle"), trailer_sensor_fraction, separate_trailer_axles, separate_tractor_axles);
    auto* runs = yyjson_obj_get(root, "loaded_sinusoidal_steer_runs");
    yyjson_val* run = nullptr;
    for (std::size_t i = 0; i < yyjson_arr_size(runs); ++i) {
        auto* candidate = yyjson_arr_get(runs, i);
        if (number(candidate, "speed_kmh") == 84) run = candidate;
    }
    if (!run) throw std::runtime_error("Missing the 84 km/h Canroad run");
    const auto input = samples<2>(run, "measured_steer_angle_excerpt");
    const auto measured = samples<3>(run, "measured_lateral_acceleration_excerpt");
    const auto measured_roll = yyjson_obj_get(run, "measured_trailer_roll_angle_excerpt")
        ? samples<2>(run, "measured_trailer_roll_angle_excerpt") : std::vector<std::array<double, 2>>{};
    const double start = input.front()[0], end = input.back()[0];
    const double speed = number(run, "speed_kmh") / 3.6;
    const double tractor_inertia = box_inertia(rig.tractor_mass, rig.tractor_length, rig.width);
    const double trailer_inertia = box_inertia(rig.trailer_mass, rig.trailer_length, rig.width);

    junction::PhysicsWorld world;
    world.set_ids({u"tractor", u"trailer"});
    std::array<double, 2 * junction::physics_body_stride> poses{};
    const auto tractor = body(0, speed, rig.tractor_length, rig.width, rig.tractor_mass, tractor_inertia);
    const auto trailer = body(rig.tractor_pin - rig.trailer_pin, speed, rig.trailer_length, rig.width, rig.trailer_mass, trailer_inertia);
    std::copy(tractor.begin(), tractor.end(), poses.begin());
    std::copy(trailer.begin(), trailer.end(), poses.begin() + junction::physics_body_stride);
    world.sync(poses.data());
    world.add_articulation(0, 1, rig.tractor_pin, rig.trailer_pin, rig.trailer_axle, cornering_stiffness[2], false);
    world.set_trailer_roll(1, canroad_suspension(rig.fifth_wheel_height, suspension), rig.trailer_axle_load, {});
    if (separate_trailer_axles) world.set_trailer_tandem_tyres(1, rig.trailer_tandem);
    const double config[6]{};
    world.begin_step(0, surface_friction, false, nullptr, 0, config);

    // Use Junction's rigid-truck tire and suspension preset for the tractor.
    // Rows contain one driven tractor and a trailer with the native trailer tire model.
    std::array<double, 2 * junction::vehicle_input_stride> controls{1,
        rig.tractor_mass, tractor_inertia, rig.front_arm, rig.rear_arm, rig.wheelbase, 2.0, 1.3,
        rig.rear_arm / rig.wheelbase, 0.6, 0.6, 180000, 0.55, 0, 0, 6.8, 0.008,
        cornering_stiffness[0], cornering_stiffness[1],
        2400000, 160000, 25000, 1100000, 90000, 15000};
    controls[34] = controls[35] = surface_friction;
    controls[45] = 1;  // Zero commanded longitudinal acceleration.
    controls[47] = std::numeric_limits<double>::quiet_NaN();  // No steering fault.
    for (int corner = 0; corner < 4; ++corner) controls[49 + 4 * corner] = 1;
    world.sync_vehicles(controls.data());
    world.set_vehicle_static_axle_loads(0, rig.tractor_axle_loads);
    if (separate_tractor_axles) world.set_vehicle_drive_tandem(0, rig.drive_tandem);
    if (roll_hitch) world.set_roll_hitch(0, *roll_hitch);
    std::array<double, 2 * junction::vehicle_output_stride> dynamics{};

    const auto steps = std::lround((end - start) / step_seconds);
    if (steps <= 0 || std::abs(start + steps * step_seconds - end) > 1e-8) {
        throw std::runtime_error("Canroad trace duration must align to the 2 ms physics step");
    }
    std::size_t observed = 0, observed_roll = 0;
    std::cout << std::setprecision(9)
        << "figure_time_s,steer_deg,tractor_ay_mps2,trailer_ay_mps2,trailer_roll_rad,tractor_speed_mps,"
           "hitch_gap_m,tractor_front_load_n,tractor_rear_load_n,trailer_left_load_n,trailer_right_load_n,"
           "tractor_initial_heading_ay_mps2,trailer_sensor_station_ay_mps2,"
           "measured_tractor_ay_mps2,measured_trailer_ay_mps2,measured_trailer_roll_deg";
    if (roll_hitch) {
        std::cout << ",tractor_roll_rad,tractor_hitch_roll_moment_nm";
        if (roll_hitch->free_angle > 0) std::cout << ",roll_hitch_compression_rad,roll_hitch_stored_energy_j";
    }
    std::cout << '\n';
    for (long step = 1; step <= steps; ++step) {
        const double t = start + step * step_seconds;
        controls[41] = steer_at(input, t) * degrees_to_radians;
        world.sync_vehicles(controls.data());
        world.step_world(step_seconds, step_seconds, true);
        const auto before = poses;
        world.read(poses.data());
        world.read_vehicles(dynamics.data());
        std::copy_n(dynamics.begin() + 1, 9, controls.begin() + 25);
        if (step % 5 != 0) continue;
        const auto lateral_acceleration = [&](std::size_t offset, double arm, double heading) {
            const auto start_velocity = longitudinal_point_velocity(before.data() + offset, arm);
            const auto end_velocity = longitudinal_point_velocity(poses.data() + offset, arm);
            return (-std::sin(heading) * (end_velocity.x - start_velocity.x) +
                std::cos(heading) * (end_velocity.y - start_velocity.y)) / step_seconds;
        };
        constexpr auto rear_offset = junction::physics_body_stride;
        const double tractor_heading = (before[Yaw] + poses[Yaw]) / 2;
        const double trailer_heading = (before[rear_offset + Yaw] + poses[rear_offset + Yaw]) / 2;
        const double tractor_ay = lateral_acceleration(0, 0, tractor_heading);
        const double trailer_ay = lateral_acceleration(rear_offset, 0, trailer_heading);
        // The tractor inertial platform starts aligned to the initially straight test path.
        // Its longitudinal mounting station is unspecified, so use the tractor center.
        const double tractor_gyro_ay = lateral_acceleration(0, 0, 0);
        // Use the deck instrument's measured longitudinal station. Its height above the
        // roll axis is unspecified, so this planar comparison omits that roll lever.
        const double trailer_station_ay = lateral_acceleration(rear_offset, rig.trailer_sensor_arm, trailer_heading);
        const auto roll_state = world.trailer_roll_state(1);
        const auto tractor_loads = world.vehicle_axle_loads(0);
        const double actual_speed = std::hypot(poses[VelocityX], poses[VelocityY]);
        const double* rear = poses.data() + junction::physics_body_stride;
        const double pin_x = poses[PositionX] + rig.tractor_pin * std::cos(poses[Yaw]);
        const double pin_y = poses[PositionY] + rig.tractor_pin * std::sin(poses[Yaw]);
        const double gap = std::hypot(pin_x - (rear[PositionX] + rig.trailer_pin * std::cos(rear[Yaw])),
            pin_y - (rear[PositionY] + rig.trailer_pin * std::sin(rear[Yaw])));
        if (!tractor_loads || !roll_state || !std::isfinite(roll_state->angle) || !std::isfinite(actual_speed) ||
            !std::isfinite(tractor_ay) || !std::isfinite(trailer_ay) || !std::isfinite(tractor_gyro_ay) ||
            !std::isfinite(trailer_station_ay) || !std::isfinite(gap)) {
            throw std::runtime_error("Non-finite Canroad replay state");
        }
        const auto [left, right] = roll_state->wheel_loads;
        std::cout << t << ',' << dynamics[1] / degrees_to_radians << ',' << tractor_ay << ',' << trailer_ay << ','
            << roll_state->angle << ',' << actual_speed << ',' << gap << ','
            << tractor_loads->front << ',' << tractor_loads->rear << ',' << left << ',' << right << ','
            << tractor_gyro_ay << ',' << trailer_station_ay << ',';
        if (observed < measured.size() && std::abs(t - measured[observed][0]) < 1e-8) {
            std::cout << measured[observed][1] << ',' << measured[observed][2];
            ++observed;
        } else std::cout << ',';
        std::cout << ',';
        if (observed_roll < measured_roll.size() && std::abs(t - measured_roll[observed_roll][0]) < 1e-8) {
            std::cout << measured_roll[observed_roll++][1];
        }
        if (roll_hitch) {
            const auto tractor_roll = world.tractor_roll_state(0);
            const auto pin = world.articulation_hitch(0);
            if (!tractor_roll || !pin || !pin->roll_moment || !std::isfinite(tractor_roll->angle) || !std::isfinite(*pin->roll_moment)) {
                throw std::runtime_error("Non-finite Canroad fifth-wheel roll moment");
            }
            std::cout << ',' << tractor_roll->angle << ',' << *pin->roll_moment;
            if (const auto& roll = pin->roll_coupling) std::cout << ',' << roll->compression << ',' << roll->stored_energy;
        }
        std::cout << '\n';
    }
    if (observed != measured.size()) throw std::runtime_error("Canroad observations fall outside the 10 ms output grid");
    if (observed_roll != measured_roll.size()) throw std::runtime_error("Canroad roll observations fall outside the 10 ms output grid");
}

std::vector<std::array<double, 5>> static_tilt_samples(yyjson_val* root) {
    auto* table = yyjson_obj_get(yyjson_obj_get(root, "loaded_lateral_stability"), "tilt_table");
    auto measured = samples<5>(table, "axle_group_curve_excerpt");
    if (measured.front()[0] != 0) throw std::runtime_error("Canroad tilt table needs its level axle load");
    return measured;
}

void compare_static_tilt(yyjson_val* root, double effective_cg_height, const TrailerSuspension& suspension) {
    auto* vehicle = yyjson_obj_get(root, "vehicle");
    auto spec = canroad_suspension(number(yyjson_obj_get(vehicle, "tilt_table_dimensions"), "fifth_wheel_height_m"), suspension);
    spec.center_of_mass_height = effective_cg_height;
    const auto measured = static_tilt_samples(root);
    const double weight = (measured.front()[1] + measured.front()[2]) * gravity;
    std::cout << std::setprecision(9)
        << "table_angle_deg,modeled_suspension_angle_deg,modeled_trailer_uphill_n,modeled_trailer_downhill_n,"
           "measured_trailer_uphill_n,measured_trailer_downhill_n,modeled_trailer_wheel_lift\n";
    for (const auto& point : measured) {
        const auto [angle, uphill, downhill, tractor_uphill, tractor_downhill] = point;
        const auto simulated = junction::trailer_static_tilt(spec, weight, angle * degrees_to_radians);
        if (!simulated) throw std::runtime_error("Invalid trailer static tilt inputs");
        std::cout << angle << ',' << simulated->suspension_angle / degrees_to_radians << ','
            << simulated->wheel_loads[0] << ',' << simulated->wheel_loads[1] << ','
            << uphill * gravity << ',' << downhill * gravity << ',' << simulated->wheel_lift << '\n';
    }
}

void compare_articulated_static_tilt(yyjson_val* root, const TrailerSuspension& suspension,
    junction::StaticTiltSupport tractor, double trailer_cg, double hitch_stiffness, double hitch_free_angle) {
    const auto measured = static_tilt_samples(root);
    const auto [level_angle, trailer_left, trailer_right, tractor_left, tractor_right] = measured.front();
    tractor.weight = (tractor_left + tractor_right) * gravity;
    auto* vehicle = yyjson_obj_get(root, "vehicle");
    const auto spec = canroad_suspension(number(yyjson_obj_get(vehicle, "tilt_table_dimensions"), "fifth_wheel_height_m"), suspension);
    const junction::StaticTiltSupport trailer{spec.track, (trailer_left + trailer_right) * gravity,
        spec.axis_height, trailer_cg, spec.stiffness, spec.maximum_angle};
    std::cout << std::setprecision(9)
        << "table_angle_deg,tractor_lean_deg,trailer_lean_deg,tractor_hitch_roll_moment_nm,"
           "modeled_tractor_uphill_n,modeled_tractor_downhill_n,modeled_trailer_uphill_n,modeled_trailer_downhill_n,"
           "measured_tractor_uphill_n,measured_tractor_downhill_n,measured_trailer_uphill_n,measured_trailer_downhill_n,"
           "modeled_tractor_wheel_lift,modeled_trailer_wheel_lift\n";
    for (const auto& [angle, trailer_high, trailer_low, tractor_high, tractor_low] : measured) {
        const auto result = junction::articulated_static_tilt(tractor, trailer, hitch_stiffness, angle * degrees_to_radians, hitch_free_angle);
        if (!result) throw std::runtime_error("Invalid or unstable articulated static tilt inputs");
        const auto& truck = result->tractor;
        const auto& semi = result->trailer;
        std::cout << angle << ',' << truck.suspension_angle / degrees_to_radians << ','
            << semi.suspension_angle / degrees_to_radians << ',' << result->tractor_hitch_moment << ','
            << truck.wheel_loads[0] << ',' << truck.wheel_loads[1] << ','
            << semi.wheel_loads[0] << ',' << semi.wheel_loads[1] << ','
            << tractor_high * gravity << ',' << tractor_low * gravity << ','
            << trailer_high * gravity << ',' << trailer_low * gravity << ','
            << truck.wheel_lift << ',' << semi.wheel_lift << '\n';
    }
}

}  // namespace

int main(int argc, char** argv) {
    const bool custom_track = argc >= 4 && std::string_view{argv[argc - 2]} == "--trailer-track-m";
    const int before_track = argc - (custom_track ? 2 : 0);
    const bool custom_roll = before_track >= 5 && std::string_view{argv[before_track - 3]} == "--roll-suspension";
    const int before_roll = before_track - (custom_roll ? 3 : 0);
    const bool hitch_clearance = before_roll >= 4 && std::string_view{argv[before_roll - 2]} == "--roll-hitch-free-angle-rad";
    const int before_clearance = before_roll - (hitch_clearance ? 2 : 0);
    const bool custom_roll_hitch = before_clearance >= 6 && std::string_view{argv[before_clearance - 4]} == "--roll-hitch";
    bool separate_trailer_axles = false, separate_tractor_axles = false;
    int mode_count = before_clearance - (custom_roll_hitch ? 4 : 0);
    while (mode_count > 2) {
        const std::string_view flag = argv[mode_count - 1];
        if (flag == "--separate-trailer-axles" && !separate_trailer_axles) separate_trailer_axles = true;
        else if (flag == "--separate-tractor-axles" && !separate_tractor_axles) separate_tractor_axles = true;
        else break;
        --mode_count;
    }
    const bool tilt = mode_count == 4 && std::string_view{argv[2]} == "--tilt-cg-m";
    const bool custom_cornering = mode_count == 6 && std::string_view{argv[2]} == "--cornering-n-per-rad";
    const bool coupled_tilt = mode_count == 9 && std::string_view{argv[2]} == "--coupled-tilt";
    if ((mode_count != 2 && !tilt && !custom_cornering && !coupled_tilt) ||
        ((separate_trailer_axles || separate_tractor_axles || custom_roll_hitch) && (tilt || coupled_tilt)) ||
        (hitch_clearance && !custom_roll_hitch && !coupled_tilt)) {
        std::cerr << "Usage: junction_canroad_replay <canroad-45-ft-semi.json> "
                     "[--tilt-cg-m <effective-height> | --cornering-n-per-rad <steer> <drive> <trailer> |\n"
                     " --coupled-tilt <tractor-cg-m> <tractor-axis-m> <tractor-track-m> <tractor-Nm/rad>"
                     " <trailer-cg-m> <hitch-Nm/rad>] "
                     "[--separate-tractor-axles] [--separate-trailer-axles]"
                     " [--roll-hitch <Nm/rad> <Nms/rad> <tractor-axis-m>] [--roll-hitch-free-angle-rad <radians>]"
                     " [--roll-suspension <Nm/rad> <Nms/rad>] [--trailer-track-m <meters>]\n";
        return 2;
    }
    try {
        const std::unique_ptr<yyjson_doc, decltype(&yyjson_doc_free)> doc(yyjson_read_file(argv[1], 0, nullptr, nullptr), yyjson_doc_free);
        if (!doc) throw std::runtime_error("Could not read Canroad fixture");
        auto* root = yyjson_doc_get_root(doc.get());
        TrailerSuspension suspension;
        if (custom_roll) {
            suspension.stiffness = parse_numeric_argument(argv[before_track - 2], "Expected positive roll stiffness");
            suspension.damping = parse_numeric_argument(argv[before_track - 1], "Expected nonnegative roll damping", true);
        }
        if (custom_track) suspension.track = parse_numeric_argument(argv[argc - 1], "Expected a positive trailer track");
        const double free_angle = hitch_clearance ? parse_numeric_argument(argv[before_roll - 1],
            "Expected a nonnegative hitch free roll angle", true) : 0;
        if (free_angle >= std::acos(0.0)) throw std::runtime_error("Expected a hitch free roll angle below pi/2");
        if (tilt) {
            compare_static_tilt(root, parse_numeric_argument(argv[3], "Expected a positive effective CG height"), suspension);
        } else if (coupled_tilt) {
            const double tractor_cg = parse_numeric_argument(argv[3], "Expected a positive tractor CG height");
            const double tractor_axis = parse_numeric_argument(argv[4], "Expected a positive tractor roll-axis height");
            const double tractor_track = parse_numeric_argument(argv[5], "Expected a positive tractor track");
            const double tractor_stiffness = parse_numeric_argument(argv[6], "Expected positive tractor roll stiffness");
            const double trailer_cg = parse_numeric_argument(argv[7], "Expected a positive trailer CG height");
            const double hitch_stiffness = parse_numeric_argument(argv[8], "Expected nonnegative hitch roll stiffness", true);
            compare_articulated_static_tilt(root, suspension,
                {tractor_track, 0, tractor_axis, tractor_cg, tractor_stiffness, 0.44}, trailer_cg, hitch_stiffness, free_angle);
        } else {
            std::array<double, 3> cornering_stiffness{200000, 320000, 400000};
            if (custom_cornering) {
                for (std::size_t i = 0; i < cornering_stiffness.size(); ++i) {
                    cornering_stiffness[i] = parse_numeric_argument(argv[3 + i], "Expected positive axle cornering stiffness");
                }
            }
            std::optional<junction::RollHitchSpec> roll_hitch;
            if (custom_roll_hitch) roll_hitch = junction::RollHitchSpec{
                parse_numeric_argument(argv[before_clearance - 3], "Expected nonnegative hitch roll stiffness", true),
                parse_numeric_argument(argv[before_clearance - 2], "Expected nonnegative hitch roll damping", true),
                parse_numeric_argument(argv[before_clearance - 1], "Expected a nonnegative roll-axis height", true), free_angle};
            replay(root, cornering_stiffness, suspension, separate_trailer_axles, separate_tractor_axles, roll_hitch);
        }
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
