#include "body.h"
#include "world.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <limits>
#include <stdexcept>

namespace {

void check(const char* label, double actual, double expected) {
    if (std::abs(actual - expected) <= 1e-9 * std::max(1.0, std::abs(expected))) return;
    std::fprintf(stderr, "%s: got %.12g, expected %.12g\n", label, actual, expected);
    throw std::runtime_error("Trailer roll check failed");
}

void suspension() {
    constexpr junction::TrailerRollSpec spec{2, 1, 18000, 320000, 0, 0.4, 0.25};
    constexpr double axle_load = 80000;
    junction::TrailerRoll roll(spec, axle_load, {0.125, 0, spec.axis_height, {}});
    const auto loads = roll.state().wheel_loads;
    check("left load", loads[0], 20000);
    check("right load", loads[1], 60000);
    constexpr double friction = 0.8;
    const double grip = -roll.tyre_force(1, 400000, friction, loads[0]) - roll.tyre_force(1, 400000, friction, loads[1]);
    check("load-sensitive axle grip", grip,
        friction * axle_load / 2 * (std::pow(0.5, 0.75) + std::pow(1.5, 0.75)));
    if (!(grip < friction * axle_load)) throw std::runtime_error("Unbalanced axle must lose grip");
    const double before = roll.energy();
    for (int step = 0; step < 1000; ++step) roll.advance(0.002);
    check("undamped midpoint energy", roll.energy(), before);
    roll.angle = 0.3;
    check("unloaded wheel", roll.state().wheel_loads[0], 0);
    check("singled-sided support", roll.state().wheel_loads[1], axle_load);
    check("unloaded wheel force", roll.tyre_force(1, 400000, friction, 0), 0);
}

void impact() {
    constexpr double striker_mass = 1275, trailer_mass = 14000, roll_inertia = 18000;
    constexpr double elevation = 0.7, axis_height = 1.4, restitution = 0.2, speed = 12;
    constexpr double lever = axis_height - elevation;
    junction::ContactBody striker{{0, -2}, {0, speed}, 0, 1 / striker_mass, 0};
    junction::ContactBody trailer{{0, 0}, {}, 0, 1 / trailer_mass, 0, {0, 1}, axis_height, 0, 1 / roll_inertia};
    const auto impulse = junction::solve_contact_impulse(striker, trailer, {0, -1}, {0, 1}, restitution, 0, elevation);
    const double mass = 1 / (1 / striker_mass + 1 / trailer_mass + lever * lever / roll_inertia);
    const double expected_impulse = mass * (1 + restitution) * speed;
    const double expected_energy = 0.5 * mass * speed * speed * (1 - restitution * restitution);
    check("isolated roll-coupled impulse", impulse.normal_impulse, expected_impulse);
    check("isolated energy loss", impulse.dissipated_energy, expected_energy);
    check("roll speed from impact height", impulse.second.roll_rate, expected_impulse * lever / roll_inertia);

    junction::ContactBody bodies[]{striker, trailer};
    junction::GroupContact contact{0, 1, {0, -1}, {0, 1}, restitution, 0};
    contact.height = elevation;
    junction::solve_contact_group(bodies, &contact, 1, 20);
    check("group roll-coupled impulse", contact.normal_impulse, expected_impulse);
    check("group energy loss", contact.dissipated_energy, expected_energy);
    check("group trailer roll speed", bodies[1].roll_rate, impulse.second.roll_rate);

    const auto at_axis = junction::solve_contact_impulse(striker, trailer, {0, -1}, {0, 1}, restitution, 0, axis_height);
    check("zero roll moment on axis", at_axis.second.roll_rate, 0);
}

void spatial_hull() {
    constexpr double angle = 0.35, half = 1.25, roof = 4, floor = 0.5, pivot = 1.45;
    constexpr double lower = 3.2, upper = 3.35;
    constexpr double restitution = 0.2, striker_mass = 1275, trailer_mass = 14000;
    constexpr double roll_inertia = 18000, v = 10, gap = 0.01;
    constexpr junction::TrailerRollSpec spec{2, pivot, roll_inertia, 320000, 0, 0.44, 0.25, floor};
    const double low_y = -half / std::cos(angle) - (upper - pivot) * std::tan(angle);
    const double high_y = half / std::cos(angle) - (lower - pivot) * std::tan(angle);
    const junction::SweepBody body{0, 0, 0, 0, 0, 0, 0, 0, 10, 2 * half, roof, false, nullptr, 0};
    const auto upright = junction::trailer_roll_footprint(body, {0, 0, pivot, {}, floor});
    check("upright underside", upright.z, floor);
    check("upright roof", upright.z + upright.height, roof);
    const auto clearance = junction::trailer_roll_footprint(body, {0, 0, pivot, {}, floor}, 0, floor / 2);
    check("obstacle beneath body", clearance.height, 0);

    using Row = std::array<double, junction::physics_body_stride>;
    for (const double sign : {-1.0, 1.0}) {
        const auto rolled = junction::trailer_roll_footprint(body, {sign * angle, 0, pivot, {}, floor}, lower, upper);
        check("mirrored footprint center", rolled.y, sign * (low_y + high_y) / 2);
        check("footprint in obstacle height slab", rolled.width, high_y - low_y);
        const auto motion = [&](bool spatial) -> std::optional<junction::PhysicsWorld::ContactRow> {
            junction::PhysicsWorld world;
            world.set_ids({u"trailer", u"striker"});
            const Row trailer{1, 0, 0, 0, 0, 0, 0, 0, 0, 10, 2 * half, roof, 1 / trailer_mass, 0, 0, -1, 0, 0, 0};
            const Row striker{1, 0, sign * (low_y - 0.25 - gap), lower, 0, 0, sign * v, 0, 0,
                1, 0.5, upper - lower, 1 / striker_mass, 0, 0, -1, 0, 0, 0};
            std::array<double, 2 * junction::physics_body_stride> states{};
            std::copy(trailer.begin(), trailer.end(), states.begin());
            std::copy(striker.begin(), striker.end(), states.begin() + trailer.size());
            world.sync(states.data());
            auto support = spec;
            if (!spatial) support.collision_floor.reset();
            world.set_trailer_roll(0, support, 80000, {sign * angle, 0, pivot, {}});
            const double config[6]{};
            world.begin_step(restitution, 0, true, nullptr, 0, config);
            const auto& output = world.step_world(0.002, 0.002, false);
            for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
                if (output[i] != 0) continue;
                junction::PhysicsWorld::ContactRow contact;
                std::copy_n(output.begin() + i, junction::physics_contact_stride, contact.begin());
                return contact;
            }
            return std::nullopt;
        };
        if (motion(false)) throw std::runtime_error("Legacy trailer should miss the elevated striker");
        const auto hit = motion(true);
        if (!hit) throw std::runtime_error("Rolled trailer should reach the elevated striker");
        check("roll-dependent time of impact", (*hit)[3], gap / v);
        check("height of the contacting side", (*hit)[6], upper);
        check("mirrored lateral normal", (*hit)[8], -sign);
    }
}

void wheel_lift() {
    constexpr double load = 80000, width = 2.5, roof = 4, b = 0.8, cg = 1.8, axis = 1.45;
    constexpr junction::TrailerRollSpec spec{2 * b, axis, 18000, 320000, 0, 0.44, 0.25, 0.65, cg};
    constexpr double entry = load * b / spec.stiffness;
    constexpr double dt = 0.001;
    const double y = b - (cg - axis) * std::sin(entry);
    const double z = axis + (cg - axis) * std::cos(entry);
    const double mass = load / 9.81;
    const double inertia = spec.inertia + mass * (y * y + z * z - (cg - axis) * (cg - axis));
    const double barrier = load * (std::hypot(y, z) - z);
    const double critical_speed = std::sqrt(2 * barrier / inertia);
    using Phase = junction::TrailerRollPhase;
    junction::TrailerRoll onset(spec, load, {entry - 1e-4, 1, axis, {}}, width, roof);
    const double before = onset.energy();
    onset.advance(dt);
    if (onset.state().phase != Phase::rocking || onset.energy() > before) throw std::runtime_error("Wheel lift must preserve passivity");
    for (const double side : {-1.0, 1.0}) {
        for (const bool tips : {false, true}) {
            junction::TrailerRollState start{side * entry, side * critical_speed * (tips ? 1.35 : 0.6), axis, {}};
            start.phase = Phase::rocking;
            junction::TrailerRoll roll(spec, load, start, width, roof);
            const double initial = roll.energy();
            bool passed_center = false;
            for (int i = 0; i < 2500 && roll.state().phase == Phase::rocking; ++i) {
                const auto state = roll.state();
                passed_center |= state.over_center;
                check("outer wheel keeps the axle above the road", state.axle_offset[1] - b * std::abs(std::sin(state.axle_angle)), 0);
                check("total load on the outside tyre", state.wheel_loads[side > 0 ? 1 : 0], load);
                check("unloaded inside tyre", state.wheel_loads[side > 0 ? 0 : 1], 0);
                check("conservative pivot energy", roll.energy(), initial);
                roll.advance(dt);
            }
            const auto end = roll.state();
            if (tips) {
                if (!passed_center || end.phase != Phase::grounded || !end.over_center) {
                    throw std::runtime_error("The energetic trajectory must cross the gravity barrier and touch down on the body");
                }
                const junction::SweepBody body{0, 0, 0, 0, 0, 0, 0, 0, 10, width, roof, false, nullptr, 0};
                check("no body penetration at touchdown", junction::trailer_roll_footprint(body, end).z, 0);
                check("body contact unloads the axle", end.wheel_loads[0] + end.wheel_loads[1], 0);
                roll.advance(0.1);
                check("inward support of the grounded body", roll.state().angle, end.angle);
                std::printf("Trailer side touchdown at %.2f degrees after pivoting about the outside tyre\n",
                    std::abs(end.angle) * 180 / std::acos(-1.0));
            } else if (passed_center || end.phase != Phase::suspension || side * end.rate >= 0) {
                throw std::runtime_error("Below the gravity barrier the lifted axle must return to both tyres");
            }
            if (roll.energy() > initial + 1e-7) throw std::runtime_error("Unilateral ground contact must remain passive");
        }
    }
}

