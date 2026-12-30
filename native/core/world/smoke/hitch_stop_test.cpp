#include "world.h"
#include "articulation_contact.h"
#include "spatial_vector.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <stdexcept>

namespace {

void check(const char* label, double value, double expected) {
    if (std::abs(value - expected) <= 1e-8 * std::max(1.0, std::abs(expected))) return;
    std::fprintf(stderr, "%s: got %.12g, expected %.12g\n", label, value, expected);
    throw std::runtime_error("Hitch stop verification failed");
}

void directional_road_support() {
    constexpr double dt = 1e-7;
    const junction::ArticulationRoadStrip road{{0, 0}, {1, 0}, 0.035, true, {{-20, -2}, {0, 0}, {20, -4}}};
    const junction::PlaneVector arm{2, 0.75};
    for (double yaw_rate : {-1.5, 1.5}) {
        auto body = junction::SweepBody{-2, 0, 0, 0, 0.5, -0.4, 0, yaw_rate, 6, 2.4, 3.4, false, nullptr, 0};
        const auto support = road.support(body, arm);
        const double grade = yaw_rate > 0 ? 0.1 : -0.2;
        check("contact follows the side chosen by the moving axle, including yaw", support.gradient.x, grade);
        check("contact elevation is independent of departing grade", support.height, 0.035 * arm.y);
        const double speed = support.gradient.x * body.vx + support.gradient.y * body.vy + support.yaw_arm * yaw_rate;
        body.x += dt * body.vx;
        body.y += dt * body.vy;
        const double c = std::cos(dt * yaw_rate), s = std::sin(dt * yaw_rate);
        const auto next = road.support(body, {c * arm.x - s * arm.y, s * arm.x + c * arm.y});
        if (std::abs((next.height - support.height) / dt - speed) > 1e-7) {
            throw std::runtime_error("Road support Jacobian disagrees with the next axle position");
        }
    }
}

void directional_road_chord() {
    const junction::ArticulationRoadStrip road{{0, 0}, {1, 0}, 0.035, true,
        {{-20, -2}, {0, 0}, {20, -4}}};
    constexpr double axle = -3, hitch = 3, span = hitch - axle, pin_height = 1.24;
    constexpr double sample_step = 1e-6;
    const junction::TrailerRollState roll{};
    const auto verify_rates = [&](junction::SweepBody trailer, std::array<double, 2> offsets,
                                  std::optional<double> expected_grade = std::nullopt,
                                  std::optional<double> expected_rate = std::nullopt) {
        const auto current = junction::trailer_road_chord(road, trailer, axle, hitch, offsets);
        if (expected_grade) check("one-sided trailer axle grade", current.axle.gradient.x, *expected_grade);
        if (expected_rate) check("one-sided trailer pitch rate", current.pitch.rate, *expected_rate);
        const auto z_pin = [&](const junction::TrailerRoadChord& chord) {
            return chord.axle.height + chord.pitch.point(roll, {hitch, 0, pin_height})[2];
        };
        const double v_pin = current.axle.gradient.x * trailer.vx + current.axle.gradient.y * trailer.vy +
            current.axle.yaw_arm * trailer.yaw_rate + (current.pitch.point(roll, {hitch, 0, pin_height})[0] - axle) * current.pitch.rate;
        trailer.x += trailer.vx * sample_step;
        trailer.y += trailer.vy * sample_step;
        trailer.yaw += trailer.yaw_rate * sample_step;
        const auto next = junction::trailer_road_chord(road, trailer, axle, hitch, offsets);
        const double angle_rate = (next.pitch.angle - current.pitch.angle) / sample_step;
        const double pin_rate = (z_pin(next) - z_pin(current)) / sample_step;
        if (std::abs(angle_rate - current.pitch.rate) > 3e-6 || std::abs(pin_rate - v_pin) > 3e-6) {
            std::fprintf(stderr, "Road chord: pitch %.12g / %.12g rad/s, pin %.12g / %.12g m/s\n",
                current.pitch.rate, angle_rate, v_pin, pin_rate);
            throw std::runtime_error("Road chord velocity disagrees with the next one-sided pose");
        }
    };
    junction::SweepBody trailer{3, 0, 0, 0, 8, 0, 0, 0, 12, 2.6, 3.7, false, nullptr, 0};
    verify_rates(trailer, {-1.2, 1.2}, -0.2, 0);
    trailer.vx = -8;
    verify_rates(trailer, {-1.2, 1.2}, 0.1, 2.4 / (span * std::hypot(1.0, 0.2)));

    // Mount the axle so that the pitched fifth-wheel road reference is exactly on the crest.
    trailer.x = -axle - span * std::cos(std::atan(0.1));
    verify_rates(trailer, {-1.2, 1.2}, 0.1, 0);
    trailer.vx = 8;
    verify_rates(trailer, {-1.2, 1.2}, 0.1, -2.4 / (span * (std::cos(std::atan(0.1)) - 0.2 * std::sin(std::atan(0.1)))));

    // The two tyre samples straddle the break while the trailer crosses it obliquely.
    trailer.yaw = 0.8;
    trailer.yaw_rate = -0.45;
    trailer.x = -axle * std::cos(trailer.yaw);
    trailer.vy = 1.2;
    verify_rates(trailer, {-1.2, 1.2});
    verify_rates(trailer, {1.2, 1.2});
}

void tandem_road_chord() {
    using namespace junction;
    constexpr double axle = -3, hitch = 3, weight = 120'000, stiffness = 1'000'000, spacing = 1.6;
    constexpr double sample_dt = 1e-6;
    const TrailerTandemSpec spec{spacing, stiffness};
    const ArticulationRoadStrip road{{0, 0}, {1, 0}, .035, true, {{-25, -2.5}, {0, 0}, {25, -5}}};
    SweepBody body{-6, 0, 0, 0.23, 8, 1, 0, -0.31, 12, 2.6, 3.7, false, nullptr, 0};
    const std::array<double, 2> tyres{-1.2, 1.2};
    const auto on_grade = trailer_tandem_road_chord(road, body, axle, hitch, tyres, spec, weight);
    const auto single = trailer_road_chord(road, body, axle, hitch, tyres);
    check("uniform grade keeps the tandem axle reference height", on_grade.support.axle.height, single.axle.height);
    check("uniform grade keeps the chord angle", on_grade.support.pitch.angle, single.pitch.angle);
    check("uniform grade balances the leading load", on_grade.axles[0].load_fraction, 0.5);
    check("uniform grade balances the trailing load", on_grade.axles[1].load_fraction, 0.5);
    bool saw_unload = false, saw_redistribution = false;
    double worst_height_rate = 0, worst_pitch_rate = 0;
    for (int i = 0; i < 150; ++i) {
        body.x = -5 + i * 0.07;
        const auto result = trailer_tandem_road_chord(road, body, axle, hitch, tyres, spec, weight);
        const auto& current = result.support;
        const auto [front, rear] = result.axles;
        check("tandem reactions conserve axle group support", front.load_fraction + rear.load_fraction, 1);
        check("leading axle local station", front.station, axle + spacing / 2);
        check("trailing axle local station", rear.station, axle - spacing / 2);
        for (const auto& wheel_pair : result.axles) {
            const double nominal = current.axle.height + (wheel_pair.station - axle) * std::sin(current.pitch.angle);
            const double expected = std::max(0.0, weight / 2 + stiffness * (wheel_pair.road_height - nominal));
            check("spring reaction clips at liftoff", wheel_pair.load_fraction, expected / weight);
            check("suspension extension has a free-length limit", wheel_pair.suspension_offset,
                std::max(-weight / (2 * stiffness), wheel_pair.road_height - nominal));
            saw_unload |= wheel_pair.load_fraction == 0;
            saw_redistribution |= wheel_pair.load_fraction > 0.55 && wheel_pair.load_fraction < 0.99;
        }
        auto next_body = body;
        next_body.x += body.vx * sample_dt;
        next_body.y += body.vy * sample_dt;
        next_body.yaw += body.yaw_rate * sample_dt;
        const auto next = trailer_tandem_road_chord(road, next_body, axle, hitch, tyres, spec, weight).support;
        const double height_rate = current.axle.gradient.x * body.vx + current.axle.gradient.y * body.vy +
            current.axle.yaw_arm * body.yaw_rate;
        worst_height_rate = std::max(worst_height_rate, std::abs((next.axle.height - current.axle.height) / sample_dt - height_rate));
        worst_pitch_rate = std::max(worst_pitch_rate, std::abs((next.pitch.angle - current.pitch.angle) / sample_dt - current.pitch.rate));
    }
    if (!saw_unload || !saw_redistribution || worst_height_rate > 3e-6 || worst_pitch_rate > 3e-6) {
        std::fprintf(stderr, "Tandem chord: load loss %d, transfer %d, height rate error %.8g, pitch rate error %.8g\n",
            saw_unload, saw_redistribution, worst_height_rate, worst_pitch_rate);
        throw std::runtime_error("tandem chord must transfer load, unload an axle and retain its road-constrained rate");
    }
    std::printf("Tandem chord unloads one axle and stays differentiable within each contact regime (%.3g m/s, %.3g rad/s)\n",
        worst_height_rate, worst_pitch_rate);
}

void chassis_road_supports() {
    junction::SweepBody cab{0, 0, 0, 0, 0, 0, -2, 0, 4, 2, 1.8, false, nullptr, 0};
    const junction::ArticulationRoadStrip sag{{0, 0}, {1, 0}, 0, true, {{-4, 0.4}, {0, -0.4}, {4, 0.4}}};
    const junction::ArticulationRoadStrip crest{{0, 0}, {1, 0}, 0, true, {{-4, -0.8}, {0, 0}, {4, -0.8}}};
    const junction::ArticulationRoadStrip flat{{0, 0}, {1, 0}, 0, true, {{-4, 0}, {-1, 0}, {1, 0}, {4, 0}}};
    const auto shape = [&] { return junction::SpatialContactShape{cab, junction::TractorSuspensionState{}}; };
    std::array<junction::SweepResult, 2> hits{};
    check("sag chassis support count", junction::spatial_box_road_contacts(shape(), sag, hits), 2);
    const double normal_z = 1 / std::hypot(1.0, 0.2);
    for (std::size_t i = 0; i < hits.size(); ++i) {
        const double end = i == 0 ? -1 : 1;
        check("sag contact longitudinal station", hits[i].x, 2 * end);
        check("sag contact centered across the chassis", hits[i].y, 0);
        check("sag contact normal follows its own grade", hits[i].normal.x, -end * 0.2 * normal_z);
        check("sag contact vertical normal", hits[i].normal_z.value(), normal_z);
        check("sag contact starts without intrusion", hits[i].depth, 0);
    }
    junction::ContactBody bodies[]{{}, {{0, 0}, {}, 0, 1 / 8000.0, 1 / 24000.0}};
    bodies[1].vertical_velocity = cab.vz;
    bodies[1].inverse_vertical_mass = 1 / 8000.0;
    bodies[1].roll_left = {1, 0};
    bodies[1].inverse_roll_inertia = 1 / 28000.0;
    std::array<junction::GroupContact, 2> contacts{};
    for (std::size_t i = 0; i < hits.size(); ++i) {
        contacts[i] = {0, 1, {hits[i].x, hits[i].y}, hits[i].normal, 0, 0};
        contacts[i].height = hits[i].z;
        contacts[i].normal_z = hits[i].normal_z;
    }
    junction::solve_contact_group(bodies, contacts.data(), contacts.size(), 100);
    check("symmetric sag fore impulse", contacts[0].normal_impulse, 8000 / normal_z);
    check("symmetric sag aft impulse", contacts[1].normal_impulse, 8000 / normal_z);
    check("symmetric sag stops heave", bodies[1].vertical_velocity, 0);
    check("symmetric sag leaves pitch balanced", bodies[1].roll_rate, 0);
    check("symmetric sag leaves longitudinal speed balanced", bodies[1].velocity.x, 0);

    check("crest is one physical support", junction::spatial_box_road_contacts(shape(), crest, hits), 1);
    check("crest support at the break", hits[0].x, 0);
    check("crest support centered across the chassis", hits[0].y, 0);
    check("flat road split preserves both supports", junction::spatial_box_road_contacts(shape(), flat, hits), 2);
    check("flat road support at rear", hits[0].x, -2);
    check("flat road support at front", hits[1].x, 2);

    cab.z = -0.5;
    check("penetrating chassis keeps two support rows", junction::spatial_box_road_contacts(shape(), crest, hits), 2);
    check("position repair retains deepest interior intrusion", std::max(hits[0].depth, hits[1].depth), 0.5);
    cab.z += 0.5;
    check("position repair leaves only true crest support", junction::spatial_box_road_contacts(shape(), crest, hits), 1);
    cab.z = 0.01;
    check("clear chassis remains unsupported", junction::spatial_box_road_contacts(shape(), sag, hits), 0);
}

constexpr double trailer_mass = 14000, trailer_inertia = 150000;
constexpr junction::PlaneVector tractor_arm{-2, 0}, trailer_arm{5, 0};

void road_pitch_impulse() {
    junction::ContactBody trailer{{0, 0}, {4, -1}, 0.2, 1 / 1000.0, 1 / 2500.0};
    trailer.elevation_gradient = {0.12, -0.06};
    trailer.elevation_yaw_arm = 0.15;
    trailer.guided_pitch_axis = {0, -1, 0};
    trailer.guided_pitch_gradient = {0.05, 0.04};
    trailer.guided_pitch_yaw_arm = 0.04;
    constexpr junction::PlaneVector point{3, 0};
    constexpr double height = 1;
    constexpr double vertical_x = 0.12 + 3 * 0.05, vertical_y = -0.06 + 3 * 0.04, vertical_yaw = 0.15 + 3 * 0.04;
    const double speed = vertical_x * trailer.velocity.x + vertical_y * trailer.velocity.y + vertical_yaw * trailer.yaw_rate;
    const double inverse_mass = trailer.inverse_mass * (vertical_x * vertical_x + vertical_y * vertical_y) +
        trailer.inverse_inertia * vertical_yaw * vertical_yaw;
    const double impulse = speed / inverse_mass;

    junction::ContactBody bodies[]{trailer, {}};
    junction::GroupContact roof{0, 1, point, {}, 0, 0};
    roof.height = height;
    roof.normal_z = 1;
    junction::solve_contact_group(bodies, &roof, 1, 100);
    check("road-constrained roof impulse", roof.normal_impulse, impulse);
    check("road pitch contributes longitudinal impulse", bodies[0].velocity.x, trailer.velocity.x - impulse * vertical_x * trailer.inverse_mass);
    check("road pitch contributes lateral impulse", bodies[0].velocity.y, trailer.velocity.y - impulse * vertical_y * trailer.inverse_mass);
    check("road pitch contributes yaw impulse", bodies[0].yaw_rate, trailer.yaw_rate - impulse * vertical_yaw * trailer.inverse_inertia);
    check("roof witness stops after the projected impulse", junction::spatial_contact_velocity(bodies[0], point, height)[2], 0);
    check("roof contact energy uses the matching point velocity", roof.dissipated_energy, 0.5 * speed * impulse);

    const auto horizontal = junction::solve_contact_impulse(trailer, {}, point, {1, 0}, 0, 0, height);
    const double normal_x = 1 - 0.05 * height, normal_y = -0.04 * height, normal_yaw = -0.04 * height;
    const double horizontal_speed = normal_x * trailer.velocity.x + normal_y * trailer.velocity.y + normal_yaw * trailer.yaw_rate;
    const double horizontal_inverse = trailer.inverse_mass * (normal_x * normal_x + normal_y * normal_y) +
        trailer.inverse_inertia * normal_yaw * normal_yaw;
    check("road-constrained planar impulse", horizontal.normal_impulse, horizontal_speed / horizontal_inverse);
    check("planar witness stops after the projected impulse", junction::contact_point_velocity(horizontal.first, point, height).x, 0);

    junction::ContactBody rig[]{{}, trailer};
    const junction::PinJoint pin{0, 1, {}, {}, 1, {}, {}, {-1.2, 0}};
    double stop = 0;
    junction::solve_pin_stop_velocity(rig, pin, stop);
    if (!(stop > 0)) throw std::runtime_error("The road-constrained pin must load the yaw stop");
    check("constrained fifth-wheel longitudinal rate stays closed", rig[1].velocity.x + pin.second_pitch_arm.x * rig[1].guided_pitch_rate(), 0);
    check("constrained fifth-wheel lateral rate stays closed", rig[1].velocity.y, 0);
    check("yaw stop remains closed with the constrained fifth wheel", rig[1].yaw_rate, 0);
}

void road_pitch_world_pin() {
    constexpr double axle = -2, trailer_hitch = 4.75, tractor_hitch = -1.8;
    using Row = std::array<double, junction::physics_body_stride>;
    const Row tractor{1, trailer_hitch - tractor_hitch, 0, 0, 0, 11, 0, 0, 0, 6, 2.5, 3.1,
        1 / 8000.0, 1 / 28000.0, 0, -1, 0, 0, 0};
    const Row trailer{1, 0, 0, 0, 0, 7, 0, 0, 0, 10, 2.5, 3.5,
        1 / trailer_mass, 1 / trailer_inertia, 0, -1, 0, 0, 0};
    std::array<double, 2 * junction::physics_body_stride> rows{};
    std::copy(tractor.begin(), tractor.end(), rows.begin());
    std::copy(trailer.begin(), trailer.end(), rows.begin() + tractor.size());
    junction::PhysicsWorld world;
    world.set_ids({u"tractor", u"trailer"});
    world.sync(rows.data());
    world.add_articulation(0, 1, tractor_hitch, trailer_hitch, axle, 100000, false, 0, std::nullopt, false, true);
    constexpr junction::TrailerRollSpec support{1.65, 1.4, 18000, 320000, 0, 0.44, 0.25, 0.35, 1.18, true};
    world.set_trailer_roll(1, support, 80000, {});
    world.set_vertical_hitch(0, {280000, 10000, 420000, 35000, 510000, 55000, 23500, 0.7}, {});
    const junction::ArticulationRoadStrip road{{0, 0}, {1, 0}, 0, true, {{-20, -0.8}, {0, 0}, {20, -1.2}}};
    world.set_articulation_road_strip(0, road, 1.8, 1.8, true);
    const auto before = *world.trailer_pitch_state(1);
    world.step_world(0.006, 0.002, false);
    world.read(rows.data());
    const auto pitch = *world.trailer_pitch_state(1);
    const auto hitch = *world.articulation_hitch(0);
    const auto* rear = rows.data() + tractor.size();
    if (!(rear[5] > 7 && pitch.rate < before.rate)) throw std::runtime_error("Expected the fifth wheel to accelerate the trailer through the grade break");
    check("road-profile pitch rate uses the solved trailer speed", pitch.rate, pitch.rate_at({rear[5], rear[6]}, rear[8]));
    for (int axis = 0; axis < 2; ++axis) {
        check("road-profile hitch position stays closed", hitch.tractor_point[axis], hitch.trailer_point[axis]);
        check("road-profile hitch velocity stays closed", hitch.tractor_velocity[axis], hitch.trailer_velocity[axis]);
    }
}

void guided_stop() {
    for (int sign : {-1, 1}) {
        const double rate = sign;
        junction::ContactBody bodies[]{
            {{2, 0}, {}, 0, 0, 0},
            {{-5, 0}, {0, -5 * rate}, rate, 1 / trailer_mass, 1 / trailer_inertia},
        };
        const junction::PinJoint hitch{0, 1, tractor_arm, trailer_arm, sign};
        double impulse = 0;
        junction::solve_pin_stop_velocity(bodies, hitch, impulse);
        check("inertia about guided pin", impulse, trailer_inertia + 25 * trailer_mass);
        check("stopped trailer angular speed", bodies[1].yaw_rate, 0);
        check("stopped trailer pin speed", bodies[1].velocity.y, 0);

        bodies[1].yaw_rate = -rate;
        bodies[1].velocity.y = 5 * rate;
        impulse = 0;
        junction::solve_pin_stop_velocity(bodies, hitch, impulse);
        check("unloading angular impulse", impulse, 0);
        check("receding relative yaw rate", bodies[1].yaw_rate, -rate);
    }
}

void free_stop() {
    constexpr double tractor_mass = 8000, tractor_inertia = 28000;
    junction::ContactBody bodies[]{
        {{2, 0}, {}, 0, 1 / tractor_mass, 1 / tractor_inertia},
        {{-5, 0}, {0, -5}, 1, 1 / trailer_mass, 1 / trailer_inertia},
    };
    const junction::PinJoint hitch{0, 1, tractor_arm, trailer_arm, 1};
    double impulse = 0;
    junction::solve_pin_stop_velocity(bodies, hitch, impulse);
    const auto a = junction::contact_point_velocity(bodies[0], {0, 0}, 0);
    const auto b = junction::contact_point_velocity(bodies[1], {0, 0}, 0);
    check("free pin velocity x", a.x, b.x);
    check("free pin velocity y", a.y, b.y);
    check("free hitch angular speed", bodies[1].yaw_rate, bodies[0].yaw_rate);
    const double pa = tractor_mass * bodies[0].velocity.y, pb = trailer_mass * bodies[1].velocity.y;
    check("free hitch conservation of linear momentum", pa + pb, -5 * trailer_mass);
    check("free hitch conservation of angular momentum",
        2 * pa - 5 * pb + tractor_inertia * bodies[0].yaw_rate + trailer_inertia * bodies[1].yaw_rate,
        25 * trailer_mass + trailer_inertia);

    const auto correction = junction::limited_pin_position(bodies[0], bodies[1], hitch, {0, -0.01}, 0.51, 0.5);
    const double angle = 0.51 + (correction.linear.y * -2 + correction.angular) / tractor_inertia +
        (correction.linear.y * 5 + correction.angular) / trailer_inertia;
    check("position correction reaches requested angle", angle, 0.5);
}

void compliant_yaw_cushion() {
    using namespace junction;
    constexpr double tractor_mass = 8000, tractor_inertia = 28000;
    constexpr double arm = 5, engagement = 0.18, limit = 0.62, stiffness = 4'000'000, dt = 0.001;
    constexpr double inertia_at_pin = trailer_inertia + trailer_mass * arm * arm;
    constexpr double incoming_rate = 0.55;
    const double omega = std::sqrt(stiffness / inertia_at_pin);
    for (double side : {-1.0, 1.0}) {
        const double w = side * incoming_rate;
        const HitchYawCushion damped{engagement, stiffness, 40'000};
        const PinJoint pin{0, 1, tractor_arm, trailer_arm};
        ContactBody pair[]{{{2, 0}, {}, 0, 0, 0}, {{-5, 0}, {0, -arm * w}, w, 1 / trailer_mass, 1 / trailer_inertia}};
        constexpr double compression = 0.025;
        const double elastic_impulse = dt * stiffness * compression;
        const double remaining = incoming_rate - elastic_impulse / inertia_at_pin;
        const double damping = dt * damped.damping * remaining / (1 + dt * damped.damping / inertia_at_pin);
        const auto preload = apply_hitch_yaw_cushion(pair, pin, damped, side * (engagement + compression), dt);
        check("pin-constrained spring and damper impulse", preload.impulse, elastic_impulse + damping);
        check("yaw cushion work during loading", preload.damping_work, damping * (remaining - 0.5 * damping / inertia_at_pin));
        check("yaw cushion maintains pin velocity", pair[1].velocity.y + arm * pair[1].yaw_rate, 0);
        pair[1].yaw_rate = -w;
        pair[1].velocity.y = arm * w;
        const auto unloading = apply_hitch_yaw_cushion(pair, pin, damped, side * (engagement + compression), dt);
        check("yaw cushion unloads elastically", unloading.impulse, elastic_impulse);
        check("opening does not drive the dashpot", unloading.damping_work, 0);

        ContactBody free[]{{{2, 0}, {}, 0, 1 / tractor_mass, 1 / tractor_inertia},
            {{-5, 0}, {0, -arm * w}, w, 1 / trailer_mass, 1 / trailer_inertia}};
        apply_hitch_yaw_cushion(free, pin, damped, side * (engagement + compression), dt);
        const double pa = tractor_mass * free[0].velocity.y, pb = trailer_mass * free[1].velocity.y;
        check("yaw cushion conserves transverse momentum", pa + pb, -arm * w * trailer_mass);
        check("yaw cushion conserves angular momentum about the pin",
            2 * pa - arm * pb + tractor_inertia * free[0].yaw_rate + trailer_inertia * free[1].yaw_rate, inertia_at_pin * w);

        const double c = std::cos(engagement), s = side * std::sin(engagement);
        using Row = std::array<double, physics_body_stride>;
        const Row tractor{1, 2, 0, 0, 0, 0, 0, 0, 0, 4, 2.4, 3, 1 / tractor_mass, 1 / tractor_inertia, 0, -1, 0, 0, 0};
        const Row trailer{1, -arm * c, -arm * s, 0, side * engagement, arm * s * w, -arm * c * w, 0, w, 10, 2.4, 3,
            1 / trailer_mass, 1 / trailer_inertia, 0, -1, 0, 0, 0};
        std::array<double, 2 * physics_body_stride> rows{};
        std::copy(tractor.begin(), tractor.end(), rows.begin());
        std::copy(trailer.begin(), trailer.end(), rows.begin() + physics_body_stride);
        PhysicsWorld world;
        world.set_ids({u"tractor", u"trailer"});
        world.sync(rows.data());
        world.add_articulation(0, 1, -2, arm, -3, 100'000, true, limit);
        world.set_hitch_yaw_cushion(0, {engagement, stiffness, 0});
        const double config[6]{};
        world.begin_step(0, 0, true, nullptr, 0, config);
        const double energy = 0.5 * inertia_at_pin * w * w;
        double peak = 0;
        bool opened = false;
        for (int i = 0; i < static_cast<int>(4 / (omega * dt)); ++i) {
            world.step_world(dt, dt, false);
            world.read(rows.data());
            const auto stop = *world.articulation_stop_state(0);
            const auto* rear = rows.data() + physics_body_stride;
            const double compression = stop.cushion->compression;
            peak = std::max(peak, compression);
            opened |= peak > 0.01 && compression == 0;
            if (stop.impulse != 0 || std::abs(0.5 * (trailer_mass * (rear[5] * rear[5] + rear[6] * rear[6]) +
                trailer_inertia * rear[8] * rear[8] + stiffness * compression * compression) - energy) > 0.0002 * energy) {
                throw std::runtime_error("Elastic yaw cushion exceeded the energy tolerance or applied an unexpected hard-stop impulse");
            }
        }
        if (!opened || std::abs(peak - incoming_rate / omega) > 2e-5) {
            throw std::runtime_error("Yaw cushion must reach the analytic turning point and then separate");
        }
    }
    std::printf("Yaw cushion: %.4f rad peak compression, closed pin and elastic opening in both directions\n", incoming_rate / omega);
}

void simultaneous_contact() {
    constexpr double car_mass = 1275, speed = 10, restitution = 0.2;
    junction::ContactBody bodies[]{
        {{-7, -3}, {0, speed}, 0, 1 / car_mass, 0},
        {{2, 0}, {}, 0, 0, 0},
        {{-5, 0}, {}, 0, 1 / trailer_mass, 1 / trailer_inertia},
    };
    const junction::PinJoint hitch{1, 2, tractor_arm, trailer_arm, -1};
    junction::GroupContact contact{0, 2, {-7, -1}, {0, 1}, restitution, 0};
    double impulse = 0;
    junction::solve_contact_group(bodies, &contact, 1, 1000, &hitch, 1, &impulse);
    const double expected = car_mass * (1 + restitution) * speed;
    check("contact against constrained trailer", contact.normal_impulse, expected);
    check("stop opposes off-axis impulse", impulse, 7 * expected);
    check("constrained angular speed", bodies[2].yaw_rate, 0);
    check("constrained pin speed", bodies[2].velocity.y, 0);
    check("contact and pinned limit energy", contact.dissipated_energy, 0.5 * car_mass * speed * speed * (1 - restitution * restitution));
}

void roll_pin() {
    constexpr double tractor_mass = 8000, roll_inertia = 22000, lever = -1.6, rate = 0.7;
    constexpr double inverse = 1 / tractor_mass + 1 / trailer_mass + lever * lever / roll_inertia;
    junction::ContactBody bodies[]{
        {{2, 0}, {}, 0, 1 / tractor_mass, 0},
        {{-5, 0}, {}, 0, 1 / trailer_mass, 0, {0, 1}, 0, rate, 1 / roll_inertia},
    };
    const junction::PinJoint hitch{0, 1, tractor_arm, trailer_arm, 0, {}, {0, lever}};
    const double expected = -lever * rate / inverse;
    const double actual = junction::solve_pin_velocity(bodies, hitch);
    check("moving roll pin impulse", actual, expected);
    check("roll pin velocity", bodies[1].velocity.y + lever * bodies[1].roll_rate, bodies[0].velocity.y);
    check("roll pin conserves horizontal momentum", tractor_mass * bodies[0].velocity.y + trailer_mass * bodies[1].velocity.y, 0);
    const double energy = 0.5 * (tractor_mass * bodies[0].velocity.y * bodies[0].velocity.y +
        trailer_mass * bodies[1].velocity.y * bodies[1].velocity.y + roll_inertia * bodies[1].roll_rate * bodies[1].roll_rate);
    check("pin projection removes only incompatible energy", energy, 0.5 * roll_inertia * rate * rate - 0.5 * expected * (-lever * rate));
}

void roll_pin_with_contact() {
    constexpr double car_mass = 1275, speed = 10, restitution = 0.2, roll_inertia = 22000;
    constexpr double pin_roll_arm = -1.6, contact_roll_arm = -0.9, hit_height = -contact_roll_arm;
    junction::ContactBody bodies[]{
        {{-7, -3}, {0, speed}, 0, 1 / car_mass, 0},
        {{2, 0}, {}, 0, 0, 0},
        {{-5, 0}, {}, 0, 1 / trailer_mass, 1 / trailer_inertia, {0, 1}, 0, 0, 1 / roll_inertia},
    };
    auto initial = bodies[2];
    junction::PinJoint hitch{1, 2, tractor_arm, trailer_arm, 0, {}, {0, pin_roll_arm}};
    junction::GroupContact contact{0, 2, {-7, -1}, {0, 1}, restitution, 0};
    contact.height = hit_height;
    const double pin_inverse = 1 / trailer_mass + 25 / trailer_inertia + pin_roll_arm * pin_roll_arm / roll_inertia;
    const double contact_inverse = 1 / car_mass + 1 / trailer_mass + 4 / trailer_inertia + contact_roll_arm * contact_roll_arm / roll_inertia;
    const double cross = 1 / trailer_mass - 10 / trailer_inertia + pin_roll_arm * contact_roll_arm / roll_inertia;
    const double expected = (1 + restitution) * speed / (contact_inverse - cross * cross / pin_inverse);
    junction::solve_contact_group(bodies, &contact, 1, 1000, &hitch, 1);
    check("coupled impact impulse", contact.normal_impulse, expected);
    check("pin velocity after coupled impact", bodies[2].velocity.y + 5 * bodies[2].yaw_rate + pin_roll_arm * bodies[2].roll_rate, 0);

    // The negative yaw stop is engaged by this hit. Its response must retain
    // the roll contribution to pin velocity and leave no outward yaw speed.
    bodies[0].velocity = {0, speed};
    bodies[2] = initial;
    contact.normal_impulse = contact.tangent_impulse = 0;
    hitch.stop_side = -1;
    double stop_impulse = 0;
    junction::solve_contact_group(bodies, &contact, 1, 1000, &hitch, 1, &stop_impulse);
    if (!(stop_impulse > 0 && std::abs(bodies[2].roll_rate) > 0)) throw std::runtime_error("Expected yaw stop and roll together");
    const double stop_inverse = 1 / trailer_mass + pin_roll_arm * pin_roll_arm / roll_inertia;
    const double mixed = 1 / trailer_mass + pin_roll_arm * contact_roll_arm / roll_inertia;
    const double stopped_contact_inverse = contact_inverse - 4 / trailer_inertia - mixed * mixed / stop_inverse;
    check("contact impulse with coupled roll and yaw stop", contact.normal_impulse, (1 + restitution) * speed / stopped_contact_inverse);
    check("yaw stop retains matching pin speed", bodies[2].velocity.y + pin_roll_arm * bodies[2].roll_rate, 0);
    check("yaw stop does not allow outward rotation", bodies[2].yaw_rate, 0);
}

void cab_contact() {
    constexpr double mass = 8000, inertia = 28000, nose = 6, width = 2.5, roof = 2.1;
    constexpr double tractor_hitch = -1.8, trailer_hitch = 4.75, trailer_length = 10;
    constexpr double axis = 1.4, floor = 0.7, cab_back = -0.8, entry_speed = 1.6;
    const double overhang = trailer_length / 2 - trailer_hitch;
    const double threshold = std::atan2(width / 2, overhang) -
        std::acos((cab_back - tractor_hitch) / std::hypot(overhang, width / 2));
    struct Result { double angle, rate, time = -1, impulse = 0, loss = 0; };
    const auto run = [&](bool enabled, double angle, double rate, double trailer_height, double stop = 0, bool spatial = false) {
        junction::PhysicsWorld world;
        world.set_ids({u"cab", u"trailer"});
        using Row = std::array<double, junction::physics_body_stride>;
        const double c = std::cos(angle), s = std::sin(angle);
        const Row front{1, -tractor_hitch, 0, 0, 0, 0, 0, 0, 0, nose, width, roof,
            1 / mass, 1 / inertia, 0, -1, 0, 0, 0};
        const Row back{1, -trailer_hitch * c, -trailer_hitch * s, 0, angle, trailer_hitch * s * rate, -trailer_hitch * c * rate,
            0, rate, trailer_length, width, trailer_height, 1 / trailer_mass, 1 / trailer_inertia, 0, -1, 0, 0, 0};
        std::array<double, 2 * junction::physics_body_stride> rows{};
        std::copy(front.begin(), front.end(), rows.begin());
        std::copy(back.begin(), back.end(), rows.begin() + front.size());
        world.sync(rows.data());
        world.add_articulation(0, 1, tractor_hitch, trailer_hitch, -2, 100000, false, stop,
            enabled ? std::optional{junction::ArticulationCab{cab_back, 2.15, spatial}} : std::nullopt);
        constexpr junction::TrailerRollSpec support{1.65, axis, 18000, 320000, 0, 0.44, 0.25, 0.35, 1.18, true};
        world.set_trailer_roll(1, support, 80000, {});
        world.set_vertical_hitch(0, {280000, 10000, 420000, 35000, 510000, 55000, 23500, floor}, {});
        const auto& output = world.step_world(0.22, 0.002, false);
        const auto hitch = *world.articulation_hitch(0);
        for (int i = 0; i < 2; ++i) {
            check("cab contact retains pin position", hitch.tractor_point[i], hitch.trailer_point[i]);
            check("cab contact retains pin velocity", hitch.tractor_velocity[i], hitch.trailer_velocity[i]);
        }
        world.read(rows.data());
        const double* rear = rows.data() + junction::physics_body_stride;
        check("cab contact conserves linear momentum x", mass * rows[5] + trailer_mass * rear[5], trailer_mass * back[5]);
        check("cab contact conserves linear momentum y", mass * rows[6] + trailer_mass * rear[6], trailer_mass * back[6]);
        check("cab contact preserves combined center x", (mass * rows[1] + trailer_mass * rear[1]) / (mass + trailer_mass),
            (mass * front[1] + trailer_mass * (back[1] + 0.22 * back[5])) / (mass + trailer_mass));
        check("cab contact preserves combined center y", (mass * rows[2] + trailer_mass * rear[2]) / (mass + trailer_mass),
            (mass * front[2] + trailer_mass * (back[2] + 0.22 * back[6])) / (mass + trailer_mass));
        Result result{rear[4] - rows[4], rear[8] - rows[8]};
        for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
            if (output[i] != 0 || output[i + 16] != junction::physics_contact_articulation_self) continue;
            check("impact joins the cab and trailer", output[i + 1] + output[i + 2], 1);
            check("spatial cab event flag", output[i + 27], spatial ? 1 : 0);
            if (result.time < 0) result.time = output[i + 3];
            result.impulse += output[i + 10];
            result.loss += output[i + 13];
        }
        return result;
    };
    const auto straight = run(true, 0, 0, roof);
    if (straight.time >= 0) throw std::runtime_error("The trailer overhang must clear the cab at the straight hitch");
    check("straight hitch stays aligned", straight.angle, 0);
    const auto baseline = run(false, threshold - 0.14, entry_speed, roof);
    const auto folded = run(true, threshold - 0.14, entry_speed, roof);
    const auto mirrored = run(true, -threshold + 0.14, -entry_speed, roof);
    if (!(baseline.time < 0 && baseline.angle > threshold + 0.14 && folded.time > 0.05 && folded.time < 0.13 &&
        folded.angle < threshold + 0.02 && folded.impulse > 2000 && folded.loss > 500 && folded.rate < 0.35)) {
        std::fprintf(stderr, "Threshold %.5f, baseline %.5f, folded %.5f at %.6f, impulse %.3f, loss %.3f, rate %.3f\n",
            threshold, baseline.angle, folded.angle, folded.time, folded.impulse, folded.loss, folded.rate);
        throw std::runtime_error("The trailer should fold into the cab and lose its outward rotation");
    }
    check("mirror impact time", folded.time, mirrored.time);
    check("mirror impact angle", folded.angle, -mirrored.angle);
    check("mirror impact impulse", folded.impulse, mirrored.impulse);
    const auto separated = run(true, threshold + 0.04, 0, roof);
    if (separated.time >= 0 || std::abs(separated.angle - threshold) > 0.001 || std::abs(separated.rate) > 1e-7) {
        throw std::runtime_error("An initial cab overlap should be removed with no kinetic energy injection");
    }
    const auto short_trailer = run(true, threshold - 0.14, entry_speed, floor - 0.05);
    if (short_trailer.time >= 0 || short_trailer.angle < threshold + 0.14) {
        throw std::runtime_error("The overlapping projections must clear when the trailer roof passes below the cab");
    }
    const auto limited = run(true, threshold - 0.14, entry_speed, roof, threshold - 0.065);
    if (limited.time >= 0 || limited.angle > threshold - 0.064) throw std::runtime_error("A yaw stop may engage before the cab is reached");
    const auto spatial = run(true, threshold - 0.14, entry_speed, roof, 0, true);
    if (!(spatial.time > 0.05 && spatial.time < 0.13 && spatial.angle < threshold + 0.02 && spatial.impulse > 2000)) {
        throw std::runtime_error("The spatial cab must constrain the folding trailer");
    }
    std::printf("Mirrored cab contact at %.3f ms, %.1f N s, %.1f J; final fold %.2f degrees\n",
        folded.time * 1000, folded.impulse, folded.loss, std::abs(folded.angle) * 180 / std::acos(-1.0));
}

void spatial_cab_contact() {
    constexpr double pitch = 0.2, lift = 0.012, speed = 2, axis = 1.4;
    const double sine = std::sin(pitch), cosine = std::cos(pitch);
    const double center_z = axis + (2.1 - axis) * cosine;
    const double center_x = -(2.1 - axis) * sine;
    const double span = 0.5 * sine + 0.3 * cosine + lift;
    const junction::SweepBody front{0, 0, 0, 0, 0, 0, 0, 0, 6, 2.5, 2.1, false, nullptr, 0};
    const junction::SweepBody rear{center_x - span * sine, 0, center_z + span * cosine - 0.5, 0,
        speed * sine, 0, -speed * cosine, 0, 1, 1, 0.8, false, nullptr, 0};
    const junction::TractorSuspensionState pose{0, 0, pitch, 0, axis, 0.7};
    const junction::TrailerRollState roll{0, 0, axis, {}, 0.2};
    junction::ArticulationContactGeometry geometry{front, rear, pose, roll, {-0.8, 2.15, true}};
    junction::SweepResult hit{};
    if (junction::overlap_articulation_contact(geometry, hit) || !junction::sweep_articulation_contact(geometry, 0.01, hit)) {
        throw std::runtime_error("The bodies must meet on the tilted roof during the sweep");
    }
    check("pitched face normal x", hit.normal.x, -sine);
    check("pitched face normal y", hit.normal.y, 0);
    check("pitched face normal z", hit.normal_z.value(), cosine);
    if (std::abs(hit.time - lift / speed) > 1e-6 ||
        std::abs((hit.x - center_x) * -sine + (hit.z - center_z) * cosine) > 1e-5) {
        throw std::runtime_error("The contact witness must lie on the pitched roof at the expected time");
    }

    constexpr double tractor_mass = 8000, pitch_inertia = 23500;
    junction::ContactBody bodies[]{
        {{0, 0}, {1.5, 0}, 0, 1 / tractor_mass, 1 / 28000.0, {1, 0}, 1.4, 0, 1 / pitch_inertia, {0, 0}, 0.6, 1 / tractor_mass},
        {{-3, 0}, {1.5, 0}, 0, 1 / trailer_mass, 1 / trailer_inertia},
    };
    junction::GroupContact contact{0, 1, {1.5, 0}, {0.6, 0}, 0, 0};
    contact.height = 1;
    contact.normal_z = 0.8;
    const junction::PinJoint pin{0, 1, tractor_arm, {1, 0}};
    constexpr double pitch_lever = 0.6 * 0.4 + 0.8 * 1.5;
    // A horizontal internal impulse cannot translate the common pin.
    constexpr double inverse = 0.64 / tractor_mass + pitch_lever * pitch_lever / pitch_inertia;
    constexpr double impulse = 0.48 / inverse;
    junction::solve_contact_group(bodies, &contact, 1, 1000, &pin, 1);
    check("pinned spatial normal impulse", contact.normal_impulse, impulse);
    check("spatial contact changes heave", bodies[0].vertical_velocity, 0.6 - 0.8 * impulse / tractor_mass);
    check("spatial contact pitch moment", bodies[0].roll_rate, -impulse * pitch_lever / pitch_inertia);
    check("spatial contact keeps the horizontal pin closed", bodies[0].velocity.x, bodies[1].velocity.x);
    check("spatial contact conserves longitudinal momentum", bodies[0].velocity.x * tractor_mass + bodies[1].velocity.x * trailer_mass,
        1.5 * (tractor_mass + trailer_mass));
    check("pinned spatial contact dissipated work", contact.dissipated_energy, 0.5 * impulse * 0.48);
    const auto correction = junction::spatial_pin_position(bodies[0], bodies[1], pin, contact, 0.002);
    const auto a = junction::spatial_contact_velocity(correction[0], contact.point, contact.height);
    const auto b = junction::spatial_contact_velocity(correction[1], contact.point, contact.height);
    check("spatial position projection resolves normal overlap", 0.6 * (b[0] - a[0]) + 0.8 * (b[2] - a[2]), 0.002);
    check("spatial position projection retains the pin", correction[0].velocity.x, correction[1].velocity.x);

    junction::ContactBody sliding[]{
        {{0, 0}, {}, 0, 1, 0, {}, 0, 0, 0, {}, 0, 1},
        {{0, 0}, {-5.8, 4}, 0, 1, 0, {}, 0, 0, 0, {}, 0.6, 1},
    };
    junction::GroupContact friction{0, 1, {}, {0.6, 0}, 0, 0.25};
    friction.normal_z = 0.8;
    junction::solve_contact_group(sliding, &friction, 1, 200);
    check("spatial friction cone normal impulse", friction.normal_impulse, 1.5);
    check("two-dimensional tangent impulse obeys the Coulomb disk", friction.tangent_impulse, 0.375);
    check("first tangent component uses common friction bound", sliding[1].velocity.y, 4 - 0.375 * 4 / std::hypot(4, 5));
    check("second tangent component uses common friction bound", -0.8 * sliding[1].velocity.x + 0.6 * sliding[1].vertical_velocity,
        5 - 0.375 * 5 / std::hypot(4, 5));
    std::printf("Spatial cab test resolved a tilted face at %.4f ms with normal z %.6f and pinned impulse %.1f N s\n",
        1000 * hit.time, *hit.normal_z, impulse);

    using namespace junction::spatial;
    constexpr double yaw = 0.36, lean = -0.32;
    const Vector forward{std::cos(yaw), std::sin(yaw), 0}, left{-forward[1], forward[0], 0}, up{0, 0, 1};
    const Vector b_left = add(scale(left, std::cos(lean)), scale(up, std::sin(lean)));
    const Vector b_up = add(scale(left, -std::sin(lean)), scale(up, std::cos(lean)));
    const Vector a_forward{cosine, 0, sine}, a_up{-sine, 0, cosine}, a_left{0, 1, 0};
    auto normal = cross(a_forward, b_left);
    normal = scale(normal, 1 / norm(normal));
    const auto a_roof = add(add(Vector{0, 0, axis}, scale(a_forward, 1.1)), scale(a_up, 0.7));
    const auto a_edge = add(a_roof, scale(a_left, std::copysign(2.15 / 2, dot(normal, a_left))));
    const auto b_edge = add(add(Vector{0, 0, axis}, scale(b_up, 0.5 - axis - std::copysign(0.3, dot(normal, b_up)))),
        scale(forward, -std::copysign(0.5, dot(normal, forward))));
    const auto offset = sub(add(a_edge, scale(normal, lift)), b_edge);
    const auto motion = scale(normal, -speed);
    geometry.roll.angle = lean;
    geometry.trailer = {offset[0], offset[1], offset[2], yaw, motion[0], motion[1], motion[2], 0, 1, 1, 0.8, false, nullptr, 0};
    if (!junction::sweep_articulation_contact(geometry, 0.01, hit)) throw std::runtime_error("Two skew box edges must collide");
    if (norm(sub(normal, {hit.normal.x, hit.normal.y, hit.normal_z.value()})) > 1e-8 ||
        norm(sub(a_edge, {hit.x, hit.y, hit.z})) > 1e-5 || std::abs(hit.time - lift / speed) > 1e-6) {
        throw std::runtime_error("Skew edge contact must use the common perpendicular and nearest points");
    }
}

void axial_articulated_pulse() {
    using namespace junction;
    using Row = std::array<double, physics_body_stride>;
    constexpr double striker_mass = 1275, tractor_mass = 8000, box_mass = 12000;
    constexpr double striker_length = 4.63, tractor_arm = -1.8, trailer_arm = 4.75, box_length = 10;
    constexpr double speed = 9, cruise = 1, gap = 0.16, checkpoint = 0.056;
    constexpr CampbellMaterial steel{30000, 850000, 950000};
    const Row striker{1, -(box_length + striker_length) / 2 - gap, 0, 0, 0, speed, 0, 0, 0, striker_length, 1.78, 1.435,
        1 / striker_mass, 1 / 2500.0, 0, -1, 0, 0, 0};
    const Row tractor{1, trailer_arm - tractor_arm, 0, 0, 0, cruise, 0, 0, 0, 6, 2.5, 3.1,
        1 / tractor_mass, 1 / 28000.0, 0, -1, 0, 0, 0};
    const Row trailer{1, 0, 0, 0, 0, cruise, 0, 0, 0, box_length, 2.5, 3.5,
        1 / box_mass, 1 / 40000.0, 0, -1, 0, 0, 0};
    const auto configure = [&](PhysicsWorld& world, const std::array<Row, 3>& rows, bool reversed, bool enabled) {
        world.set_campbell_material(steel, true, false, {}, std::nullopt, false, enabled);
        world.set_ids(reversed ? std::vector<std::u16string>{u"trailer", u"striker", u"tractor"}
                               : std::vector<std::u16string>{u"striker", u"tractor", u"trailer"});
        const std::array<std::size_t, 3> order = reversed ? std::array<std::size_t, 3>{2, 0, 1} : std::array<std::size_t, 3>{0, 1, 2};
        std::array<double, 3 * physics_body_stride> flat{};
        for (std::size_t i = 0; i < order.size(); ++i) std::copy(rows[order[i]].begin(), rows[order[i]].end(), flat.begin() + i * physics_body_stride);
        world.sync(flat.data());
        world.set_effect_kind(reversed ? 1 : 0, 0);
        world.add_articulation(reversed ? 2 : 1, reversed ? 0 : 2, tractor_arm, trailer_arm, -2, 100000, false);
    };
    const auto step = [](PhysicsWorld& world, double h, double time = 0) -> const std::vector<double>& {
        constexpr double inputs[6]{};
        world.begin_step(0.1, 0, false, nullptr, 0, inputs, time);
        return world.step_world(h, 0.002, false);
    };
    PhysicsWorld rigid, flat, fork;
    configure(rigid, {striker, tractor, trailer}, false, false);
    const auto& control = step(rigid, checkpoint);
    if (control.size() < 5 + physics_contact_stride || control[5 + 16] != 0 || control[5 + 10] <= 0) {
        throw std::runtime_error("expected the planar rigid control to contact the trailer");
    }

    configure(flat, {striker, tractor, trailer}, false, true);
    if (step(flat, checkpoint).size() != 5 || flat.active_campbell_bodies().size() != 3) {
        throw std::runtime_error("trailer strike needs an open pulse at the checkpoint");
    }
    std::array<double, 3 * physics_body_stride> snapshot{};
    flat.read(snapshot.data());
    const auto* cab = snapshot.data() + physics_body_stride;
    const auto* box = cab + physics_body_stride;
    if (!(cab[5] > cruise)) throw std::runtime_error("the finite pulse must accelerate both parts during loading");
    check("fifth-wheel velocity during loading", cab[5], box[5]);
    check("fifth-wheel closure during loading", cab[1] + tractor_arm, box[1] + trailer_arm);
    std::array<Row, 3> saved;
    for (std::size_t i = 0; i < saved.size(); ++i) {
        saved[i][0] = 1;
        std::copy_n(snapshot.begin() + i * physics_body_stride + 1, physics_body_stride - 1, saved[i].begin() + 1);
    }
    fork.copy_campbell_contacts(flat);
    configure(fork, saved, true, true);

    const CampbellContact expected(1 / (1 / striker_mass + 1 / (tractor_mass + box_mass)), speed - cruise, steel);
    const double analytical_impulse = (speed - cruise - expected.at(expected.duration()).closing) / (1 / striker_mass + 1 / (tractor_mass + box_mass));
    const auto finish = [&](PhysicsWorld& world, bool reversed) -> std::array<double, 3> {
        const auto& output = step(world, 0.20, checkpoint);
        for (std::size_t i = 5; i + physics_contact_stride <= output.size(); i += physics_contact_stride) {
            const auto* row = output.data() + i;
            if (row[0] != 0 || row[16] != physics_contact_coupled) continue;
            const double duration = row[3] + checkpoint - gap / (speed - cruise);
            if (std::abs(duration - expected.duration()) > 8e-6 || std::abs(row[10] - analytical_impulse) > 0.20 ||
                std::abs(row[18] - expected.peak_compression()) > 3e-6) {
                std::fprintf(stderr, "articulated pulse duration %.9f vs %.9f s, impulse %.6f vs %.6f\n", duration,
                    expected.duration(), row[10], analytical_impulse);
                throw std::runtime_error("coupled hitch pulse must match the mass of both bodies in the centered case");
            }
            world.read(snapshot.data());
            const auto* r = snapshot.data() + (reversed ? 0 : 2 * physics_body_stride);
            const auto* f = snapshot.data() + (reversed ? 2 * physics_body_stride : physics_body_stride);
            check("articulated pair receives the full pulse", row[10], tractor_mass * (f[5] - cruise) + box_mass * (r[5] - cruise));
            check("fifth-wheel closure after unloading", f[1] + tractor_arm, r[1] + trailer_arm);
            check("fifth-wheel relative speed after unloading", f[5], r[5]);
            return {duration, row[10], f[5]};
        }
        world.read(snapshot.data());
        std::fprintf(stderr, "axial pulse after checkpoint (reindexed %d): %zu active slots; speeds %.9f %.9f %.9f; %zu output values\n",
            reversed, world.active_campbell_bodies().size(), snapshot[5], snapshot[physics_body_stride + 5], snapshot[2 * physics_body_stride + 5], output.size());
        for (std::size_t i = 5; i + physics_contact_stride <= output.size(); i += physics_contact_stride) {
            const auto* row = output.data() + i;
            std::fprintf(stderr, "record %.0f %.0f vs %.0f at %.9f: source %.0f, age %.9f, impulse %.5f\n",
                row[0], row[1], row[2], row[3], row[16], row[17], row[10]);
        }
        throw std::runtime_error("expected one completed articulated contact pulse");
    };
    const auto direct = finish(flat, false), resumed = finish(fork, true);
    for (std::size_t i = 0; i < direct.size(); ++i) check("articulated pulse survives reindexing", resumed[i], direct[i]);
    std::printf("Axial fifth-wheel pulse %.6f s, %.2f N s, shared tractor and trailer speed %.6f m/s\n", direct[0], direct[1], direct[2]);
}

void spatial_articulated_pulse() {
    using namespace junction;
    using Row = std::array<double, physics_body_stride>;
    constexpr double striker_mass = 1275, tractor_mass = 8000, box_mass = 12000;
    constexpr double striker_length = 4.63, limit = 0.007;
    constexpr CampbellMaterial material{30000, 850000, 950000};
    const TrailerRoll fixed_axis{{1.9, 1.4, 18000, 320000, 35000, 0.44, 0.25, 0.25}, 80000, {}};
    check("native roll without tip-over has no vertical pivot mobility", fixed_axis.maximum_axis_vertical_inverse_mass(), 0);
    double mirrored_impulse = 0, mirrored_time = 0;
    for (double side : {1.0, -1.0}) {
        const Row striker{1, -2.2, -side * (1.25 + striker_length / 2 + 0.03), 0.56, side * std::acos(-1.0) / 2,
            0, side * 8, 0, 0, striker_length, 1.78, 1.2, 1 / striker_mass, 1 / 2500.0, 0, -1, 0, 0, 0};
        const Row tractor{1, 6.55, 0, 0, 0, 0, 0, 0, 0, 6, 2.5, 3.1, 1 / tractor_mass, 1 / 28000.0, 0, -1, 0, 0, 0};
        const Row trailer{1, 0, 0, 0, 0, 0, 0, 0, 0, 10, 2.5, 3.5, 1 / box_mass, 1 / 40000.0, 0, -1, 0, 0, 0};
        std::array<double, 3 * physics_body_stride> rows;
        std::copy(striker.begin(), striker.end(), rows.begin());
        std::copy(tractor.begin(), tractor.end(), rows.begin() + physics_body_stride);
        std::copy(trailer.begin(), trailer.end(), rows.begin() + 2 * physics_body_stride);
        PhysicsWorld world;
        world.set_ids({u"striker", u"tractor", u"trailer"});
        world.sync(rows.data());
        world.set_effect_kind(0, 0);
        world.set_campbell_material(material, true, false, {}, std::nullopt, false, true);
        world.add_articulation(1, 2, -1.8, 4.75, -2, 100000, false, limit, std::nullopt, true);
        world.set_trailer_roll(2, {1.9, 1.4, 18000, 320000, 35000, 0.44, 0.25, 0.25, 1.65, true}, 80000, {});
        world.set_vertical_hitch(1, {280000, 10000, 420000, 35000, 510000, 55000, 23500, 0.7}, {});
        constexpr double inputs[6]{};
        world.begin_step(0.1, 0, false, nullptr, 0, inputs);
        const auto& loading = world.step_world(0.045, 0.002, false);
        const auto hitch = *world.articulation_hitch(1);
        const auto roll = *world.trailer_roll_state(2);
        if (loading.size() != 5 || world.active_campbell_bodies().size() != 3 || side * roll.rate <= 0.001) {
            throw std::runtime_error("the trailer side pulse must transfer roll while the fifth wheel is carrying load");
        }
        for (std::size_t i = 0; i < 2; ++i) {
            check("spatial pulse pin position", hitch.tractor_point[i], hitch.trailer_point[i]);
            check("spatial pulse pin velocity", hitch.tractor_velocity[i], hitch.trailer_velocity[i]);
        }
        world.begin_step(0.1, 0, false, nullptr, 0, inputs, 0.045);
        const auto& after = world.step_world(0.22, 0.002, false);
        const double* contact = nullptr;
        for (std::size_t i = 5; i + physics_contact_stride <= after.size(); i += physics_contact_stride) {
            if (after[i] == 0 && after[i + 16] == physics_contact_coupled) contact = after.data() + i;
        }
        const auto stop = *world.articulation_stop_state(1);
        if (!contact || !world.active_campbell_bodies().empty() || contact[27] != 1 || std::abs(contact[26]) < 1e-4 || stop.impulse <= 0) {
            throw std::runtime_error("the spatial pulse must unload with a rotating normal and load the yaw stop");
        }
        if (std::abs(stop.angle) > limit + 1e-9) throw std::runtime_error("the finite pulse must respect the articulation limit");
        world.read(rows.data());
        const auto* f = rows.data() + physics_body_stride;
        const auto* r = f + physics_body_stride;
        check("lateral momentum crosses the trailer pin", side * 8 * striker_mass,
            rows[6] * striker_mass + f[6] * tractor_mass + r[6] * box_mass);
        if (side > 0) {
            mirrored_impulse = contact[10];
            mirrored_time = contact[17];
            std::printf("Articulated side pulse %.6f s and %.2f N s, trailer roll rate %.5f rad/s at 45 ms, stop %.2f N m s\n",
                contact[17], contact[10], roll.rate, stop.impulse);
        } else {
            check("mirrored articulated impulse", contact[10], mirrored_impulse);
            check("mirrored articulated duration", contact[17], mirrored_time);
        }
    }
}

}  // namespace

int main() {
    directional_road_support();
    directional_road_chord();
    tandem_road_chord();
    chassis_road_supports();
    road_pitch_impulse();
    road_pitch_world_pin();
    guided_stop();
    free_stop();
    compliant_yaw_cushion();
    simultaneous_contact();
    roll_pin();
    roll_pin_with_contact();
    cab_contact();
    spatial_cab_contact();
    axial_articulated_pulse();
    spatial_articulated_pulse();
}