void vertical_hitch() {
    constexpr double load = 80000, width = 2.5, roof = 4, axis = 1.45;
    constexpr double arm = -1.9, mass = 7800;
    constexpr junction::TrailerRollSpec support{1.6, axis, 18000, 320000, 0, 0.44, 0.25, 0.65, 1.8, true};
    constexpr junction::VerticalHitchSpec spec{280000, 10000, 420000, 35000, 510000, 55000, 23500};
    junction::TrailerRoll level(support, load, {}, width, roof);
    junction::VerticalHitch tether(spec, mass, arm, {0.05, 0, 0, 0});
    check("spring force at fixed roll axis", tether.force(level), -0.05 * spec.stiffness);
    tether.advance(level, 1e-6);
    const double acceleration = -0.05 * (spec.stiffness + spec.heave_stiffness) / mass;
    if (std::abs(tether.state.heave_rate / 1e-6 - acceleration) > 1e-4) {
        throw std::runtime_error("Initial heave acceleration must match the spring force over tractor mass");
    }
    if (tether.state.pitch_rate <= 0) throw std::runtime_error("A downward fifth-wheel force must lift the nose");
    const double initial = tether.energy(level);
    for (int step = 0; step < 2500; ++step) tether.advance(level, 0.002);
    if (!(tether.energy(level) < initial * 1e-5)) throw std::runtime_error("The damped vertical modes must settle");
    check("upright trailer retains its roll equilibrium", level.energy(), 0);

    using Phase = junction::TrailerRollPhase;
    constexpr double angle = load * support.track / (2 * support.stiffness) + 0.09;
    const auto result = [&](double side) {
        constexpr double rate = 0.65;
        const junction::TrailerRollState start{side * angle, side * rate, axis, {}, support.collision_floor, Phase::rocking};
        junction::TrailerRoll roll(support, load, start, width, roof);
        junction::TrailerRoll reference(support, load, start, width, roof);
        auto elastic = spec;
        elastic.damping = elastic.heave_damping = elastic.pitch_damping = 0;
        junction::VerticalHitch coupled(elastic, mass, arm);
        const double total = roll.energy() + coupled.energy(roll);
        double error = 0;
        for (int i = 0; i < 65; ++i) {
            coupled.advance(roll, 0.001);
            reference.advance(0.001);
            error = std::max(error, std::abs(roll.energy() + coupled.energy(roll) - total));
        }
        if (roll.state().phase != Phase::rocking || error > 0.1 || coupled.state.heave <= 0 || coupled.state.pitch >= 0 ||
            side * roll.rate >= side * reference.rate) {
            throw std::runtime_error("Fifth-wheel load must exchange energy with both tractor modes and oppose the roll excursion");
        }
        std::printf("Fifth-wheel conservative split energy error %.4g J out of %.4g J\n", error, total);
        return coupled.state;
    };
    const auto left = result(-1), right = result(1);
    check("mirrored heave", left.heave, right.heave);
    check("mirrored pitch", left.pitch, right.pitch);
}

void spatial_tractor() {
    constexpr double axis = 1.35, floor = 0.5, pitch = 0.18, heave = 0.13;
    constexpr double length = 6, width = 2.4, height = 3.4, arm = -2, offset = 3.5;
    constexpr double mass = 8000, load = 80000, speed = 8;
    constexpr double object_x = 3.35, object_width = 0.2, high = 2.25;
    constexpr junction::TractorSuspensionState nose_up{heave, 0, pitch, 0, axis, floor};
    const junction::SweepBody tractor{0, 0, 0, 0, 0, 0, 0, 0, length, width, height, false, nullptr, 0};
    const auto front_at = [](double z) { return (length / 2 - (z - axis - heave) * std::sin(pitch)) / std::cos(pitch); };
    const auto slice = junction::tractor_pitch_footprint(tractor, nose_up, high, high + 0.2);
    check("pitched nose in obstacle height slab", slice.x + slice.length / 2, front_at(high));
    const auto reach = junction::tractor_pitch_footprint(tractor, nose_up);
    check("lowest tractor corner", reach.z, axis + heave - length / 2 * std::sin(pitch) + (floor - axis) * std::cos(pitch));
    check("highest tractor corner", reach.z + reach.height,
        axis + heave + length / 2 * std::sin(pitch) + (height - axis) * std::cos(pitch));
    const junction::LongitudinalCrush damage{0.4, 0.15};
    const auto outline = damage.outline(length, width);
    auto crushed = tractor;
    crushed.outline = outline.data();
    crushed.vertex_count = outline.size() / 2;
    const auto crumpled = junction::tractor_pitch_footprint(crushed, nose_up, high, high + 0.2);
    check("shortened front remains shortened when pitched", slice.x + slice.length / 2 - crumpled.x - crumpled.length / 2,
        damage.front / std::cos(pitch));

    constexpr junction::TrailerRollSpec support{1.65, axis, 18000, 320000, 0, 0.44, 0.25, 0.65, 1.8, true};
    constexpr junction::VerticalHitchSpec vertical{1, 0, 1, 0, 1, 0, 23500, floor};
    using Row = std::array<double, junction::physics_body_stride>;
    const auto collide = [&](bool enabled, double elevation, junction::TractorSuspensionState start, double drive, double obstacle_x) {
        junction::PhysicsWorld world;
        world.set_ids({u"tractor", u"trailer", u"object"});
        const Row front{1, 0, 0, 0, 0, drive, 0, 0, 0, length, width, height, 1 / mass, 1 / 23000.0, 0, -1, 0, 0, 0};
        const Row rear{1, arm * std::cos(start.pitch) - offset, 0, 0, 0, drive, 0, 0, 0, 8, width, height,
            1 / 12000.0, 1 / 60000.0, 0, -1, 0, 0, 0};
        const Row obstacle{1, obstacle_x, 0, elevation, 0, 0, 0, 0, 0, object_width, 1.0, 0.2, 0, 0, 1, -1, 0, 0, 0};
        std::array<double, 3 * junction::physics_body_stride> rows{};
        std::copy(front.begin(), front.end(), rows.begin());
        std::copy(rear.begin(), rear.end(), rows.begin() + front.size());
        std::copy(obstacle.begin(), obstacle.end(), rows.begin() + 2 * front.size());
        world.sync(rows.data());
        world.add_articulation(0, 1, arm, offset, -2, 100000, false, 0.9);
        world.set_trailer_roll(1, support, load, {});
        auto spring = vertical;
        if (!enabled) spring.collision_floor.reset();
        world.set_vertical_hitch(0, spring, start);
        const auto point = *world.articulation_hitch(0);
        if (enabled) {
            check("physical pitch pin arm", point.tractor_point[0], arm * std::cos(start.pitch));
            check("physical pitch pin elevation", point.tractor_point[2], axis + start.heave + arm * std::sin(start.pitch));
        }
        const auto& output = world.step_world(0.09, 0.002, false);
        std::optional<junction::PhysicsWorld::ContactRow> first;
        for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
            if (output[i] != 0 || output[i + 1] != 0 || output[i + 2] != 2) continue;
            first.emplace();
            std::copy_n(output.begin() + i, first->size(), first->begin());
            break;
        }
        const auto hitch = *world.articulation_hitch(0);
        check("pitch-aware horizontal pin closure", hitch.tractor_point[0], hitch.trailer_point[0]);
        check("pitch-aware horizontal pin velocity", hitch.tractor_velocity[0], hitch.trailer_velocity[0]);
        return std::pair{first, world.tractor_suspension_state(0)->pitch_rate};
    };
    const auto legacy_hit = collide(false, 0.30, nose_up, speed, object_x).first;
    const auto clearance = collide(true, 0.30, nose_up, speed, object_x).first;
    if (!legacy_hit || clearance) throw std::runtime_error("A low obstacle must pass beneath the raised tractor nose");
    auto nose_down = nose_up;
    nose_down.pitch = -pitch;
    const auto [low_hit, low_rate] = collide(true, 0.30, nose_down, speed, object_x);
    if (!low_hit || !(low_rate < -0.1)) throw std::runtime_error("The same obstacle must hit the lowered nose and apply negative pitch torque");
    const auto [high_hit, pitched_rate] = collide(true, high, nose_up, speed, object_x);
    if (!high_hit || !(pitched_rate > 0.1)) throw std::runtime_error("An elevated impact must excite tractor pitch");
    const double expected = (object_x - object_width / 2 - front_at(high)) / speed;
    if (std::abs((*high_hit)[3] - expected) > 3e-6) throw std::runtime_error("The tractor must hit at the projected height slice");
    if (std::abs((*high_hit)[6] - high) > 1e-4) throw std::runtime_error("Pitch impact must use the height of the forward contact witness");
    const auto [swing_hit, swing_rate] = collide(true, high, {heave, 0, pitch, -1.8, axis, floor}, 0,
        front_at(high) + object_width / 2 + 0.008);
    if (!swing_hit || !((*swing_hit)[12] > 0.3 && swing_rate > -1.8)) {
        throw std::runtime_error("A stationary tractor must contact an obstacle through nose pitch alone");
    }
    constexpr double heave_entry = 0.0008, horizontal_entry = 0.0012;
    const auto rising_hit = collide(true, height + heave_entry, {0, 1, 0, 0, axis, floor}, speed,
        length / 2 + object_width / 2 + speed * horizontal_entry).first;
    if (!rising_hit || std::abs((*rising_hit)[3] - horizontal_entry) > 1e-7) {
        throw std::runtime_error("Vertical entry must preserve a collision within the same substep");
    }
    std::printf("Pitched tractor impact at %.3f ms and %.4f m; pitch-only contact at %.3f ms; heave entry contact at %.3f ms\n",
        1000 * (*high_hit)[3], (*high_hit)[6], 1000 * (*swing_hit)[3], 1000 * (*rising_hit)[3]);
}

void overhead_box() {
    constexpr double rise = 1.5, gap = 0.003, roof = 3.4, beam_x = 1, rebound = 0.15;
    constexpr double mass = 8000, inertia = 23500, hitch_x = -2, trailer_pin_x = 3.5;
    constexpr junction::TrailerRollSpec support{1.65, 1.35, 18000, 320000, 0, 0.44, 0.25, 0.65, 1.8, true};
    constexpr junction::VerticalHitchSpec vertical{1, 0, 1, 0, 1, 0, inertia, 0.5};
    using Row = std::array<double, junction::physics_body_stride>;
    for (const bool beam_first : {false, true}) {
        const std::size_t front = beam_first ? 1 : 0, rear = front + 1, beam = beam_first ? 0 : 2;
        junction::PhysicsWorld world;
        world.set_ids(beam_first ? std::vector<std::u16string>{u"beam", u"tractor", u"trailer"} :
            std::vector<std::u16string>{u"tractor", u"trailer", u"beam"});
        std::array<double, 3 * junction::physics_body_stride> rows{};
        const auto place = [&](std::size_t i, const Row& row) { std::copy(row.begin(), row.end(), rows.begin() + i * row.size()); };
        place(front, {1, 0, 0, 0, 0, 0, 0, 0, 0, 6, 2.4, roof, 1 / mass, 1 / 23000.0, 0, -1, 0, 0, 0});
        place(rear, {1, hitch_x - trailer_pin_x, 0, 0, 0, 0, 0, 0, 0, 8, 2.4, roof,
            1 / 12000.0, 1 / 60000.0, 0, -1, 0, 0, 0});
        place(beam, {1, beam_x, 0, roof + gap, 0, 0, 0, 0, 0, 1, 1.7, 0.2, 0, 0, 1, -1, 0, 0, 0});
        world.sync(rows.data());
        world.add_articulation(front, rear, hitch_x, trailer_pin_x, -2, 100000, false, 0.9, std::nullopt, true);
        world.set_trailer_roll(rear, support, 80000, {});
        world.set_vertical_hitch(front, vertical, {0, rise, 0, 0});
        std::array<double, junction::physics_damage_input> damage{};
        damage[0] = 1;
        damage[2] = mass;
        damage[3] = 23000;
        for (std::size_t zone = 0; zone < 4; ++zone) {
            damage[19 + 3 * zone] = 200000;
            damage[20 + 3 * zone] = 1;
        }
        world.set_damage(front, damage.data(), damage.size());
        std::array<double, 6> settings{};
        settings[0] = 1;
        world.begin_step(rebound, 0, true, nullptr, 0, settings.data());
        const auto& output = world.step_world(0.003, 0.001, false);
        const double* contact = nullptr;
        for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
            if (output[i] != 0 || output[i + 16] != junction::physics_contact_spatial_box) continue;
            contact = output.data() + i;
            break;
        }
        if (!contact) throw std::runtime_error("A rising tractor roof must hit the overhead box with zero planar motion");
        check("overhead normal X", contact[7], 0);
        check("overhead normal Y", contact[8], 0);
        check("overhead normal Z follows pair orientation", contact[26], beam_first ? -1 : 1);
        check("overhead contact lever", contact[4], beam_x);
        if (std::abs(contact[3] - gap / rise) > 1e-6) throw std::runtime_error("The overhead impact must occur at vertical entry");
        constexpr double expected = (1 + rebound) * rise / (1 / mass + beam_x * beam_x / inertia);
        if (std::abs(contact[10] - expected) > 0.1) throw std::runtime_error("Overhead impulse must use both heave and pitch inertia");
        constexpr double dissipated = 0.5 * expected * rise * (1 - rebound);
        if (std::abs(contact[13] - dissipated) > 0.1 || contact[29] != 0 || contact[35] != 0) {
            throw std::runtime_error("Vertical collision work belongs in the energy ledger without horizontal crush");
        }
        const auto motion = world.tractor_suspension_state(front).value();
        if (std::abs(motion.heave_rate - (rise - expected / mass)) > 2e-5 ||
            std::abs(motion.pitch_rate + beam_x * expected / inertia) > 2e-5) {
            throw std::runtime_error("The overhead impact must put the predicted impulse into heave and pitch");
        }
        const auto pin = world.articulation_hitch(front).value();
        check("overhead impact preserves fifth-wheel position", pin.tractor_point[0], pin.trailer_point[0]);
        check("overhead impact preserves fifth-wheel velocity", pin.tractor_velocity[0], pin.trailer_velocity[0]);
        if (!beam_first) std::printf("Overhead box at %.3f ms, impulse %.1f N s, heave %.3f m/s, pitch %.3f rad/s\n",
            1000 * contact[3], contact[10], motion.heave_rate, motion.pitch_rate);
    }
}

void body_road_contact() {
    constexpr double mass = 8000, rear_mass = 12000, height = 3.4, width = 2.4;
    constexpr double road_z = 6, floor = 0.5, drop_speed = 2, drive = 12, tractor_pin = -2, trailer_pin = 3.5;
    constexpr junction::TrailerRollSpec support{1.65, 1.35, 18000, 320000, 0, 0.44, 0.25, 0.65, 1.8, true};
    constexpr junction::VerticalHitchSpec vertical{1, 0, 1, 0, 1, 0, 23500, floor};
    using Row = std::array<double, junction::physics_body_stride>;
    for (const double friction : {0.0, 0.55}) {
        junction::PhysicsWorld world;
        world.set_ids({u"tractor", u"trailer"});
        const Row tractor{1, 0, 0, road_z, 0, drive, 0, 0, 0, 6, width, height, 1 / mass, 1 / 23000.0, 0, -1, 0, friction, 0};
        const Row trailer{1, tractor_pin - trailer_pin, 0, road_z, 0, drive, 0, 0, 0, 8, width, height,
            1 / rear_mass, 1 / 60000.0, 0, -1, 0, friction, 0};
        std::array<double, 2 * junction::physics_body_stride> rows{};
        std::copy(tractor.begin(), tractor.end(), rows.begin());
        std::copy(trailer.begin(), trailer.end(), rows.begin() + tractor.size());
        world.sync(rows.data());
        world.add_articulation(0, 1, tractor_pin, trailer_pin, -2, 100000, false, 0.9, std::nullopt, false, true);
        world.set_trailer_roll(1, support, 80000, {});
        world.set_vertical_hitch(0, vertical, {-floor + 0.004, -drop_speed, 0, 0});
        std::array<double, 6> settings{};
        world.begin_step(0, 0, true, nullptr, 0, settings.data());
        world.step_world(0.002, 0.001, false);
        const auto& load = world.road_load(0).value();
        if (world.road_load(1) || world.road_impacts().size() != 2) {
            throw std::runtime_error("Only the two endpoints of the level tractor should touch the road");
        }
        for (const auto& impact : world.road_impacts()) {
            check("road datum", impact.point[2], road_z);
            check("tractor touchdown substep", impact.time, 0.002);
        }
        if (std::abs(load.normal_impulse - mass * drop_speed) > 0.01 ||
            std::abs(load.tangent_impulse - friction * load.normal_impulse) > 0.01) {
            throw std::runtime_error("The level chassis must arrest heave and respect the Coulomb disk");
        }
        const auto motion = world.tractor_suspension_state(0).value();
        if (std::abs(motion.heave_rate) > 1e-6 || std::abs(motion.pitch_rate) > 1e-6) {
            throw std::runtime_error("Both ends of the chassis must stay supported after the sliding impact");
        }
        const auto pin = world.articulation_hitch(0).value();
        check("road impulse preserves the fifth wheel", pin.tractor_velocity[0], pin.trailer_velocity[0]);
        const double speed_change = load.tangent_impulse / (mass + rear_mass);
        if (std::abs(pin.tractor_velocity[0] - (drive - speed_change)) > 1e-6 ||
            std::abs(load.energy - (0.5 * mass * drop_speed * drop_speed + load.tangent_impulse * (drive - speed_change / 2))) > 0.03) {
            throw std::runtime_error("Road work must equal the loss in chassis and coupled translation energy");
        }
        if (friction) std::printf("Level tractor touchdown: %.2f kN s normal, %.2f kN s friction, %.2f kJ lost\n",
            load.normal_impulse / 1000, load.tangent_impulse / 1000, load.energy / 1000);
    }
}

void graded_road_contact() {
    constexpr double grade = 0.13, road_z = 6, axis = 1.35, floor = 0.5, width = 2.4, roof = 3.4;
    constexpr double mass = 8000, drop_speed = 2, drive = 6, tractor_pin = -2, trailer_pin = 3.5;
    constexpr junction::TrailerRollSpec support{1.65, axis, 18000, 320000, 0, 0.44, 0.25, 0.65, 1.8, true};
    constexpr junction::VerticalHitchSpec vertical{1, 0, 1, 0, 1, 0, 23500, floor};
    using Row = std::array<double, junction::physics_body_stride>;
    for (const double slope : {grade, -grade}) {
        junction::PhysicsWorld world;
        world.set_ids({u"tractor", u"trailer"});
        const double pitch = std::atan(slope), normal_z = std::cos(pitch);
        const double rear_x = tractor_pin * normal_z - trailer_pin;
        const Row tractor{1, 0, 0, road_z, 0, drive, 0, 0, 0, 6, width, roof, 1 / mass, 1 / 23000.0, 0, -1, 0, 0, 0};
        const Row trailer{1, rear_x, 0, road_z, 0, drive, 0, 0, 0, 8, width, roof,
            1 / 12000.0, 1 / 60000.0, 0, -1, 0, 0, 0};
        std::array<double, 2 * junction::physics_body_stride> rows{};
        std::copy(tractor.begin(), tractor.end(), rows.begin());
        std::copy(trailer.begin(), trailer.end(), rows.begin() + tractor.size());
        world.sync(rows.data());
        world.add_articulation(0, 1, tractor_pin, trailer_pin, -2, 100000, false, 0.9, std::nullopt, false, true);
        world.set_trailer_roll(1, support, 80000, {});
        const double touchdown_heave = -axis + (axis - floor) / normal_z;
        world.set_vertical_hitch(0, vertical, {touchdown_heave + 0.004, -drop_speed, pitch, 0});
        world.set_articulation_road_plane(0, {{0, 0, road_z}, {slope, 0}});
        std::array<double, 6> settings{};
        world.begin_step(0, 0, true, nullptr, 0, settings.data());
        world.step_world(0.002, 0.001, false);
        const auto& load = world.road_load(0).value();
        if (world.road_impacts().size() != 2 || world.road_load(1)) throw std::runtime_error("Both ends of the tractor reach the grade together");
        for (const auto& impact : world.road_impacts()) {
            check("inclined-plane contact elevation", impact.point[2], road_z + slope * impact.point[0]);
            check("inclined-plane contact normal", impact.normal[0], -slope * normal_z);
            check("inclined-plane vertical normal component", impact.normal[2], normal_z);
            if (std::abs(impact.closing - drop_speed * normal_z) > 1e-6) {
                throw std::runtime_error("Translating along the grade should add no normal speed");
            }
        }
        if (std::abs(load.normal_impulse - mass * drop_speed / normal_z) > 0.01 || std::abs(load.energy - 16000) > 0.03) {
            throw std::runtime_error("Inclined-plane response should arrest heave and conserve work in the road-tangent coordinates");
        }
        world.read(rows.data());
        check("frictionless inclination preserves tangent motion", rows[5], drive);
        check("tractor road datum moves with the road", rows[3], road_z + slope * rows[1]);
        check("trailer road datum estimates its own grade elevation", rows[trailer.size() + 3], road_z + slope * rows[trailer.size() + 1]);
        check("vertical velocity follows lane elevation", rows[7], slope * drive);
        const auto motion = world.tractor_suspension_state(0).value();
        if (std::hypot(motion.heave_rate, motion.pitch_rate) > 1e-6) throw std::runtime_error("Chassis should remain supported on the plane");
        std::printf("Tractor on %+.0f%% grade: %.2f N s normal, %.4f normal z\n", slope * 100, load.normal_impulse, normal_z);
    }

    for (const double side : {-1.0, 1.0}) {
        constexpr double length = 8, along = 0.08;
        const double across = side * 0.05;
        junction::TrailerRoll roll(support, 80000, {0, side * 6.0}, width, roof, true);
        roll.set_road_slopes(along, across, length);
        for (int i = 0; i < 500 && !roll.grounded(); ++i) roll.advance(0.002);
        if (!roll.grounded()) throw std::runtime_error("A trailer with sufficient roll energy reaches the inclined road");
        const auto state = roll.state();
        const double base = road_z + across * roll.contact_axis_lateral();
        const junction::SweepBody body{0, 0, base, 0, 0, 0, 0, 0, length, width, roof, false, nullptr, 0};
        std::array<junction::SweepResult, 2> hits;
        const auto count = junction::spatial_box_road_contacts({body, std::nullopt, state}, {{0, 0, road_z}, {along, across}}, hits);
        if (count != 1) throw std::runtime_error("The trailer corner must touch the grade without requiring extra roll");
        check("rocking corner remains on the plane", hits[0].depth, 0);
        check("rocking corner at uphill end", hits[0].x, length / 2);
        if (side > 0) std::printf("Trailer first corner on the plane at %.2f degrees\n", std::abs(state.angle) * 180 / std::acos(-1.0));
    }
}

void banked_road_contact() {
    constexpr double grade = 0.08, bank = 0.12, length = 8, width = 2.4, roof = 3.4;
    constexpr junction::TrailerRollSpec support{1.65, 1.35, 18000, 320000, 0, 0.44, 0.25, 0.65, 1.8, true};
    double first_angle = 0;
    for (const double side : {1.0, -1.0}) {
        const junction::ArticulationRoadPlane surface{{0, 0, 6}, {grade, side * bank}, true};
        const double slope = surface.gradient.y;
        const double bank_angle = std::atan(slope);
        const auto width_at_wheel = support.track / 2 * std::cos(bank_angle);
        junction::TrailerRoll roll(support, 80000, {0, side * 6.0}, width, roof, true);
        roll.set_road_bank(bank_angle);
        roll.set_road_slopes(grade, slope, length);
        const auto initial = roll.state();
        check("axle inclination follows the mapped bank", initial.axle_angle, bank_angle);
        for (const double wheel : {-1.0, 1.0}) {
            check("both tyre contacts lie on the bank before lift", std::sin(initial.axle_angle) * wheel * support.track / 2,
                surface.height(0, wheel * width_at_wheel) - surface.origin[2]);
        }
        for (int i = 0; i < 500 && !roll.grounded(); ++i) {
            roll.advance(0.002);
            const auto state = roll.state();
            if (state.phase == junction::TrailerRollPhase::suspension) continue;
            const auto [y, z] = state.contact_pivot();
            check("outer tyre remains fixed on the inclined plane", z, surface.height(0, y) - surface.origin[2]);
            check("the downhill tyre is the pivot", y, -side * width_at_wheel);
        }
        if (!roll.grounded()) throw std::runtime_error("Banked trailer must reach its downhill ground contact");
        const auto result = roll.state();
        const junction::SweepBody body{0, 0, surface.origin[2], 0, 0, 0, 0, 0, length, width, roof, false, nullptr, 0};
        std::array<junction::SweepResult, 2> hits;
        if (junction::spatial_box_road_contacts({body, std::nullopt, result}, surface, hits) != 1) {
            throw std::runtime_error("Expected the uphill, downhill-side trailer corner on the bank");
        }
        const auto& hit = hits[0];
        check("the first trailer corner touches without penetrating the bank", hit.depth, 0);
        check("contact is at the uphill end", hit.x, length / 2);
        check("downhill corner meets the bank", side * hit.y < -width_at_wheel ? 1 : 0, 1);
        check("contact elevation lies on surveyed bank", hit.z, surface.height(hit.x, hit.y));
        if (side > 0) first_angle = result.angle;
        else check("mirrored bank and roll give the opposite contact angle", result.angle, -first_angle);
        junction::TrailerRoll restored(support, 80000, result, width, roof, true);
        restored.set_road_slopes(grade, slope, length);
        check("restored body retains absolute roll angle", restored.state().angle, result.angle);
        check("restored axle retains its road-bank tilt", restored.state().axle_angle, result.axle_angle);
    }
    std::printf("Mirrored 12%% banks keep the outside tyre on the surface up to %.2f degrees world roll\n",
        first_angle * 180 / std::acos(-1.0));
}

void static_tilt_table() {
    constexpr double weight = 80000, bank = 0.2, lean = 0.05, axis = 1.2, offset = 0.4, track = 2;
    junction::TrailerRollSpec spec{track, axis, 18000, weight * offset * std::sin(bank + lean) / lean,
        0, 0.44, 0.25, 0.65, axis + offset};
    const auto positive = junction::trailer_static_tilt(spec, weight, bank).value();
    const auto negative = junction::trailer_static_tilt(spec, weight, -bank).value();
    const double normal = weight * std::cos(bank);
    const double transfer = (weight * axis * std::sin(bank) + spec.stiffness * lean) / track;
    check("suspension lean balances tilted sprung weight", positive.suspension_angle, lean);
    check("tilt unloads the uphill tyre", positive.wheel_loads[0], normal / 2 - transfer);
    check("sum is the table-normal weight", positive.wheel_loads[0] + positive.wheel_loads[1], normal);
    check("mirrored static lean", negative.suspension_angle, -lean);
    check("mirrored table swaps the tyre loads", negative.wheel_loads[1], positive.wheel_loads[0]);
    if (positive.wheel_lift || negative.wheel_lift) throw std::runtime_error("Both tyres must remain supported at moderate tilt");

    auto stopped = spec;
    stopped.maximum_angle = lean / 2;
    const auto restrained = junction::trailer_static_tilt(stopped, weight, bank).value();
    check("static suspension stop limits angle", restrained.suspension_angle, stopped.maximum_angle);
    const double stopped_transfer = weight * (axis * std::sin(bank) + offset * std::sin(bank + stopped.maximum_angle)) / track;
    check("roll stop transmits overturning moment", restrained.wheel_loads[0], normal / 2 - stopped_transfer);

    spec.center_of_mass_height = axis;
    const double limit = std::atan((track / 2) / axis);
    const auto before = junction::trailer_static_tilt(spec, weight, limit - 1e-5).value();
    const auto after = junction::trailer_static_tilt(spec, weight, limit + 1e-5).value();
    if (before.wheel_lift || !(before.wheel_loads[0] > 0) || !after.wheel_lift) {
        throw std::runtime_error("Rigid-center tilt must bracket the analytical lift angle");
    }
    check("unloaded tyre has zero normal force", after.wheel_loads[0], 0);
    check("no spring lean when the weight acts at its center", before.suspension_angle, 0);
    spec.center_of_mass_height = axis - offset;
    const auto below = junction::trailer_static_tilt(spec, weight, bank).value();
    if (!(below.suspension_angle < 0)) throw std::runtime_error("Below-axis sprung center must lean uphill");
    check("uphill lean balances spring and gravity", spec.stiffness * below.suspension_angle,
        -weight * offset * std::sin(bank + below.suspension_angle));
    std::printf("Static tilt table: %.3f deg spring lean at %.3f deg bank, rigid-center lift %.3f deg\n",
        lean * 180 / std::acos(-1.0), bank * 180 / std::acos(-1.0), limit * 180 / std::acos(-1.0));
}

void profiled_road_contact() {
    constexpr double rise = 0.12, floor = 0.5, mass = 8000, width = 2.4, roof = 3.4;
    const junction::ArticulationRoadStrip crest{{0, 0}, {1, 0}, 0, false, {{-20, -20 * rise}, {0, 0}, {20, -20 * rise}}};
    const junction::TractorSuspensionState pitch{0, 0, 0, 0, 1.35, floor};
    junction::SweepBody box{-1, 0, -floor, 0, 3, 0, 0, 0, 6, width, roof, false, nullptr, 0};
    std::array<junction::SweepResult, 2> hits;
    for (double speed : {-3.0, 3.0}) {
        box.vx = speed;
        if (junction::spatial_box_road_contacts({box, pitch}, crest, hits) != 1) {
            throw std::runtime_error("The interior of the tractor floor touches the crest before either end");
        }
        check("ridge witness is inside the body footprint", hits[0].x, 0);
        check("ridge witness is laterally centered", hits[0].y, 0);
        check("ridge touches without penetration", hits[0].depth, 0);
        check("ridge normal faces the approach", hits[0].normal.x, -std::copysign(rise / std::hypot(rise, 1.0), speed));
    }
    auto sag = crest;
    sag.stations.front()[1] *= -1;
    sag.stations.back()[1] *= -1;
    box.z = 4 * rise - floor + 0.1;
    if (junction::spatial_box_road_contacts({box, pitch}, sag, hits)) {
        throw std::runtime_error("A sag should stay clear when both ends are clear");
    }

    constexpr junction::TrailerRollSpec support{1.65, 1.35, 18000, 320000, 0, 0.44, 0.25, 0.65, 1.8, true};
    constexpr junction::VerticalHitchSpec vertical{100, 0, 1000, 0, 1000, 0, 23500, floor};
    using Row = std::array<double, junction::physics_body_stride>;
    const Row tractor{1, 5.5, 0, 0, 0, 0, 0, 0, 0, 6, width, roof, 1 / mass, 1 / 23000.0, 0, -1, 0, 0, 0};
    const Row trailer{1, 0, 0, 0, 0, 0, 0, 0, 0, 8, width, roof, 1 / 12000.0, 1 / 60000.0, 0, -1, 0, 0, 0};
    std::array<double, 2 * junction::physics_body_stride> rows{};
    std::copy(tractor.begin(), tractor.end(), rows.begin());
    std::copy(trailer.begin(), trailer.end(), rows.begin() + tractor.size());
    junction::PhysicsWorld world;
    world.set_ids({u"tractor", u"trailer"});
    world.sync(rows.data());
    world.add_articulation(0, 1, -2, 3.5, -2, 100000, false, 0.9, std::nullopt, false, true);
    world.set_trailer_roll(1, support, 80000, {0, 4});
    world.set_vertical_hitch(0, vertical, {0, 0, -std::atan(rise), 0});
    world.set_articulation_road_strip(0, crest, 1.5, 1.5);
    world.read(rows.data());
    check("trailer datum uses its axle behind the ridge", rows[trailer.size() + 3], -2 * rise);
    check("tractor datum uses axles beyond the ridge", rows[3], -5.5 * rise);
    check("tractor suspension follows the chord between its axles", world.tractor_road_pitch(0), -std::atan(rise));
    std::array<double, 6> settings{};
    world.begin_step(0, 0, true, nullptr, 0, settings.data());
    for (int i = 0; i < 250; ++i) {
        world.step_world(0.002, 0.002, false);
        for (const auto& impact : world.road_impacts()) {
            if (impact.body != 1) continue;
            check("rolling trailer contacts the interior ridge", impact.point[0], 0);
            check("rolling trailer contact is at the ridge elevation", impact.point[2], 0);
            if (!(impact.normal_impulse > 100 && impact.energy > 0 && std::isfinite(impact.energy))) {
                throw std::runtime_error("Trailer ridge strike did not produce a dissipative normal impact impulse");
            }
            world.read(rows.data());
            const auto [side, height] = world.trailer_roll_state(1)->contact_pivot();
            const auto* rear = rows.data() + trailer.size();
            const double yaw = rear[4], axle_x = rear[1] - 2 * std::cos(yaw) - side * std::sin(yaw);
            const double axle_y = rear[2] - 2 * std::sin(yaw) + side * std::cos(yaw);
            check("outside tyre remains on its own road span", rear[3] + height, crest.plane_at(axle_x, axle_y).height(axle_x, axle_y));
            std::printf("Interior trailer strike on 12%% crest at %.3f s, %.2f N s\n", (i + 1) * 0.002, impact.normal_impulse);
            return;
        }
    }
    throw std::runtime_error("The rolling body must strike the road at its interior ridge");
}

void profiled_road_axle_direction() {
    constexpr double front_axle = 1.8, rear_axle = 1.8, trailer_axle = -2;
    constexpr double tractor_pin = -2, trailer_pin = 3.5, floor = 0.5;
    const junction::ArticulationRoadStrip crest{{0, 0}, {1, 0}, 0, true, {{-20, -2}, {0, 0}, {20, -4}}};
    constexpr junction::TrailerRollSpec support{1.65, 1.35, 18000, 320000, 0, 0.44, 0.25, 0.65, 1.8, true};
    constexpr junction::VerticalHitchSpec vertical{100, 0, 1000, 0, 1000, 0, 23500, floor};
    using Row = std::array<double, junction::physics_body_stride>;
    for (double speed : {6.0, -6.0}) {
        for (bool trailer_at_crest : {false, true}) {
            const double tractor_x = trailer_at_crest ? -trailer_axle + trailer_pin - tractor_pin : rear_axle;
            const double trailer_x = tractor_x + tractor_pin - trailer_pin;
            const Row tractor{1, tractor_x, 0, 0, 0, speed, 0, 0, 0, 6, 2.4, 3.4, 1 / 8000.0, 1 / 23000.0, 0, -1, 0, 0, 0};
            const Row trailer{1, trailer_x, 0, 0, 0, speed, 0, 0, 0, 8, 2.4, 3.4, 1 / 12000.0, 1 / 60000.0, 0, -1, 0, 0, 0};
            std::array<double, 2 * junction::physics_body_stride> rows{};
            std::copy(tractor.begin(), tractor.end(), rows.begin());
            std::copy(trailer.begin(), trailer.end(), rows.begin() + tractor.size());
            junction::PhysicsWorld world;
            world.set_ids({u"tractor", u"trailer"});
            world.sync(rows.data());
            world.add_articulation(0, 1, tractor_pin, trailer_pin, trailer_axle, 100000, false, 0, std::nullopt, false, true);
            world.set_trailer_roll(1, support, 80000, {});
            world.set_vertical_hitch(0, vertical, {});
            world.set_articulation_road_strip(0, crest, front_axle, rear_axle);
            world.read(rows.data());
            const double grade_at_break = speed < 0 ? 0.1 : -0.2;
            const double tractor_grade = trailer_at_crest ? -0.2 : (grade_at_break - 0.2) / 2;
            check("tractor vertical speed uses the moving axle's side of the break", rows[7], tractor_grade * speed);
            check("trailer vertical speed uses the moving axle's side of the break", rows[tractor.size() + 7],
                (trailer_at_crest ? grade_at_break : 0.1) * speed);
        }
    }
}

void trailer_pitch_geometry() {
    constexpr double roof = 3.1, floor = 0.6, bar = roof + 0.25, rate = 0.25, axle = -2;
    const junction::SweepBody trailer{0, 0, 0, 0, 0, 0, 0, 0, 8, 2.4, roof, false, nullptr, 0};
    const junction::SweepBody obstacle{3.65, 0, bar, 0, 0, 0, 0, 0, 2.2, 4, 0.3, false, nullptr, 0};
    const junction::TrailerRollState roll{0, 0, 1.35, {}, floor};
    const junction::SpatialContactShape target{obstacle, std::nullopt, std::nullopt};
    const junction::SpatialContactShape level{trailer, std::nullopt, roll};
    const junction::TrailerRoadPitch pitch{0, rate, axle};
    const junction::SpatialContactShape moving{trailer, std::nullopt, roll, nullptr, pitch};
    junction::SweepResult hit;
    if (junction::sweep_spatial_boxes(level, target, 0.5, hit) ||
        !junction::sweep_spatial_boxes(moving, target, 0.5, hit)) {
        throw std::runtime_error("A pitch-only collision should reach the overhead bar");
    }
    const double arm = trailer.length / 2 - axle;
    const double analytic = (std::asin(bar / std::hypot(arm, roof)) - std::atan2(roof, arm)) / rate;
    if (std::abs(hit.time - analytic) > 2e-6 || !hit.normal_z || *hit.normal_z < 0.999) {
        throw std::runtime_error("Trailer pitch sweep disagrees with the analytical first roof contact");
    }
    check("pitch anchor stays at the axle", pitch.point(roll, {axle, 0, 0})[0], axle);
    const auto span = junction::spatial_box_footprint(moving, bar, bar + 0.3, analytic + 0.02);
    if (!(span.length > 0 && span.length < 1 && span.height > 0 && span.x > 3)) {
        throw std::runtime_error("Height clipping should leave only the tilted roof near the trailer nose");
    }
    std::printf("Trailer pitch-only roof impact at %.3f ms (analytic %.3f ms)\n", hit.time * 1000, analytic * 1000);
}

void dynamic_roll_hitch() {
    constexpr double tractor_inertia = 15000, trailer_inertia = 18000, frequency2 = 25;
    constexpr double coupling = 600000, damper = 25000, axis = 0.78;
    constexpr junction::TrailerRollSpec trailer_spec{2, 1.35, trailer_inertia, trailer_inertia * frequency2, 0, 0.44, 0};
    constexpr junction::RollHitchSpec damped{coupling, damper, axis};
    constexpr double trailer_load = 80000, initial = 0.06, duration = 0.48;
    {
        junction::TrailerRoll roll(trailer_spec, trailer_load, {0.07, 0.19});
        constexpr double tractor_angle = -0.02, initial_rate = -0.11, dt = 0.002;
        double tractor_rate = initial_rate;
        const double inverse_inertia = 1 / tractor_inertia + 1 / trailer_inertia;
        const double moment = coupling * (roll.angle - tractor_angle) + damper * (roll.rate - tractor_rate);
        const double impulse = moment * (-std::expm1(-dt * damper * inverse_inertia)) / (damper * inverse_inertia);
        const double initial_trailer_rate = roll.rate;
        damped.kick(tractor_angle, tractor_rate, tractor_inertia, roll, dt);
        check("roll hitch dashpot impulse", tractor_inertia * (tractor_rate - initial_rate), impulse);
        check("roll hitch equal and opposite impulse", trailer_inertia * (roll.rate - initial_trailer_rate), -impulse);
    }
    {
        junction::VehicleState tractor;
        constexpr double mass = 8000, track = 2, stiffness = tractor_inertia * frequency2, damping = 30000, dt = 0.002;
        tractor.spec = {mass, 28000, 2, 1.5, 3.5, track, 1.3, 0.4, 0.6, 0.6,
            180000, 0.55, 0, 0, 0, 0, 200000, 320000, 0, 0, 25000, stiffness, damping, tractor_inertia};
        tractor.env = {0.8, 0.8, 0, 0, 0, 0};
        tractor.static_axle_loads = junction::VehicleAxleLoads{60000, 90000};
        tractor.hitch_roll_axis_height = axis;
        tractor.roll = 0.05;
        tractor.roll_rate = 0.1;
        tractor.ay = 1.2;
        const double support_moment = stiffness * tractor.roll + damping * tractor.roll_rate + mass * tractor.ay * axis;
        std::array<double, junction::rigid_body_stride> pose{0, 0, 0, 0, 20};
        tractor.step(pose.data(), dt, 0, false);
        const auto load = [&](unsigned wheel) { return tractor.output[junction::vehicle_wheel_output_offset + wheel * junction::vehicle_wheel_stride]; };
        check("sprung roll moment contributes to the lateral tyre load transfer", (load(1) + load(3) - load(0) - load(2)) * track / 2,
            support_moment);
        check("roll transfer preserves tractor weight support", load(0) + load(1) + load(2) + load(3), 150000);
    }
    for (const double direction : {-1.0, 1.0}) {
        const auto trial = [&](double step, double damping) {
            constexpr double trailer_pin = 3, tractor_pin = -2;
            using Row = std::array<double, junction::physics_body_stride>;
            const Row tractor{1, 0, 0, 0, 0, 0, 0, 0, 0, 6, 2.4, 3.5, 1 / 8000.0, 1 / 28000.0, 0, -1};
            const Row trailer{1, tractor_pin - trailer_pin, 0, 0, 0, 0, 0, 0, 0, 8, 2.4, 3.5, 1 / 12000.0, 1 / 60000.0, 0, -1};
            std::array<double, 2 * junction::physics_body_stride> poses{};
            std::copy(tractor.begin(), tractor.end(), poses.begin());
            std::copy(trailer.begin(), trailer.end(), poses.begin() + tractor.size());
            junction::PhysicsWorld world;
            world.set_ids({u"tractor", u"trailer"});
            world.sync(poses.data());
            world.add_articulation(0, 1, tractor_pin, trailer_pin, -2, 400000, false);
            world.set_trailer_roll(1, trailer_spec, trailer_load, {direction * initial, 0});
            std::array<double, 2 * junction::vehicle_input_stride> input{1, 8000, 28000, 2, 1.5, 3.5, 2, 1.3, 0.4,
                0.6, 0.6, 180000, 0.55, 0, 0, 0, 0, 200000, 320000, 0, 0, 25000, tractor_inertia * frequency2, 0, tractor_inertia};
            const double tractor_initial = -direction * initial * trailer_inertia / tractor_inertia;
            input[30] = tractor_initial;
            world.sync_vehicles(input.data());
            world.set_roll_hitch(0, {coupling, damping, axis});
            const double settings[6]{};
            world.begin_step(0, 0, false, nullptr, 0, settings);
            const auto energy = [&](double a, double u, double b, double v) {
                return (tractor_inertia * (u * u + frequency2 * a * a) + trailer_inertia * (v * v + frequency2 * b * b) +
                    coupling * (b - a) * (b - a)) / 2;
            };
            const double initial_energy = energy(tractor_initial, 0, direction * initial, 0);
            world.step_world(duration, step, false);
            const auto front = *world.tractor_roll_state(0);
            const auto rear = *world.trailer_roll_state(1);
            const auto hitch = *world.articulation_hitch(0);
            check("streamed fifth-wheel moment", *hitch.roll_moment, coupling * (rear.angle - front.angle) + damping * (rear.rate - front.rate));
            check("weighted mean roll remains zero", tractor_inertia * front.angle + trailer_inertia * rear.angle, 0);
            if (damping > 0) {
                if (!(energy(front.angle, front.rate, rear.angle, rear.rate) < initial_energy * 0.65)) {
                    throw std::runtime_error("The roll hitch damper must remove relative-mode energy");
                }
            } else if (std::abs(energy(front.angle, front.rate, rear.angle, rear.rate) / initial_energy - 1) > 2e-4) {
                throw std::runtime_error("Undamped roll hitch should conserve energy within splitting error");
            }
            const double frequency = std::sqrt(frequency2 + coupling * (1 / tractor_inertia + 1 / trailer_inertia));
            const double expected = direction * initial * std::cos(duration * frequency);
            return std::abs(rear.angle - expected);
        };
        const double coarse = trial(0.002, 0), fine = trial(0.001, 0);
        if (!(fine < coarse / 3.5 && fine < 1e-5)) throw std::runtime_error("Roll hitch should converge toward the analytic mode");
        trial(0.002, damper);
        if (direction > 0) std::printf("Roll hitch normal mode error %.3g rad at 2 ms, %.3g rad at 1 ms\n", coarse, fine);
    }
}

void roll_hitch_free_travel() {
    constexpr double tractor_inertia = 15000, trailer_inertia = 18000, spring = 600000;
    constexpr double gap = 0.020, launch_rate = 0.40, loaded_sample = 0.18, unloaded_sample = 0.48;
    constexpr double inverse = 1 / tractor_inertia + 1 / trailer_inertia;
    constexpr junction::TrailerRollSpec spec{2, 1.35, trailer_inertia, 0, 0, 0.5, 0};
    constexpr junction::RollHitchSpec elastic{spring, 0, 0.78, gap};
    constexpr junction::RollHitchSpec damped{spring, 15000, 0.78, gap};
    const double natural_frequency = std::sqrt(spring * inverse);
    const double engagement = gap / launch_rate;
    const double compression = launch_rate * std::sin(natural_frequency * (loaded_sample - engagement)) / natural_frequency;
    const double exact = gap + compression;
    const double initial_energy = launch_rate * launch_rate / (2 * inverse);

    for (const double sign : {-1.0, 1.0}) {
        const auto trial = [&](double step, const junction::RollHitchSpec& hitch) {
            double front = 0, front_rate = -sign * launch_rate * trailer_inertia / (tractor_inertia + trailer_inertia);
            junction::TrailerRoll rear(spec, 80000, {0, front_rate + sign * launch_rate});
            const int steps = static_cast<int>(std::lround(unloaded_sample / step));
            const int sample = static_cast<int>(std::lround(loaded_sample / step));
            double loaded_angle = 0;
            const auto energy = [&] {
                const double rate = rear.rate - front_rate;
                return rate * rate / (2 * inverse) + hitch.energy(rear.angle - front);
            };
            for (int i = 0; i < steps; ++i) {
                hitch.kick(front, front_rate, tractor_inertia, rear, step / 2);
                front += step * front_rate;
                rear.angle += step * rear.rate;
                hitch.kick(front, front_rate, tractor_inertia, rear, step / 2);
                check("roll cushioning preserves combined angular momentum", tractor_inertia * front_rate + trailer_inertia * rear.rate, 0);
                if (i + 1 == sample) loaded_angle = rear.angle - front;
                if ((i + 1) * step < engagement - 1e-9) {
                    check("inside roll clearance preserves relative velocity", rear.rate - front_rate, sign * launch_rate);
                    check("inside roll clearance stores no energy", hitch.energy(rear.angle - front), 0);
                }
            }
            if (hitch.damping == 0) {
                check("the unloaded roll hitch has returned all spring energy", hitch.energy(rear.angle - front), 0);
                if (std::abs(energy() / initial_energy - 1) > 1e-4 || sign * (rear.rate - front_rate) >= 0) {
                    throw std::runtime_error("The gapped roll spring should recover its stored energy");
                }
            }
            if (hitch.damping > 0 && !(energy() < initial_energy)) {
                throw std::runtime_error("The loaded roll damper must dissipate energy");
            }
            return std::abs(sign * loaded_angle - exact);
        };
        const double coarse = trial(0.002, elastic), fine = trial(0.001, elastic);
        if (!(fine < coarse / 3.5 && fine < 1e-6)) throw std::runtime_error("Gap closure should converge toward the spring solution");
        trial(0.001, damped);

        const double angle = sign * (gap + 0.025);
        const double opening_rate = -sign * 0.20;
        check("opening roll coupling uses only its stored spring load",
            damped.torque(angle, opening_rate), sign * spring * 0.025);
        check("closed roll coupling adds damping on compression",
            damped.torque(angle, -opening_rate), sign * (spring * 0.025 + damped.damping * 0.20));
        check("free roll rate alone transmits no load", damped.torque(sign * gap / 2, -opening_rate), 0);
        if (sign > 0) std::printf("Fifth-wheel free roll: %.3f ms travel, analytic loaded angle %.7f rad, errors %.2g/%.2g rad\n",
            engagement * 1000, exact, coarse, fine);
    }
}

void drive_tandem_tyres() {
    constexpr double mass = 8000, inertia = 28000, rear_arm = 1.5, dt = 0.002;
    constexpr double speed = 20, spacing = 1.85, stiffness = 320000;
    constexpr junction::VehicleAxleLoads loads{50000, 120000};
    const double settings[6]{};
    for (const double direction : {-1.0, 1.0}) {
        const double yaw_rate = 0.2 * direction, lateral = rear_arm * yaw_rate;
        std::array<double, junction::physics_body_stride> pose{1, 0, 0, 0, 0, speed, lateral, 0, yaw_rate,
            6, 2.4, 3.5, 1 / mass, 1 / inertia, 0, -1, 0, 0.8};
        std::array<double, junction::vehicle_input_stride> controls{1, mass, inertia, 2, rear_arm, 3.5, 2, 0, 0.4,
            0.6, 0.6, 180000, 0.55, 0, 0, 0, 0, 0, stiffness, 0, 0, 25000, 0, 0, 15000};
        controls[34] = controls[35] = 0.8;
        controls[45] = 1;
        controls[47] = std::numeric_limits<double>::quiet_NaN();
        for (int corner = 0; corner < 4; ++corner) controls[49 + 4 * corner] = 1;
        const auto configure = [&](junction::PhysicsWorld& world, const std::optional<junction::DriveAxles>& previous) {
            world.set_ids({u"tractor"});
            world.sync(pose.data());
            world.sync_vehicles(controls.data());
            world.set_vehicle_static_axle_loads(0, loads);
            world.set_vehicle_drive_tandem(0, {spacing, 0.5}, previous);
            world.begin_step(0, 0, false, nullptr, 0, settings);
        };
        junction::PhysicsWorld world;
        configure(world, std::nullopt);
        world.step_world(dt, dt, true);
        world.read(pose.data());
        const auto axles = world.vehicle_drive_axles(0);
        if (!axles) throw std::runtime_error("Missing drive axles");
        const auto [front, rear] = *axles;
        const double slip = std::atan2(spacing * yaw_rate / 2, speed) * std::hypot(speed, lateral) * dt / 0.45;
        const double yaw_moment = -stiffness * slip * spacing / 2;
        check("drive axles form a tyre yaw couple", pose[8], yaw_rate + dt * yaw_moment / inertia);
        check("drive yaw couple has zero net lateral force", pose[6], lateral);
        check("drive front axle lagged slip", front.slip, slip);
        check("drive rear axle lagged slip", rear.slip, -slip);
        check("drive axle total support", front.load + rear.load, loads.rear);

        std::array<double, junction::vehicle_output_stride> outputs;
        world.read_vehicles(outputs.data());
        std::copy_n(outputs.begin() + 1, 9, controls.begin() + 25);
        junction::PhysicsWorld restored;
        configure(restored, axles);
        world.sync_vehicles(controls.data());
        world.step_world(dt, dt, true);
        restored.step_world(dt, dt, true);
        auto duplicate = pose;
        world.read(pose.data());
        restored.read(duplicate.data());
        if (pose != duplicate) throw std::runtime_error("Restored drive axle slip must continue bit-for-bit");
    }
}

void tandem_tyres() {
    constexpr double axle = -2, pin = 3.5, tractor_pin = -2, dt = 0.002;
    constexpr double track = 2, spacing = 1.6, speed = 20, stiffness = 400000;
    constexpr double mass = 12000, load = mass * 9.81 * pin / (pin - axle), yaw_speed = 0.2;
    const junction::TrailerRollSpec support{track, 1.35, 18000, 320000, 0, 0.44, 0};
    using Row = std::array<double, junction::physics_body_stride>;
    for (const double direction : {-1.0, 1.0}) {
        const double rate = direction * yaw_speed, vy = -axle * rate;
        for (const bool separate : {false, true}) {
            const Row tractor{1, pin - tractor_pin, 0, 0, 0, speed, vy + (pin - tractor_pin) * rate, 0, rate,
                4, 2.4, 3.5, 1 / 8000.0, 1 / 23500.0, 0, -1, 0, 0.8};
            const Row trailer{1, 0, 0, 0, 0, speed, vy, 0, rate, 8, 2.4, 3.5, 1 / mass, 1 / 60000.0, 0, -1, 0, 0.8};
            std::array<double, 2 * junction::physics_body_stride> rows{};
            std::copy(tractor.begin(), tractor.end(), rows.begin());
            std::copy(trailer.begin(), trailer.end(), rows.begin() + tractor.size());
            junction::PhysicsWorld world;
            world.set_ids({u"tractor", u"trailer"});
            world.sync(rows.data());
            world.add_articulation(0, 1, tractor_pin, pin, axle, stiffness, false);
            world.set_trailer_roll(1, support, load, {});
            if (separate) {
                world.set_trailer_tandem_tyres(1, {spacing, 0.4});
                const auto [front, rear] = *world.trailer_tandem_state(1);
                check("fixed tandem spacing", front.station - rear.station, spacing);
                check("fixed tandem support centroid", front.station * front.load_fraction + rear.station * rear.load_fraction, axle);
                world.set_trailer_tandem_tyres(1, {spacing, 0.5});
            }
            const double settings[6]{};
            world.begin_step(0, 0, true, nullptr, 0, settings);
            const auto& output = world.step_world(dt, dt, true);
            // At zero group-centre slip the two stations have opposite slip. Each tyre
            // carries one quarter of the group's stiffness, and the two impulses form a couple.
            const double wheel_speed_offset = track * rate / 2;
            const double slip = rate * spacing / 2;
            const double expected = -spacing * dt * stiffness / 4 *
                (std::atan2(slip, speed - wheel_speed_offset) + std::atan2(slip, speed + wheel_speed_offset));
            bool found = false;
            for (std::size_t i = 5; i < output.size(); i += junction::physics_contact_stride) {
                if (output[i] != 7 || output[i + 1] != 0) continue;
                found = true;
                check("tandem net lateral impulse", output[i + 5], 0);
                check("tandem yaw impulse from two separated tyre contacts", output[i + 6], separate ? expected : 0);
                if (separate && !(output[i + 3] < 0)) throw std::runtime_error("Tandem slip must dissipate kinetic energy");
            }
            if (!found) throw std::runtime_error("Missing tyre impulse accounting");
        }
    }
}

void sprung_tandem() {
    constexpr double mass = 12000, inertia = 120000, axle = -2, pin = 3.5, height = 1.35;
    constexpr double nominal = mass * 9.81 * pin / (pin - axle), preload = mass * 9.81 - nominal;
    constexpr double tractor_pin = -2, roof = 3.4, beam_arm = -1.5, beam_gap = 0.002, rise = 1.5;
    const junction::TrailerRollSpec support{1.65, height, 18000, 320000, 0, 0.44, 0.25, 0.65, height, true};
    const junction::VerticalHitchSpec vertical{1, 0, 1, 0, 1, 0, 23500, 0.5};
    const junction::TrailerTandemSpec tandem{1.6, 1200000, junction::TrailerTandemDynamics{28000, inertia}};
    using Row = std::array<double, junction::physics_body_stride>;
    for (const int scenario : {0, 1, 2}) {
        const bool hit_roof = scenario == 2;
        const double initial_z = scenario == 0 ? 0 : 0.3;
        const double vz = hit_roof ? rise : 0;
        const Row tractor{1, 0, 0, 0, 0, 0, 0, 0, 0, 6, 2.4, roof, 1 / 8000.0, 1 / 23500.0, 0, -1};
        const Row trailer{1, tractor_pin - pin, 0, initial_z, 0, 0, 0, vz, 0, 8, 2.4, roof,
            1 / mass, 1 / 60000.0, 0, -1};
        const Row beam{1, tractor_pin - pin + beam_arm, 0, initial_z + roof + beam_gap, 0, 0, 0, 0, 0,
            0.8, 1.7, 0.1, 0, 0, 1, -1};
        std::array<double, 3 * junction::physics_body_stride> rows{};
        std::copy(tractor.begin(), tractor.end(), rows.begin());
        std::copy(trailer.begin(), trailer.end(), rows.begin() + trailer.size());
        if (hit_roof) std::copy(beam.begin(), beam.end(), rows.begin() + 2 * beam.size());
        junction::PhysicsWorld world;
        world.set_ids(hit_roof ? std::vector<std::u16string>{u"tractor", u"trailer", u"beam"} :
            std::vector<std::u16string>{u"tractor", u"trailer"});
        world.sync(rows.data());
        world.add_articulation(0, 1, tractor_pin, pin, axle, 100000, false, 0.9, std::nullopt, true, true);
        world.set_trailer_roll(1, support, nominal, {});
        world.set_vertical_hitch(0, vertical, {});
        const junction::ArticulationRoadStrip road{{0, 0}, {1, 0}, 0, false, {{-20, 0}, {20, 0}}};
        const junction::TrailerRoadPitch previous{0, 0, 0, {}, 0, 1 / inertia, height};
        world.set_articulation_road_strip(0, road, 1.5, 1.5, true, tandem, scenario ? std::optional{previous} : std::nullopt);
        const double settings[6]{};
        const auto step = [&](double dt) -> const std::vector<double>& {
            world.begin_step(hit_roof ? 0.2 : 0, 0, false, nullptr, 0, settings);
            return world.step_world(dt, 0.002, false);
        };
        const auto axle_ratio = [&] {
            const auto axles = world.trailer_tandem_state(1).value();
            return axles[0].load_fraction + axles[1].load_fraction;
        };
        check("initial summed tyre reaction", axle_ratio(), scenario == 0 ? 1 : 0);
        if (scenario == 0) {
            step(0.4);
            world.read(rows.data());
            check("flat sprung trailer base height", rows[trailer.size() + 3], 0);
            check("flat sprung trailer pitch", world.trailer_pitch_state(1)->angle, 0);
            check("flat sprung trailer summed reaction", axle_ratio(), 1);
        } else if (!hit_roof) {
            constexpr double short_step = 0.01;
            step(short_step);
            world.read(rows.data());
            const auto near = [](double a, double b, double tolerance) { return std::abs(a - b) < tolerance; };
            if (!near(rows[trailer.size() + 7], -nominal / mass * short_step, 1e-6) ||
                !near(rows[trailer.size() + 3], initial_z - nominal / mass * short_step * short_step / 2, 1e-8) ||
                !near(world.trailer_pitch_state(1)->rate, preload * pin / inertia * short_step, 1e-6)) {
                throw std::runtime_error("Both unloaded axles should leave predictable heave and pitch under gravity and fifth-wheel preload");
            }
            check("no positive tyre load during flight", axle_ratio(), 0);
            double peak = 0;
            for (int i = 0; i < 300; ++i) {
                step(0.02);
                peak = std::max(peak, axle_ratio());
            }
            std::printf("Sprung tandem: landing reaches %.3f times static support, settled ratio %.6f\n", peak, axle_ratio());
            if (peak <= 1.2 || std::abs(axle_ratio() - 1) > 0.10) throw std::runtime_error("A dropped trailer should reload and settle");
        } else {
            const auto& output = step(0.003);
            const double* contact = nullptr;
            for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
                if (output[i] == 0 && output[i + 16] == junction::physics_contact_spatial_box) {
                    contact = output.data() + i;
                    break;
                }
            }
            if (!contact || contact[10] < 10000 || std::abs(contact[26]) < 0.999) {
                throw std::runtime_error("The rising sprung trailer must hit the overhead box with a near-vertical normal");
            }
            world.read(rows.data());
            const double vertical_speed = rows[trailer.size() + 7];
            const double pitch_rate = world.trailer_pitch_state(1)->rate;
            const double impact_arm = contact[4] - trailer[1];
            if (std::abs(vertical_speed - (rise - contact[10] / mass)) > 0.03 ||
                std::abs(pitch_rate + contact[10] * impact_arm / inertia) > 0.007) {
                throw std::runtime_error("The overhead collision must transfer its impulse into trailer heave and pitch");
            }
            std::printf("Sprung trailer roof: %.3f ms, %.2f kN s, %.3f rad/s pitch rate\n", 1000 * contact[3], contact[10] / 1000, pitch_rate);
        }
    }
}

void unsprung_tandem() {
    constexpr double mass = 12000, unsprung = 420, sprung = mass - 2 * unsprung;
    constexpr double tractor_pin = -2, axle = -2, pin = 3.5, height = 1.35, pitch_inertia = 120000;
    constexpr double nominal = mass * 9.81 * pin / (pin - axle);
    constexpr double center = -2 * unsprung * axle / sprung;
    constexpr double roof = 3.4, beam_clearance = 0.002, beam_arm = -1.5, rise = 1.5, dt = 0.00135;
    const junction::TrailerRollSpec support{1.65, height, 18000, 320000, 0, 0.44, 0.25, 0.65, height, true};
    const junction::VerticalHitchSpec vertical{1, 0, 1, 0, 1, 0, 23500, 0.5};
    const junction::TrailerTandemSpec tandem{1.6, 1200000,
        junction::TrailerTandemDynamics{28000, pitch_inertia, junction::TrailerUnsprungSpec{unsprung, 2400000, 7500}}};
    using Row = std::array<double, junction::physics_body_stride>;
    double control_speed = 0;
    junction::TrailerTandemState control_wheelsets{};
    for (const int scenario : {0, 1, 2, 3}) {
        const bool roof_impact = scenario == 3;
        const double z = scenario == 0 ? 0 : 0.28, vz = scenario >= 2 ? rise : 0;
        const Row tractor{1, 0, 0, 0, 0, 0, 0, 0, 0, 6, 2.4, roof, 1 / 8000.0, 1 / 23500.0, 0, -1};
        const Row trailer{1, tractor_pin - pin, 0, z, 0, 0, 0, vz, 0, 8, 2.4, roof, 1 / mass, 1 / 60000.0, 0, -1};
        const Row beam{1, tractor_pin - pin + beam_arm, 0, z + roof + beam_clearance, 0, 0, 0, 0, 0, 0.8, 1.7, 0.1, 0, 0, 1, -1};
        std::array<double, 3 * junction::physics_body_stride> rows{};
        std::copy(tractor.begin(), tractor.end(), rows.begin());
        std::copy(trailer.begin(), trailer.end(), rows.begin() + trailer.size());
        if (roof_impact) std::copy(beam.begin(), beam.end(), rows.begin() + 2 * beam.size());
        junction::PhysicsWorld world;
        world.set_ids(roof_impact ? std::vector<std::u16string>{u"tractor", u"trailer", u"beam"} :
            std::vector<std::u16string>{u"tractor", u"trailer"});
        world.sync(rows.data());
        world.add_articulation(0, 1, tractor_pin, pin, axle, 100000, false, 0.9, std::nullopt, true, true);
        world.set_trailer_roll(1, support, nominal, {});
        world.set_vertical_hitch(0, vertical, {});
        const junction::ArticulationRoadStrip road{{0, 0}, {1, 0}, 0, false, {{-20, 0}, {20, 0}}};
        const junction::TrailerRoadPitch previous{0, 0, center, {}, 0, 1 / pitch_inertia, height, 1 / sprung};
        junction::TrailerTandemState wheelsets{};
        for (auto& entry : wheelsets) entry.wheelset = junction::TrailerTandemAxle::Wheelset{z};
        world.set_articulation_road_strip(0, road, 1.5, 1.5, true, tandem,
            scenario ? std::optional{previous} : std::nullopt, scenario ? std::optional{wheelsets} : std::nullopt);
        const double duration = scenario ? dt : 0.20;
        const double settings[6]{};
        world.begin_step(0.2, 0, false, nullptr, 0, settings);
        const auto& contacts = world.step_world(duration, 0.002, false);
        const auto after = *world.trailer_tandem_state(1);
        world.read(rows.data());
        const double heave_speed = rows[trailer.size() + 7];
        check("sprung mass center accounts for both wheelsets", world.trailer_pitch_state(1)->axle, center);
        if (scenario == 0) {
            check("sprung chassis equilibrium with unsprung mass", heave_speed, 0);
            for (const auto& entry : after) {
                check("wheelset at static height", entry.wheelset->elevation, 0);
                check("left tyre static weight", entry.wheelset->loads[0], nominal / 4);
                check("right tyre static weight", entry.wheelset->loads[1], nominal / 4);
                check("spring carries the sprung share of the axle load", entry.wheelset->suspension_force, nominal / 2 - unsprung * 9.81);
            }
        } else if (scenario == 1) {
            double momentum = sprung * heave_speed;
            for (const auto& entry : after) {
                check("an airborne axle has no tyre reaction", entry.load_fraction, 0);
                if (!(entry.wheelset->rate < heave_speed * 4)) throw std::runtime_error("Unsprung axles must move independently after unloading");
                momentum += unsprung * entry.wheelset->rate;
            }
            if (std::abs(momentum + nominal * dt) > 0.001) {
                throw std::runtime_error("The sprung and unsprung spring impulses must cancel in total vertical momentum");
            }
        } else if (!roof_impact) {
            control_speed = heave_speed;
            control_wheelsets = after;
        } else {
            const double* event = nullptr;
            for (std::size_t i = 5; i + junction::physics_contact_stride <= contacts.size(); i += junction::physics_contact_stride) {
                if (contacts[i] == 0 && contacts[i + 16] == junction::physics_contact_spatial_box) {
                    event = contacts.data() + i;
                    break;
                }
            }
            if (!event || std::abs((control_speed - heave_speed) * sprung - event[10]) > 100) {
                throw std::runtime_error("The roof impulse must use sprung heave mass when the axles are free");
            }
            for (std::size_t i = 0; i < after.size(); ++i) {
                if (std::abs(after[i].wheelset->rate - control_wheelsets[i].wheelset->rate) > 0.015) {
                    throw std::runtime_error("An external chassis impulse must not instantly change axle velocity");
                }
            }
            std::printf("Independent wheelsets: static reactions, free vertical momentum, and %.2f kN s sprung-only roof impact passed\n", event[10] / 1000);
        }
    }
}

void vertical_road_step() {
    for (const double sign : {1.0, -1.0}) {
        constexpr double height = 0.84, bank = 0.035;
        const double before = sign > 0 ? 0 : height, after = sign > 0 ? height : 0;
        const junction::ArticulationRoadStrip road{{0, 0}, {1, 0}, bank, true,
            {{-5, before}, {0, before}, {0, after}, {5, after}}, 1.8};
        const junction::SweepBody approach{-sign, 0, 0.4, 0, 2 * sign, 0, 0, 0, 1, 1, 1.5, false, nullptr, 0};
        junction::SweepResult impact;
        if (!junction::sweep_articulation_step_face({approach}, road, 1, 0.3, impact)) {
            throw std::runtime_error("The approaching chassis must reach the finite vertical face");
        }
        if (std::abs(impact.time - 0.25) > 1e-6) throw std::runtime_error("Vertical face uses horizontal time of impact");
        check("riser surface x", impact.x, 0);
        check("riser outward normal", impact.normal.x, -sign);
        check("riser vertical impulse component", *impact.normal_z, 0);
        if (!(impact.z > approach.z && impact.z < height)) throw std::runtime_error("The contact patch must lie on the exposed height interval");
        auto probe = approach;
        probe.z = 0.91;
        if (junction::sweep_articulation_step_face({probe}, road, 1, 0.3, impact)) throw std::runtime_error("A chassis above the exposed edge must clear the riser");
        probe = approach;
        probe.y = 2.4;
        if (junction::sweep_articulation_step_face({probe}, road, 1, 0.3, impact)) throw std::runtime_error("The riser must not extend beyond its lane");
        auto bounded = road;
        bounded.step_extents.push_back({1, -1.9, 1.6});
        probe.y = 1.72;
        probe.width = 0.14;
        if (!junction::sweep_articulation_step_face({probe}, road, 1, 0.3, impact) ||
            junction::sweep_articulation_step_face({probe}, bounded, 1, 0.3, impact)) {
            throw std::runtime_error("Surveyed asymmetric lane edges must move the sidewall boundary");
        }
        probe = approach;
        probe.x = -0.49 * sign;
        std::array<junction::SweepResult, 2> contacts;
        if (junction::spatial_box_road_contacts({probe}, road, contacts)) throw std::runtime_error("Shallow side overlap must not lift the body to the high deck");
        probe = approach;
        probe.x = 0;
        check("wheel moving onto the upper deck samples the upper side", road.support(probe, {}).height, height);
        probe.vx = -probe.vx;
        check("wheel moving off the vertical edge samples the lower side", road.support(probe, {}).height, 0);
    }
    std::puts("Vertical profile: mirrored sidewall TOI, above-wall and outside-lane clearance, and no vertical snap passed");
}

void round_tyre_on_step() {
    constexpr double radius = 0.47, height = 0.12, stiffness = 2400000, damping = 7500;
    constexpr double tyre_mass = 420, mass = 12000, tractor_mass = 8000, axle = -2, pin = 3.5, spacing = 1.6;
    constexpr double nominal = mass * 9.81 * pin / (pin - axle), loaded = radius - nominal / (2 * stiffness);
    constexpr double speed = 3, distance = 0.29;
    const double envelope = std::hypot(distance, loaded - height);
    const double onset = std::sqrt(radius * radius - (loaded - height) * (loaded - height));
    const junction::TrailerUnsprungSpec tyre{tyre_mass, stiffness, damping, radius};
    junction::TrailerRollState roll;
    roll.axle_track = 1.65;
    const junction::TrailerRoadPitch pitch{0, 0, 0, {}, 0, 1 / 120000.0, 1.35};
    for (const double sign : {1.0, -1.0}) {
        const double low = sign > 0 ? 0 : height, high = sign > 0 ? height : 0;
        const junction::ArticulationRoadStrip road{{0, 0}, {1, 0}, 0, false, {{-25, low}, {0, low}, {0, high}, {25, high}}, 1.75};
        const std::vector<std::size_t> spans{1};
        const junction::TrailerTyreEdges edges{spans, radius, loaded, 0};
        junction::SweepBody sample{-sign * distance, 0, 0, 0, sign * speed, 0, 0, 0, 8, 2.4, 3.4, false, nullptr, 0};
        const auto on_edge = junction::trailer_unsprung_axle_geometry(road, sample, pitch, roll, 0, edges);
        for (const auto& wheel : on_edge.wheels) {
            const auto& contact = wheel.edge.value();
            check("rounded tyre witnesses the exact crown", contact.point[2], height);
            check("rounded tyre longitudinal normal", contact.normal[0], -sign * distance / envelope);
            check("rounded tyre upward normal", contact.normal[2], (loaded - height) / envelope);
            check("radial spring and dashpot", contact.load(tyre, 0),
                (stiffness * (radius - envelope) + damping * speed * distance / envelope) / 2);
            check("separating tyre cannot pull on the edge", contact.load(tyre, 10, {-sign * 15, 0}), 0);
        }
        sample.x = -sign * (onset + 1e-5);
        const auto before = junction::trailer_unsprung_axle_geometry(road, sample, pitch, roll, 0, edges);
        if (before.wheels[0].edge || before.wheels[1].edge) throw std::runtime_error("Circular tyre must clear the edge before the analytic onset");
        sample.x = -sign * distance;
        sample.y = 2.1;
        const auto outside = junction::trailer_unsprung_axle_geometry(road, sample, pitch, roll, 0, edges);
        if (outside.wheels[0].edge) throw std::runtime_error("A tyre beyond the surveyed edge cannot ride a fictitious continuation");
    }

    // With no tyre drive or chassis impact the pin is internal. Both bodies'
    // net horizontal momentum changes only by the tyre-to-crown impulse.
    constexpr double front_axle = axle + spacing / 2;
    constexpr double rear_x = -distance - front_axle, tractor_x = rear_x + pin + 2;
    using Row = std::array<double, junction::physics_body_stride>;
    const Row tractor{1, tractor_x, 0, 0, 0, speed, 0, 0, 0, 6, 2.4, 3.4, 1 / tractor_mass, 1 / 23500.0, 0, -1};
    const Row trailer{1, rear_x, 0, 0, 0, speed, 0, 0, 0, 8, 2.4, 3.4, 1 / mass, 1 / 60000.0, 0, -1};
    std::array<double, 2 * junction::physics_body_stride> rows{};
    std::copy(tractor.begin(), tractor.end(), rows.begin());
    std::copy(trailer.begin(), trailer.end(), rows.begin() + trailer.size());
    junction::PhysicsWorld world;
    world.set_ids({u"tractor", u"trailer"});
    world.sync(rows.data());
    world.add_articulation(0, 1, -2, pin, axle, 100000, false, 0.9, std::nullopt, true, true);
    world.set_trailer_roll(1, {1.65, 1.35, 18000, 320000, 0, 0.44, 0.25, 0.65, 1.35, true}, nominal, {});
    world.set_vertical_hitch(0, {1, 0, 1, 0, 1, 0, 23500, 0.5}, {});
    junction::TrailerTandemState parked;
    for (auto& a : parked) a.wheelset.emplace();
    const junction::ArticulationRoadStrip road{{0, 0}, {1, 0}, 0, false, {{-25, 0}, {0, 0}, {0, height}, {25, height}}, 1.75};
    world.set_articulation_road_strip(0, road, 1.5, 1.5, true,
        junction::TrailerTandemSpec{spacing, 1200000, junction::TrailerTandemDynamics{28000, 120000, tyre}}, pitch, parked);
    const auto initial = world.trailer_tandem_state(1).value();
    double force_x = 0;
    for (const auto& patch : initial[0].wheelset->edge_reactions) force_x += patch->force * patch->normal[0];
    for (const auto& patch : initial[1].wheelset->edge_reactions) if (patch) throw std::runtime_error("Rear axle is still on the flat approach");
    const double settings[6]{};
    constexpr double dt = 0.00005;
    world.begin_step(0, 0, false, nullptr, 0, settings);
    world.step_world(dt, dt, false);
    world.read(rows.data());
    const double momentum_change = tractor_mass * (rows[5] - speed) + mass * (rows[trailer.size() + 5] - speed);
    if (force_x >= 0 || std::abs(momentum_change / (force_x * dt) - 1) > 0.012) {
        throw std::runtime_error("Tyre edge must apply the measured backward impulse to the linked vehicle");
    }
    std::printf("Rounded tyre: analytic crown reach %.3f m and linked horizontal impulse %.3f N s\n", onset, momentum_change);
}

void independent_axle_roll() {
    constexpr double half_track = 0.825, axle_inertia = 310, body_inertia = 18000;
    constexpr double axle = -2, hitch = 3.5, spacing = 1.6, mass = 12000;
    constexpr double nominal = mass * 9.81 * hitch / (hitch - axle);
    constexpr double rise = 0.08, speed = 1.5, dt = 0.00005;
    const junction::TrailerUnsprungSpec tyre{420, 2400000, 7500, 0, axle_inertia};
    const junction::TrailerRoadPitch pitch{0, 0, 0, {}, 0, 1 / 120000.0, 1.35};
    const junction::ArticulationRoadStrip road{{0, 0}, {1, 0}, 0, false, {{-25, 0}, {0, 0}, {0, rise}, {25, rise}}, 1.75};
    const junction::TrailerTandemSpec tandem{spacing, 1200000, junction::TrailerTandemDynamics{28000, 120000, tyre}};
    const auto setup = [&](double yaw, bool airborne) {
        const double c = std::cos(yaw), s = std::sin(yaw);
        const double x = -0.16 - (axle + spacing / 2) * c, tractor_shift = hitch + 2;
        const double z = airborne ? 1.5 : 0;
        using Row = std::array<double, junction::physics_body_stride>;
        const Row tractor{1, x + tractor_shift * c, tractor_shift * s, z, yaw, speed * c, speed * s, 0, 0,
            6, 2.4, 3.4, 1 / 8000.0, 1 / 23500.0, 0, -1};
        const Row trailer{1, x, 0, z, yaw, speed * c, speed * s, 0, 0, 8, 2.4, 3.4, 1 / mass, 1 / 60000.0, 0, -1};
        std::array<double, 2 * junction::physics_body_stride> rows{};
        std::copy(tractor.begin(), tractor.end(), rows.begin());
        std::copy(trailer.begin(), trailer.end(), rows.begin() + trailer.size());
        junction::PhysicsWorld world;
        world.set_ids({u"tractor", u"trailer"});
        world.sync(rows.data());
        world.add_articulation(0, 1, -2, hitch, axle, 100000, false, 0.9, std::nullopt, true, true);
        world.set_trailer_roll(1, {2 * half_track, 1.35, body_inertia, 320000, 12000, 0.44, 0.25, 0.65, 1.35, true}, nominal, {});
        world.set_vertical_hitch(0, {1, 0, 1, 0, 1, 0, 23500, 0.5}, {});
        junction::TrailerTandemState previous;
        for (std::size_t i = 0; i < previous.size(); ++i) {
            auto& wheelset = previous[i].wheelset.emplace();
            wheelset.elevation = z;
            wheelset.roll = airborne ? junction::AxleRollMotion{0.04 * (i ? -1.0 : 1.0), 0.16 + 0.03 * i}
                : junction::AxleRollMotion{0, 0};
        }
        world.set_articulation_road_strip(0, road, 1.5, 1.5, true, tandem, pitch, previous);
        const double settings[6]{};
        world.begin_step(0, 0, false, nullptr, 0, settings);
        return world;
    };
    auto right = setup(0.24, false);
    auto left = setup(-0.24, false);
    const auto initial = right.trailer_tandem_state(1).value();
    const auto front = initial[0].wheelset.value(), rear = initial[1].wheelset.value();
    check("rear axle starts evenly loaded", rear.loads[0], rear.loads[1]);
    const double predicted = half_track * (front.loads[0] - front.loads[1]) / axle_inertia * dt;
    right.step_world(dt, dt, false);
    left.step_world(dt, dt, false);
    const auto struck = right.trailer_tandem_state(1).value(), opposite = left.trailer_tandem_state(1).value();
    const double rate = struck[0].wheelset->roll->rate;
    if (!(predicted < 0 && std::abs(rate / predicted - 1) < 0.01 &&
        std::abs(struck[1].wheelset->roll->rate) < std::abs(rate) * 0.005)) {
        throw std::runtime_error("An oblique step must roll the first axle by the measured wheel-load moment");
    }
    check("mirror swaps front axle roll", opposite[0].wheelset->roll->rate, -rate);
    check("mirror swaps wheel loads", opposite[0].wheelset->loads[0], struck[0].wheelset->loads[1]);
    auto free = setup(0, true);
    const auto momentum = [](const junction::PhysicsWorld& world) {
        const auto axles = world.trailer_tandem_state(1).value();
        return body_inertia * world.trailer_roll_state(1)->rate +
            axle_inertia * (axles[0].wheelset->roll->rate + axles[1].wheelset->roll->rate);
    };
    const auto airborne_before = free.trailer_tandem_state(1).value();
    const double before = momentum(free);
    free.step_world(0.004, 0.004, false);
    const auto airborne = free.trailer_tandem_state(1).value();
    for (const auto& a : airborne) check("airborne axle carries zero normal load", a.load_fraction, 0);
    check("axle suspension exchanges internal roll momentum while airborne", momentum(free), before);
    if (std::abs(airborne[0].wheelset->roll->rate - airborne_before[0].wheelset->roll->rate) < 0.05) {
        throw std::runtime_error("The free axle must still respond to the chassis suspension torque");
    }
    std::printf("Independent axle roll: first 50 us %.6f rad/s, predicted %.6f, airborne momentum %.3f N m s\n",
        rate, predicted, before);
}

}  // namespace

int main() {
    suspension();
    impact();
    spatial_hull();
    wheel_lift();
    vertical_hitch();
    spatial_tractor();
    overhead_box();
    body_road_contact();
    graded_road_contact();
    banked_road_contact();
    static_tilt_table();
    profiled_road_contact();
    profiled_road_axle_direction();
    trailer_pitch_geometry();
    dynamic_roll_hitch();
    roll_hitch_free_travel();
    drive_tandem_tyres();
    tandem_tyres();
    sprung_tandem();
    unsprung_tandem();
    vertical_road_step();
    round_tyre_on_step();
    independent_axle_roll();
}
