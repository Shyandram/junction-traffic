#include "world.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <iomanip>
#include <iostream>
#include <stdexcept>
#include <string>

namespace {

constexpr double pi = 3.14159265358979323846;
constexpr double car_mass = 1000, pole_mass = 180, speed = 4, restitution = 0.2;
constexpr double pole_width = 0.4, pole_height = 5;
constexpr double transverse_inertia = pole_mass * (pole_width * pole_width + pole_height * pole_height) / 12;
using Row = std::array<double, junction::physics_body_stride>;

void near(double value, double expected, double tolerance, const char* label) {
    if (std::abs(value - expected) <= tolerance) return;
    std::cerr << std::setprecision(17) << label << ": got " << value << ", expected " << expected << '\n';
    throw std::runtime_error(label);
}

Row car(double x, double y, double heading) {
    return {1, x, y, 0, heading, speed * std::cos(heading), speed * std::sin(heading), 0, 0,
        4, 0.30, 1.5, 1 / car_mass, 1.0 / 900, 0, -1, 0, 0, 0};
}

struct Result {
    std::array<double, 3 * junction::physics_body_stride> state;
    std::optional<junction::PoleFall> pole;
    std::size_t impacts = 0, fracture_contacts = 0;
    double fracture_work = 0, impact_work = 0;
};

Result strike(double capacity, bool release, bool perpendicular, bool reverse_ids = false, bool spatial = true) {
    junction::PhysicsWorld world;
    world.set_ids(reverse_ids ? std::vector<std::u16string>{u"pole", u"z-car", u"a-car"} :
        std::vector<std::u16string>{u"pole", u"a-car", u"z-car"});
    const Row pole{1, 0, 0, 0, 0, 0, 0, 0, 0, pole_width, pole_width, pole_height, 0, 0, 1, -1, 0, 0, 0};
    const auto first = car(-2.2, 0, 0);
    const auto second = perpendicular ? car(0, -2.2, pi / 2) : car(2.2, 0, pi);
    Result result{};
    const auto length = junction::physics_body_stride;
    std::copy(pole.begin(), pole.end(), result.state.begin());
    std::copy(first.begin(), first.end(), result.state.begin() + length);
    std::copy(second.begin(), second.end(), result.state.begin() + 2 * length);
    world.sync(result.state.data());
    world.set_breakaway_support(0, capacity, pole_mass, pole_mass * pole_width * pole_width / 6, spatial, release);
    const double config[6]{};
    world.begin_step(restitution, 0, true, nullptr, 0, config);
    // Resolve the initial impact before integrating gravity and ground reactions.
    const auto& output = world.step_world(0, 0.000001, false);
    for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
        const auto* row = output.data() + i;
        if (row[0] != 0) continue;
        ++result.impacts;
        result.impact_work += row[13];
        if (row[16] == junction::physics_contact_breakaway) {
            ++result.fracture_contacts;
            result.fracture_work += row[17];
        }
    }
    world.read(result.state.data());
    if (const auto* body = world.pole_fall(0)) result.pole = *body;
    return result;
}

void different_thresholds() {
    junction::PhysicsWorld world;
    world.set_ids({u"pole-a", u"left-a", u"right-a", u"pole-b", u"left-b", u"right-b"});
    const Row pole{1, 0, 0, 0, 0, 0, 0, 0, 0, pole_width, pole_width, pole_height, 0, 0, 1, -1, 0, 0, 0};
    const std::array<Row, 3> triplet{pole, car(-2.2, 0, 0), car(2.2, 0, pi)};
    constexpr auto stride = junction::physics_body_stride;
    std::array<double, 6 * stride> states{};
    for (std::size_t i = 0; i < 6; ++i) {
        auto row = triplet[i % 3];
        if (i >= 3) row[2] += 12;
        std::copy(row.begin(), row.end(), states.begin() + i * stride);
    }
    world.sync(states.data());
    const double inertia = pole_mass * pole_width * pole_width / 6;
    world.set_breakaway_support(0, 8000, pole_mass, inertia, true, true);
    world.set_breakaway_support(3, 12000, pole_mass, inertia, true, true);
    const double config[6]{};
    world.begin_step(restitution, 0, true, nullptr, 0, config);
    const auto& output = world.step_world(0.000001, 0.000001, false);
    std::array<double, 2> work{};
    for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
        const auto* row = output.data() + i;
        if (row[0] == 0 && row[16] == junction::physics_contact_breakaway) {
            work[static_cast<std::size_t>(std::min(row[1], row[2])) / 3] += row[17];
        }
    }
    if (!world.pole_fall(0) || !world.pole_fall(3)) throw std::runtime_error("expected separate support budgets");
    near(work[0], 8000, 1e-8, "earlier fracture budget");
    near(work[1], 12000, 1e-8, "later fracture budget");
}

void elastic_plastic_normal_contact() {
    constexpr double dt = 0.001, k = 200000, loading = 50000, yield = 6000, damping = 300;
    constexpr double x = 0.08, previous = 0.02, inverse_mass = 0.01;
    const auto solve = [&](double speed, double residual, double limit) {
        std::array<junction::ContactBody, 2> bodies{};
        bodies[1].inverse_mass = inverse_mass;
        bodies[1].velocity.x = speed;
        junction::GroupContact face{0, 1, {0, 0}, {1, 0}, 0, 0};
        face.normal_z = 0;
        face.persistent = true;
        face.normal_compliance = junction::NormalContactCompliance{k, damping, x, 0.20, dt};
        face.normal_compliance->plasticity = junction::NormalContactCompliance::Plasticity{yield, loading, residual, limit};
        junction::solve_contact_group(bodies.data(), &face, 1, 8);
        return face;
    };
    constexpr double closing = 4;
    const auto loaded = solve(-closing, previous, 0.15);
    const double rate = dt * (damping + dt * loading);
    const double expected = (dt * (yield + loading * (x - yield / k)) + rate * closing) / (1 + rate * inverse_mass);
    near(loaded.normal_impulse, expected, 1e-12, "implicit post-yield impulse");
    const double predicted_depth = x + dt * (closing - inverse_mass * expected);
    const double retained = (1 - loading / k) * (predicted_depth - yield / k);
    const auto& state = *loaded.normal_compliance->plasticity;
    near(state.predicted_permanent_compression, retained, 1e-12, "retained plastic depth");
    const double hardening = loading / (1 - loading / k);
    near(state.plastic_work, (retained - previous) * (yield + hardening * (retained + previous) / 2),
        1e-10, "plastic work is the integral of the yield force");
    near(loaded.normal_compliance->bottoming_impulse, 0, 1e-12, "loading below the compression bound");
    const auto unloaded = solve(3, 0.04, 0.15);
    const double elastic_rate = dt * (damping + dt * k);
    near(unloaded.normal_impulse, (dt * k * (x - 0.04) - elastic_rate * 3) / (1 + elastic_rate * inverse_mass),
        1e-12, "unloads along elastic stiffness");
    near(unloaded.normal_compliance->plasticity->predicted_permanent_compression, 0.04, 1e-12, "unloading retains crush");
    const auto compacted = solve(-closing, previous, previous);
    near(compacted.normal_impulse, (dt * k * (x - previous) + elastic_rate * closing) / (1 + elastic_rate * inverse_mass),
        1e-12, "elastic loading after exhausting plastic travel");
}

void released_contact_survives_reordered_branch() {
    constexpr double impact_speed = 15, work = 3200, stiffness = 120000;
    constexpr double step = 0.001, extension = 0.006;
    constexpr auto stride = junction::physics_body_stride;
    const Row pole{1, 0, 0, 0.1016, 0, 0, 0, 0, 0, 0.3, 0.3, 5, 0, 0, 1, -1, 0, 0, 0};
    Row actor = car(-2.4, 0, 0);
    actor[5] = impact_speed;
    actor[10] = 1.5;
    actor[11] = 1.4;
    const junction::ReleasedPoleContactSpec contact{75000, 1200, 0.18};
    const auto install = [&](junction::PhysicsWorld& world, std::size_t index) {
        world.set_effect_kind(1 - index, 0);
        world.set_breakaway_support(index, work, pole_mass, pole_mass * 0.3 * 0.3 / 6,
            true, false, 0, stiffness, 0, 0.09, {}, true, {}, std::nullopt,
            std::nullopt, std::nullopt, contact);
    };
    std::array<double, 2 * stride> states{};
    std::copy(pole.begin(), pole.end(), states.begin());
    std::copy(actor.begin(), actor.end(), states.begin() + stride);
    junction::PhysicsWorld world;
    world.set_ids({u"pole", u"vehicle"});
    world.sync(states.data());
    install(world, 0);
    junction::PoleFall shaft({0, 0, 0.1016}, 0, {0.3, 0.3, 5}, pole_mass, 0, 0, 0, 0.09);
    shaft.enable_spatial_contacts({});
    world.restore_anchored_pole(0, shaft);
    const double initial[6]{};
    world.begin_step(restitution, 0, true, nullptr, 0, initial);
    double middle = 0;
    std::optional<junction::ReleasedPoleContactState> before;
    for (unsigned i = 0; i < 100; ++i) {
        world.step_world(step, step / 2, false);
        middle += step;
        before = world.released_pole_contact(0);
        if (before && before->normal_impulse_on_pole[0] > 1) break;
    }
    if (!before || !world.pole_fall(0) || !(before->normal_impulse_on_pole[0] > 0)) {
        throw std::runtime_error("the moving shaft must still be under load at the branch");
    }

    world.read(states.data());
    std::rotate(states.begin(), states.begin() + stride, states.end());
    junction::PhysicsWorld fork;
    fork.copy_campbell_contacts(world);
    fork.set_ids({u"vehicle", u"pole"});
    fork.sync(states.data());
    install(fork, 1);
    fork.restore_pole_fall(1, *world.pole_fall(0));
    const double checkpoint[6]{0, 0, 0, middle, 0, 0};
    fork.begin_step(restitution, 0, true, nullptr, 0, checkpoint);
    const double speed_before = world.pole_fall(0)->velocity()[0];
    world.step_world(extension, 0.0005, false);
    fork.step_world(extension, 0.0005, false);
    const auto after = world.released_pole_contact(0);
    const auto resumed = fork.released_pole_contact(1);
    if (!after || !resumed || !(after->normal_impulse_on_pole[0] > before->normal_impulse_on_pole[0])) {
        throw std::runtime_error("continued loading must transfer more impulse after the branch");
    }
    near(resumed->compression, after->compression, 1e-9, "resumed contact compression");
    near(resumed->normal_impulse_on_pole[0], after->normal_impulse_on_pole[0], 1e-7, "reordered pole contact impulse");
    near(pole_mass * (world.pole_fall(0)->velocity()[0] - speed_before),
        after->normal_impulse_on_pole[0] - before->normal_impulse_on_pole[0], 1e-7, "longitudinal momentum transferred to the free pole");
}

void subsequent_strike_on_released_pole() {
    constexpr double speed = 10, dt = 0.0005, width = 0.30, car_height = 1.4;
    constexpr auto stride = junction::physics_body_stride;
    const double inertia = pole_mass * width * width / 6;
    const Row pole{1, 0, 0, 0, 0, 0, 0, 0, 0, width, width, 5, 1 / pole_mass, 1 / inertia, 0, -1, 0, 0, 0};
    Row actor = car(-2.25, 0, 0);
    actor[5] = speed;
    actor[10] = 1.5;
    actor[11] = car_height;
    constexpr double tractor_arm = -1.8, trailer_arm = 2.5;
    const auto run = [&](bool compliant, bool reversed, bool articulated = false) {
        const std::size_t pole_index = reversed ? 1 : 0, car_index = 1 - pole_index;
        std::array<double, 3 * stride> states{};
        std::copy(pole.begin(), pole.end(), states.begin() + pole_index * stride);
        std::copy(actor.begin(), actor.end(), states.begin() + car_index * stride);
        std::vector<std::u16string> ids(2);
        ids[pole_index] = u"pole";
        ids[car_index] = u"vehicle";
        if (articulated) {
            ids.push_back(u"trailer");
            auto trailer = actor;
            trailer[1] += tractor_arm - trailer_arm;
            std::copy(trailer.begin(), trailer.end(), states.begin() + 2 * stride);
        }
        junction::PhysicsWorld world;
        world.set_ids(ids);
        world.sync(states.data());
        if (articulated) {
            world.set_effect_kind(car_index, 4);
            world.set_effect_kind(2, 4);
            world.add_articulation(car_index, 2, tractor_arm, trailer_arm, -1.5, 100000, false, 0, std::nullopt, true);
        } else world.set_effect_kind(car_index, 0);
        junction::ReleasedPoleContactSpec contact{150000, 300, 0.30};
        contact.subsequent_impacts = compliant;
        world.set_breakaway_support(pole_index, 0, pole_mass, inertia, true, false, 0, 120000, -10, width, {}, true,
            {}, std::nullopt, std::nullopt, std::nullopt, contact);
        junction::PoleFall free_pole({0, 0, 0}, 0, {width, width, 5}, pole_mass, 0, -10, 0, width);
        free_pole.enable_spatial_contacts({});
        world.restore_pole_fall(pole_index, free_pole);
        const double initial[6]{};
        world.begin_step(restitution, 0, true, nullptr, 0, initial);
        unsigned loaded_frames = 0, impulses = 0;
        double start = 0, duration = 0, impulse = 0;
        for (unsigned i = 0; i < 400; ++i) {
            const auto& output = world.step_world(dt, dt, false);
            const auto loading = world.released_pole_contact(pole_index);
            if (loading) {
                start = loading->start_time_s;
                if (loading->compression > 0 && loading->normal_force_on_pole[0] > 0) {
                    ++loaded_frames;
                    if (articulated) {
                        const auto active = world.active_campbell_bodies();
                        if (std::find(active.begin(), active.end(), 2) == active.end()) {
                            throw std::runtime_error("the loaded pole must keep the trailer in the physics step");
                        }
                        world.read(states.data());
                        const auto* tractor = states.data() + car_index * stride;
                        const auto* trailer = states.data() + 2 * stride;
                        near(tractor[1] + tractor_arm, trailer[1] + trailer_arm, 1e-8, "loaded pin position");
                        near(tractor[5], trailer[5], 1e-8, "loaded pin speed");
                    }
                }
            }
            for (std::size_t j = 5; j + junction::physics_contact_stride <= output.size(); j += junction::physics_contact_stride) {
                if (output[j + 16] != junction::physics_contact_fallen_pole) continue;
                if (++impulses == 1) {
                    duration = output[j + 17];
                    impulse = output[j + 10];
                }
            }
            if (impulses) break;
        }
        if (impulses != 1 || !(impulse > 0)) throw std::runtime_error("expected one completed free shaft contact");
        if (compliant) {
            near(start, 0.01, 2e-6, "later pulse starts at the approaching shaft surface");
            if (loaded_frames < 10 || duration <= 0.005 || world.released_pole_contact(pole_index)) {
                throw std::runtime_error("later strike must load across steps and separate");
            }
        } else if (loaded_frames != 0 || duration != 0) {
            throw std::runtime_error("later impact uses an instantaneous impulse by default");
        }
        world.read(states.data());
        const auto* shaft = world.pole_fall(pole_index);
        const auto* car_state = states.data() + car_index * stride;
        const auto kinetic = [](const double* body) {
            return 0.5 * car_mass * (body[5] * body[5] + body[6] * body[6]) +
                0.5 * body[7] * body[7] / body[13];
        };
        const auto* trailer = states.data() + 2 * stride;
        const double running_mass = articulated ? 2 * car_mass : car_mass;
        near(car_mass * (car_state[5] + (articulated ? trailer[5] : 0)) + pole_mass * shaft->velocity()[0],
            running_mass * speed, 1e-7, "subsequent strike conserves horizontal momentum");
        const double energy = shaft->kinetic_energy() + pole_mass * 9.81 * (shaft->center()[2] - free_pole.center()[2]) +
            kinetic(car_state) + (articulated ? kinetic(trailer) : 0);
        if (energy > 0.5 * running_mass * speed * speed + 1e-6) throw std::runtime_error("later shaft impact gained energy");
        if (articulated && !(speed - trailer[5] > 0.1)) throw std::runtime_error("later shaft impact must slow the trailer");
        return std::array{start, duration, impulse};
    };
    const auto instant = run(false, false);
    const auto pulse = run(true, false), reordered = run(true, true);
    const auto linked = run(true, false, true), linked_reordered = run(true, true, true);
    for (std::size_t i = 0; i < pulse.size(); ++i) {
        near(reordered[i], pulse[i], 1e-7, "later pulse after reversing body indices");
        near(linked_reordered[i], linked[i], 1e-7, "linked later pulse after reversing body indices");
    }
    std::cout << "Later shaft strike starts at " << pulse[0] << " s; duration " << pulse[1]
        << " s, impulse " << pulse[2] << " N s (instantaneous reference " << instant[2] << " N s)\n";
}

void opposed_housing_contacts(bool group_release, double stiffness = 0, double delay = 0, double capacity = 12000) {
    junction::PhysicsWorld world;
    world.set_ids({u"pole", u"left", u"right"});
    const Row pole{1, 0, 0, 0, 0, 0, 0, 0, 0, pole_width, pole_width, pole_height, 0, 0, 1, -1, 0, 0, 0};
    const double reach = 0.33;
    const auto left = car(-2 - reach, 1.2, 0);
    const auto right = car(2 + reach + speed * delay, 1.2, pi);
    constexpr auto stride = junction::physics_body_stride;
    std::array<double, 3 * stride> states{};
    std::copy(pole.begin(), pole.end(), states.begin());
    std::copy(left.begin(), left.end(), states.begin() + stride);
    std::copy(right.begin(), right.end(), states.begin() + 2 * stride);
    world.sync(states.data());
    world.set_effect_kind(1, 0);
    world.set_effect_kind(2, 0);
    const std::vector<junction::PoleAttachmentMass> attachments{{12, {0, 1.2, 1.15}, std::array{2 * reach, 0.32, 0.24}}};
    junction::PoleFall housing({0, 0, 0}, 0, {pole_width, pole_width, pole_height}, pole_mass, 0, 0, 0, 0.09, attachments);
    housing.enable_spatial_contacts(attachments);
    world.restore_anchored_pole(0, housing);
    world.set_breakaway_support(0, capacity, pole_mass, pole_mass * pole_width * pole_width / 6,
        true, group_release, 0, stiffness, 0, 0.09, {}, false, attachments);
    const double config[6]{};
    world.begin_step(restitution, 0, true, nullptr, 0, config);
    constexpr double energy = car_mass * speed * speed / 2;
    const bool releases = group_release && capacity < 2 * energy;
    const double frequency = std::sqrt(stiffness / car_mass);
    double terminal = 1e-6, crossing = 0, mid = 0, right_onset = 0;
    if (stiffness > 0) {
        if (delay > 0) {
            auto shape = housing.spatial_shape();
            shape.fixed_pose = true;
            const junction::SweepBody approach{right[1], right[2], right[3], right[4],
                right[5], right[6], right[7], right[8], right[9], right[10], right[11]};
            junction::SweepResult hit{};
            if (!sweep_spatial_boxes(shape, {approach}, delay + 0.001, hit)) throw std::runtime_error("the delayed vehicle must reach the housing");
            near(hit.time, delay, 3e-7, "geometric onset of the delayed pulse");
            right_onset = hit.time;
        }
        mid = 0.06;
        // Sum sin²(ωt) and sin²(ω(t-delay)) for two pulses still loading.
        crossing = releases ? (std::acos((1 - capacity / energy) / std::cos(frequency * right_onset)) + frequency * right_onset) / (2 * frequency) : 0;
        terminal = (releases ? crossing : pi / 2 / frequency * (1 + restitution) + right_onset) + 1e-6;
        world.step_world(mid, 0.001, false);
        world.read(states.data());
        if (world.pole_fall(0) || world.active_campbell_bodies().size() != 4) throw std::runtime_error("both pulses must load the fixed support");
        near(states[stride + 5], speed * std::cos(frequency * mid), 2e-7, "first pulse loads before the shared release");
        near(states[2 * stride + 5], -speed * std::cos(frequency * (mid - right_onset)), 2e-7, "second pulse loads before the shared release");
    }
    const auto& output = world.step_world(terminal - mid, stiffness > 0 ? 0.001 : 1e-6, false);
    std::size_t contacts = 0;
    for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
        const auto* row = output.data() + i;
        if (row[0] != 0) continue;
        ++contacts;
        near(row[5], 1.2, 1e-8, "contact clears the shaft laterally");
        near(row[6], 1.15, 1e-8, "both witnesses are on the housing");
        near(row[16], releases ? junction::physics_contact_breakaway : junction::physics_contact_anchored_pole, 0,
            "source reflects the support mode");
        const bool first = row[1] == 1 || row[2] == 1;
        if (releases && stiffness > 0) {
            const double age = crossing - (first ? 0 : right_onset);
            const double fraction = std::sin(frequency * age);
            near(row[3], crossing, 2e-8, "both contacts report the same release time");
            near(row[17], energy * fraction * fraction, 2e-5, "work is shared by each spring at the cut");
            near(row[18], age, 2e-8, "each spring retains its own contact age");
        } else if (stiffness > 0) {
            near(row[17], pi / 2 / frequency * (1 + restitution), 2e-8, "both springs can unload without release");
        } else near(row[17], releases ? capacity / 2 : 0, 1e-8, "fracture work at each housing contact");
    }
    if (contacts != 2 || (world.pole_fall(0) != nullptr) != releases || !world.active_campbell_bodies().empty()) {
        throw std::runtime_error("only combined housing work should release the support");
    }
    world.read(states.data());
    if (delay == 0) {
        const double rebound = restitution * (releases ? 2 : speed);
        near(states[stride + 5], -rebound, 3e-7, "first housing rebound");
        near(states[2 * stride + 5], rebound, 3e-7, "second housing rebound");
    }
    if (releases && stiffness > 0) {
        const double initial = car_mass * speed * (std::cos(frequency * crossing) - std::cos(frequency * (crossing - right_onset)));
        const double actual = pole_mass * world.pole_fall(0)->velocity()[0] + car_mass * (states[stride + 5] + states[2 * stride + 5]);
        near(actual, initial, 2e-4, "free housing solve conserves the momentum left by the fixed support");
    }
}

void finite_housing_pulse(double capacity, double slip, bool leaves_housing = false) {
    junction::PhysicsWorld world;
    world.set_ids({u"pole", u"vehicle"});
    const Row pole{1, 0, 0, 0, 0, 0, 0, 0, 0, pole_width, pole_width, pole_height, 0, 0, 1, -1, 0, 0, 0};
    constexpr double radius = 0.33, y = 1.2, z = 1.15, stiffness = 80000;
    const std::vector<junction::PoleAttachmentMass> attachments{{12, {0, y, z}, std::array{2 * radius, 0.32, 0.24}}};
    junction::PoleFall housing({0, 0, 0}, 0, {pole_width, pole_width, pole_height}, pole_mass, 0, 0, 0, 0.09, attachments);
    housing.enable_spatial_contacts(attachments);
    // Start at the exposed nose of the ellipsoid, laterally clear of the shaft.
    auto vehicle = car(-2 - radius, y, 0);
    vehicle[6] = slip;
    vehicle[13] = 0;
    constexpr auto stride = junction::physics_body_stride;
    std::array<double, 2 * stride> states{};
    std::copy(pole.begin(), pole.end(), states.begin());
    std::copy(vehicle.begin(), vehicle.end(), states.begin() + stride);
    world.sync(states.data());
    const auto install = [&](junction::PhysicsWorld& branch, std::size_t index) {
        branch.set_effect_kind(1 - index, 0);
        branch.restore_anchored_pole(index, housing);
        branch.set_breakaway_support(index, capacity, pole_mass, pole_mass * pole_width * pole_width / 6,
            true, false, 0.5, stiffness, 0, 0.09, {}, false, attachments);
    };
    install(world, 0);
    const double config[6]{};
    constexpr double friction = 0.02;
    world.begin_step(restitution, friction, true, nullptr, 0, config);

    const bool fractures = capacity < 0.5 * car_mass * speed * speed;
    const double frequency = std::sqrt(stiffness / car_mass);
    const double duration = (fractures ? std::asin(std::sqrt(2 * capacity / (car_mass * speed * speed))) : pi / 2 * (1 + restitution)) / frequency;
    const double middle = leaves_housing ? 0.005 : duration / 2;
    world.step_world(middle, 0.0005, false);
    world.read(states.data());
    if (world.pole_fall(0) || world.active_campbell_bodies().size() != 2) throw std::runtime_error("the housing pulse must load a fixed pole");
    near(states[stride + 5], speed * std::cos(frequency * middle), 1e-8, "housing speed during compression");
    near(states[stride + 1], vehicle[1] + speed / frequency * std::sin(frequency * middle), 1e-8, "housing displacement during compression");

    auto swapped = states;
    std::rotate(swapped.begin(), swapped.begin() + stride, swapped.end());
    junction::PhysicsWorld fork;
    fork.copy_campbell_contacts(world);
    fork.set_ids({u"vehicle", u"pole"});
    fork.sync(swapped.data());
    install(fork, 1);
    const double branch_config[6]{0, 0, 0, middle, 0, 0};
    fork.begin_step(restitution, friction, true, nullptr, 0, branch_config);

    const double remaining = duration - middle + 0.00001;
    const auto& output = world.step_world(remaining, 0.0005, false);
    const auto& resumed = fork.step_world(remaining, 0.0005, false);
    std::size_t impacts = 0;
    const double* pulse_row = nullptr;
    for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
        const auto* row = output.data() + i;
        if (row[0] != 0) continue;
        ++impacts;
        pulse_row = row;
        near(row[6], z, 1e-8, "finite contact witness on housing");
        near(row[27], 1, 0, "finite contact reports a spatial normal");
        if (leaves_housing) {
            near(row[16], junction::physics_contact_anchored_pole, 0, "separated housing source");
            near(row[28], 1, 0, "the car leaves the housing before fracture");
            near(row[25], 0, 0, "interrupted loading does not deduct support damage");
            if (!(row[3] > middle && row[3] < duration - 0.02)) throw std::runtime_error("contact departure duration");
        } else {
            near(row[3], duration, 1e-8, "finite housing event time");
            if (fractures) {
                near(row[16], junction::physics_contact_breakaway, 0, "finite housing fracture source");
                near(row[17], capacity, 1e-8, "finite housing fracture work");
                near(row[18], duration, 1e-8, "finite housing fracture duration");
            } else {
                const double normal_impulse = (1 + restitution) * car_mass * speed;
                const double normal_loss = 0.5 * car_mass * speed * speed * (1 - restitution * restitution);
                const double tangent_impulse = std::min(car_mass * std::abs(slip), friction * normal_impulse);
                const double tangent_loss = tangent_impulse * (std::abs(slip) - tangent_impulse / (2 * car_mass));
                near(row[16], junction::physics_contact_anchored_pole, 0, "finite fixed housing source");
                near(row[17], duration, 1e-8, "fixed housing duration");
                near(row[18], speed / frequency, 1e-8, "fixed housing peak compression");
                near(row[10], normal_impulse, 1e-7, "fixed housing normal impulse");
                near(row[11], tangent_impulse, 1e-7, "fixed housing friction disk");
                near(row[13], normal_loss + tangent_loss, 1e-7, "fixed housing work accounting");
                near(row[25], 0.5 * normal_loss, 1e-7, "fixed housing damage excludes friction work");
            }
        }
    }
    if (impacts != 1 || (world.pole_fall(0) != nullptr) != (fractures && !leaves_housing) || !world.active_campbell_bodies().empty()) {
        throw std::runtime_error("one finite housing contact should end in the prescribed mode");
    }
    world.read(states.data());
    fork.read(swapped.data());
    std::rotate(swapped.begin(), swapped.begin() + stride, swapped.end());
    for (std::size_t i = 0; i < states.size(); ++i) near(swapped[i], states[i], 2e-7, "resumed and reordered housing pulse state");
    std::size_t resumed_impacts = 0;
    for (std::size_t i = 5; i + junction::physics_contact_stride <= resumed.size(); i += junction::physics_contact_stride) {
        const auto* row = resumed.data() + i;
        if (row[0] == 0 && row[10] > 0) {
            ++resumed_impacts;
            if (row[1] != 1 || row[2] != 0) throw std::runtime_error("resumed pulse keeps its original sides");
            for (const auto field : {3, 10, 13, 16, 17, 18, 28}) near(row[field], pulse_row[field], 2e-7, "resumed housing contact report");
        }
    }
    if (resumed_impacts != impacts) throw std::runtime_error("resumed pulse emits the same number of contacts");
    if (!fractures && !leaves_housing) {
        near(states[stride + 5], -restitution * speed, 1e-8, "housing rebound after unloading");
        if (states[stride + 1] > vehicle[1] + 1e-6) throw std::runtime_error("unloading restores clearance at the housing");
    }
}

void articulated_housing_pulse(bool shared, double budget, double slip = 0, bool block_tractor = false) {
    junction::PhysicsWorld world;
    world.set_ids({u"pole", u"tractor", u"trailer"});
    const Row pole{1, 0, 0, 0, 0, 0, 0, 0, 0, pole_width, pole_width, pole_height, 0, 0, 1, -1, 0, 0, 0};
    constexpr double radius = 0.33, y = 1.2, z = 1.15, stiffness = 400000, hitch = 2.15;
    constexpr double tractor_mass = 2000, trailer_mass = 3000, total_mass = tractor_mass + trailer_mass;
    auto trailer = car(-2 - radius, y, pi);
    auto tractor = car(trailer[1] - 2 * hitch, y, pi);
    tractor[5] = trailer[5] = speed;
    tractor[6] = trailer[6] = slip;
    tractor[12] = 1 / tractor_mass;
    trailer[12] = 1 / trailer_mass;
    constexpr auto stride = junction::physics_body_stride;
    std::array<double, 3 * stride> states{};
    std::copy(pole.begin(), pole.end(), states.begin());
    std::copy(tractor.begin(), tractor.end(), states.begin() + stride);
    std::copy(trailer.begin(), trailer.end(), states.begin() + 2 * stride);
    world.sync(states.data());
    const std::vector<junction::PoleAttachmentMass> attachments{{12, {0, y, z}, std::array{2 * radius, 0.32, 0.24}}};
    junction::PoleFall housing({0, 0, 0}, 0, {pole_width, pole_width, pole_height}, pole_mass, 0, 0, 0, 0.09, attachments);
    housing.enable_spatial_contacts(attachments);
    const auto configure = [&](junction::PhysicsWorld& configured) {
        configured.set_effect_kind(1, 4);
        configured.add_articulation(1, 2, -hitch, hitch, -1, slip == 0 ? 30000 : 1e-9, false, 0, std::nullopt, true);
        configured.restore_anchored_pole(0, housing);
        configured.set_breakaway_support(0, budget, pole_mass, pole_mass * pole_width * pole_width / 6,
            true, shared, 0, stiffness, 0, 0.09, {}, false, attachments);
    };
    configure(world);
    const double config[6]{};
    const double friction = slip == 0 ? 0 : 0.02;
    world.begin_step(restitution, friction, true, nullptr, 0, config);

    constexpr double available = 0.5 * total_mass * speed * speed;
    const bool fractures = budget < available;
    const double omega = std::sqrt(stiffness / total_mass);
    const double duration = (fractures ? std::asin(std::sqrt(budget / available)) : pi / 2 * (1 + restitution)) / omega;
    const double middle = duration / 2;
    world.step_world(middle, 0.0005, false);
    world.read(states.data());
    if (world.pole_fall(0) || world.active_campbell_bodies().size() != 3) throw std::runtime_error("both units must load the housing while the pole is fixed");
    for (const auto index : {1U, 2U}) {
        near(states[index * stride + 5], speed * std::cos(omega * middle), 2e-8, "fifth wheel transmits compression before fracture");
    }
    near(states[2 * stride + 1] - states[stride + 1], 2 * hitch, 1e-9, "hitch remains closed during loading");

    if (block_tractor) {
        junction::PhysicsWorld branch;
        branch.copy_campbell_contacts(world);
        branch.set_ids({u"pole", u"tractor", u"trailer", u"block"});
        std::array<double, 4 * stride> extended{};
        std::copy(states.begin(), states.end(), extended.begin());
        const Row block{1, states[stride + 1] + 2.03, y, 0, 0, 0, 0, 0, 0, 0.04, 0.4, 1.5, 0, 0, 1, -1, 0, 0, 0};
        std::copy(block.begin(), block.end(), extended.begin() + 3 * stride);
        branch.sync(extended.data());
        configure(branch);
        branch.begin_step(restitution, friction, true, nullptr, 0, config);
        const auto& interrupted = branch.step_world(0.008, 0.0005, false);
        std::optional<double> cutoff, obstruction;
        for (std::size_t i = 5; i + junction::physics_contact_stride <= interrupted.size(); i += junction::physics_contact_stride) {
            const auto* row = interrupted.data() + i;
            if (row[0] != 0) continue;
            if (row[16] == junction::physics_contact_anchored_pole && row[28] == 1) cutoff = row[3];
            if ((row[1] == 3 && row[2] == 1) || (row[1] == 1 && row[2] == 3)) obstruction = row[3];
        }
        if (!cutoff || !obstruction || branch.pole_fall(0) || !branch.active_campbell_bodies().empty()) {
            throw std::runtime_error("a tractor obstruction must interrupt its trailer's loading pulse");
        }
        near(*cutoff, *obstruction, 1e-9, "tractor impact interrupts the trailer pulse at the same instant");
        return;
    }

    const auto& output = world.step_world(duration - middle + 1e-6, 0.0005, false);
    std::size_t contacts = 0;
    const double remaining = std::sqrt(std::max(0.0, speed * speed - 2 * budget / total_mass));
    const junction::PoleFall::Vector normal{-1, 0, 0};
    const double free_impulse = (1 + restitution) * remaining /
        (1 / total_mass + housing.inverse_mass_at({-radius, y, z}, normal, normal));
    double friction_impulse = 0;
    for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
        const auto* row = output.data() + i;
        if (row[0] != 0) continue;
        ++contacts;
        near(row[1], 0, 0, "pole is the first participant");
        near(row[2], 2, 0, "only the trailer touches the pole");
        near(row[3], duration, 2e-8, "effective mass includes the unstruck tractor");
        near(row[16], fractures ? junction::physics_contact_breakaway : junction::physics_contact_anchored_pole, 0, "release status");
        near(row[17], fractures ? budget : duration, 2e-8, "work or duration of the linked pulse");
        near(row[10], fractures ? total_mass * (speed - remaining) + free_impulse : total_mass * speed * (1 + restitution),
            2e-4, "compression impulse and the linked rigid handoff");
        friction_impulse = row[11];
    }
    if (contacts != 1 || (world.pole_fall(0) != nullptr) != fractures) throw std::runtime_error("expected one completed trailer pulse");
    world.read(states.data());
    const double after = fractures ? remaining - free_impulse / total_mass : -restitution * speed;
    near(states[stride + 5], after, 2e-7, "tractor speed after trailer contact");
    near(states[2 * stride + 5], after, 2e-7, "trailer speed after trailer contact");
    near(states[2 * stride + 1] - states[stride + 1], 2 * hitch, 1e-8, "hitch closure after release or unloading");
    if (slip > 0) {
        if (!(friction_impulse > 1 && friction_impulse <= friction * total_mass * speed * (1 + restitution))) {
            throw std::runtime_error("linked tangential impulse must respect the friction disk");
        }
        near(tractor_mass * states[stride + 6] + trailer_mass * states[2 * stride + 6],
            total_mass * slip - friction_impulse, 2e-5, "linked tangential impulse accounts for lateral momentum");
    }
}

void coupled_housing_pulse(double budget, double step, double gap = 0, double bounce = restitution) {
    junction::PhysicsWorld world;
    world.set_ids({u"pole", u"tractor", u"trailer"});
    constexpr double radius = 0.33, y = 1.2, z = 1.15, stiffness = 400000, hitch = 2.6;
    constexpr double tractor_mass = 2000, trailer_mass = 3000, total_mass = tractor_mass + trailer_mass;
    const Row pole{1, 0, 0, 0, 0, 0, 0, 0, 0, pole_width, pole_width, pole_height, 0, 0, 1, -1, 0, 0, 0};
    auto trailer = car(-2 - radius, y, pi);
    auto tractor = car(trailer[1] - 2 * hitch, y, pi);
    tractor[5] = trailer[5] = speed;
    tractor[6] = trailer[6] = 0;
    tractor[12] = 1 / tractor_mass;
    trailer[12] = 1 / trailer_mass;
    constexpr auto stride = junction::physics_body_stride;
    std::array<double, 3 * stride> states{};
    std::copy(pole.begin(), pole.end(), states.begin());
    std::copy(tractor.begin(), tractor.end(), states.begin() + stride);
    std::copy(trailer.begin(), trailer.end(), states.begin() + 2 * stride);
    world.sync(states.data());
    world.set_effect_kind(1, 4);
    world.add_articulation(1, 2, -hitch, hitch, -1, 30000, false, 0, std::nullopt, true);
    const std::vector<junction::PoleAttachmentMass> attachments{
        {12, {-2 * hitch + gap, y, z}, std::array{2 * radius, 0.32, 0.24}},
        {12, {0, y, z}, std::array{2 * radius, 0.32, 0.24}}};
    junction::PoleFall housing({0, 0, 0}, 0, {pole_width, pole_width, pole_height}, pole_mass, 0, 0, 0, 0.09, attachments);
    housing.enable_spatial_contacts(attachments);
    world.restore_anchored_pole(0, housing);
    world.set_breakaway_support(0, budget, pole_mass, pole_mass * pole_width * pole_width / 6,
        true, true, 0, stiffness, 0, 0.09, {}, false, attachments);
    const double config[6]{};
    world.begin_step(bounce, 0, true, nullptr, 0, config);

    constexpr double available = 0.5 * total_mass * speed * speed;
    const bool fractures = budget < available;
    // The longitudinal pin makes both units move together. One spring loads until
    // the second touches. Afterwards x is measured from the shifted equilibrium.
    const double first_frequency = std::sqrt(stiffness / total_mass);
    const double onset = std::asin(gap * first_frequency / speed) / first_frequency;
    const double later_speed = speed * std::cos(first_frequency * onset);
    const double omega = std::sqrt(2 * stiffness / total_mass);
    const double amplitude = std::hypot(gap / 2, later_speed / omega);
    const double phase = std::asin(gap / (2 * amplitude));
    const double shift_at_cut = fractures ? std::sqrt(budget / stiffness - gap * gap / 4) : 0;
    const double end = fractures ? onset + (std::asin(shift_at_cut / amplitude) - phase) / omega : pi / 2 * (1 + bounce) / omega;
    const double middle = end / 2;
    world.step_world(middle, step, false);
    world.read(states.data());
    if (world.pole_fall(0) || world.active_campbell_bodies().size() != 6) throw std::runtime_error("both linked contacts must load a fixed pole");
    near(states[stride + 5], amplitude * omega * std::cos(omega * (middle - onset) + phase), 1.6e-5, "parallel spring response at the tractor");
    near(states[2 * stride + 5], states[stride + 5], 1e-8, "pin constraints couple both loading rates");
    near(states[2 * stride + 1] - states[stride + 1], 2 * hitch, 1e-8, "pin stays closed under two spring forces");

    const auto& output = world.step_world(end - middle + 0.0003, step, false);
    std::array<bool, 3> loaded{};
    double total_impulse = 0, total_work = 0;
    std::optional<double> event_time;
    for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
        const auto* row = output.data() + i;
        if (row[0] != 0 || row[16] != (fractures ? junction::physics_contact_breakaway : junction::physics_contact_anchored_pole)) continue;
        if (row[1] != 0 || (row[2] != 1 && row[2] != 2)) throw std::runtime_error("unexpected coupled contact participants");
        const auto body = static_cast<std::size_t>(row[2]);
        if (loaded[body]) throw std::runtime_error("a coupled spring reported twice");
        loaded[body] = true;
        if (event_time && fractures) near(*event_time, row[3], 1e-12, "both springs release the base at one time");
        event_time = row[3];
        near(row[3], end, 1.6e-5, "coupled numerical pulse matches the parallel spring duration");
        const double compression = shift_at_cut + (body == 1 ? -gap / 2 : gap / 2);
        near(row[17], fractures ? 0.5 * stiffness * compression * compression : end,
            fractures ? 0.08 : 1.6e-5, "coupled spring contributes one share");
        if (fractures) near(row[18], end - (body == 1 ? onset : 0), 1.6e-5, "each coupled spring retains its onset");
        total_work += fractures ? row[17] : 0;
        total_impulse += row[10];
    }
    if (!loaded[1] || !loaded[2] || (world.pole_fall(0) != nullptr) != fractures || !world.active_campbell_bodies().empty()) {
        throw std::runtime_error("both linked contacts must finish with the right support state");
    }
    const double approach = std::sqrt(std::max(0.0, speed * speed - 2 * budget / total_mass));
    const junction::PoleFall::Vector normal{-1, 0, 0};
    const double free_impulse = (1 + bounce) * approach /
        (1 / total_mass + housing.inverse_mass_at({-radius, y, z}, normal, normal));
    near(total_work, fractures ? budget : 0, 1e-8, "two spring shares exhaust one fracture budget");
    near(total_impulse, fractures ? total_mass * (speed - approach) + free_impulse : total_mass * speed * (1 + bounce),
        0.7, "two contacts share the impulse and coupled rigid recoil");
    world.read(states.data());
    near(states[2 * stride + 5], states[stride + 5], 1e-8, "fifth wheel stays closed after joint release");
}

double car_housing_pulses(double budget, double step, double gap = 0, double bounce = restitution, bool reverse = false,
    double lateral = 0) {
    junction::PhysicsWorld world;
    const std::size_t pole_index = reverse ? 1 : 0, car_index = 1 - pole_index;
    world.set_ids(reverse ? std::vector<std::u16string>{u"car", u"pole"} : std::vector<std::u16string>{u"pole", u"car"});
    constexpr double radius = 0.33, y = 1.2, lower = 0.465, upper = 1.12, stiffness = 400000;
    const Row pole{1, 0, 0, 0, 0, 0, 0, 0, 0, pole_width, pole_width, pole_height, 0, 0, 1, -1, 0, 0, 0};
    auto vehicle = car(-2 - radius, y, 0);
    if (lateral) vehicle[10] = 1.2;
    constexpr auto stride = junction::physics_body_stride;
    std::array<double, 2 * stride> state{};
    std::copy(pole.begin(), pole.end(), state.begin() + pole_index * stride);
    std::copy(vehicle.begin(), vehicle.end(), state.begin() + car_index * stride);
    world.sync(state.data());
    world.set_effect_kind(car_index, 0);
    const std::array size{2 * radius, 0.32, 0.24};
    const std::vector<junction::PoleAttachmentMass> attachments{
        {12, {0, y - lateral, lower}, size}, {12, {gap, y + lateral, upper}, size}, {1, {0, y - lateral, lower}, size}};
    junction::PoleFall housing({0, 0, 0}, 0, {pole_width, pole_width, pole_height}, pole_mass, 0, 0, 0, 0.09, attachments);
    housing.enable_spatial_contacts(attachments);
    world.restore_anchored_pole(pole_index, housing);
    world.set_breakaway_support(pole_index, budget, pole_mass, pole_mass * pole_width * pole_width / 6,
        true, true, 0, stiffness, 0, 0.09, {}, false, attachments);
    const double config[6]{};
    world.begin_step(bounce, 0, true, nullptr, 0, config);

    constexpr double available = 0.5 * car_mass * speed * speed;
    const bool fractures = budget < available;
    const double first_frequency = std::sqrt(stiffness / car_mass);
    const double onset = std::asin(gap * first_frequency / speed) / first_frequency;
    const double remaining = speed * std::cos(first_frequency * onset);
    const double omega = std::sqrt(2 * stiffness / car_mass);
    const double amplitude = std::hypot(gap / 2, remaining / omega);
    const double phase = std::asin(gap / (2 * amplitude));
    const double at_cut = fractures ? std::sqrt(budget / stiffness - gap * gap / 4) : 0;
    const double end = fractures ? onset + (std::asin(at_cut / amplitude) - phase) / omega : pi / 2 * (1 + bounce) / omega;
    const double middle = end / 2;
    world.step_world(middle, step, false);
    world.read(state.data());
    if (world.active_campbell_bodies().size() != 4 || world.pole_fall(pole_index)) {
        throw std::runtime_error("one car loads two distinct housings on the same anchored pole");
    }
    const double expected = amplitude * omega * std::cos(omega * (middle - onset) + phase);
    const double error = std::abs(state[car_index * stride + 5] - expected);
    near(error, 0, 8e-5, "the car responds to both housing springs");
    near(state[car_index * stride + 8], 0, 1e-9, "the transverse spring moment arms cancel during simultaneous loading");

    const auto& output = world.step_world(end - middle + 0.0001, step, false);
    std::array<bool, 2> loaded{};
    double work = 0;
    std::optional<double> release_time;
    for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
        const auto* row = output.data() + i;
        if (row[0] != 0 || row[16] != (fractures ? junction::physics_contact_breakaway : junction::physics_contact_anchored_pole)) continue;
        near(row[1] + row[2], 1, 0, "each housing contact identifies the same pair");
        const bool high = row[6] > (lower + upper) / 2;
        near(row[6], high ? upper : lower, 1e-9, "each housing retains a separate contact point");
        if (loaded[high]) throw std::runtime_error("coincident housing surfaces report a single spring");
        loaded[high] = true;
        near(row[3], end, 1.6e-5, "same body contact duration agrees with the spring solution");
        if (fractures) {
            if (release_time) near(row[3], *release_time, 1e-12, "both housings release at the same time");
            release_time = row[3];
            near(row[18], end - (high ? onset : 0), 1.6e-5, "staggered housing keeps its own contact age");
            const double compression = at_cut + (high ? -gap / 2 : gap / 2);
            near(row[17], 0.5 * stiffness * compression * compression, 0.13, "each of two same-car contacts supplies its share");
            work += row[17];
        }
    }
    if (!loaded[0] || !loaded[1] || !world.active_campbell_bodies().empty() || (world.pole_fall(pole_index) != nullptr) != fractures) {
        throw std::runtime_error("the two housing contacts must end with the expected pole state");
    }
    near(work, fractures ? budget : 0, 1e-8, "the shared base charges the same car's work once");
    if (!fractures) {
        world.read(state.data());
        near(state[car_index * stride + 5], -bounce * speed, 7e-6, "the two springs unload with the selected restitution");
    }
    return error;
}

enum class TwoPoleRelease { simultaneous, staggered, second_unloads };

void separate_pole_pulses(double step, TwoPoleRelease expected, double gap = 0, bool reverse = false) {
    junction::PhysicsWorld world;
    const std::array<std::size_t, 2> poles = reverse ? std::array<std::size_t, 2>{2, 0} : std::array<std::size_t, 2>{0, 2};
    world.set_ids(reverse ? std::vector<std::u16string>{u"high", u"car", u"low"} : std::vector<std::u16string>{u"low", u"car", u"high"});
    constexpr auto stride = junction::physics_body_stride;
    constexpr double radius = 0.33, stiffness = 150000;
    const bool simultaneous = expected == TwoPoleRelease::simultaneous;
    const bool hold_second = expected == TwoPoleRelease::second_unloads;
    const double staggered_budget = hold_second ? 10000.0 : 2400.0;
    const std::array budgets{1200.0, simultaneous ? 1200.0 : staggered_budget};
    const std::array elevations{0.48, 1.17};
    const std::array lateral{-1.8, 1.8};
    std::array<double, 3 * stride> state{};
    for (std::size_t i = 0; i < poles.size(); ++i) {
        const double x = i == 0 ? 0 : gap;
        const Row pole{1, x, lateral[i], 0, 0, 0, 0, 0, 0, pole_width, pole_width, pole_height, 0, 0, 1, -1, 0, 0, 0};
        std::copy(pole.begin(), pole.end(), state.begin() + poles[i] * stride);
    }
    const auto vehicle = car(-2 - radius, 0, 0);
    std::copy(vehicle.begin(), vehicle.end(), state.begin() + stride);
    world.sync(state.data());
    world.set_effect_kind(1, 0);
    std::array<double, 2> inverse{};
    for (std::size_t i = 0; i < poles.size(); ++i) {
        const double x = i == 0 ? 0 : gap;
        const std::vector<junction::PoleAttachmentMass> attachments{{12, {0, -lateral[i], elevations[i]}, std::array{2 * radius, 0.32, 0.24}}};
        junction::PoleFall housing({x, lateral[i], 0}, 0, {pole_width, pole_width, pole_height}, pole_mass, 0, 0, 0, 0.09, attachments);
        housing.enable_spatial_contacts(attachments);
        inverse[i] = housing.inverse_mass_at({x - radius, 0, elevations[i]}, {1, 0, 0}, {1, 0, 0});
        world.restore_anchored_pole(poles[i], housing);
        world.set_breakaway_support(poles[i], budgets[i], pole_mass, pole_mass * pole_width * pole_width / 6,
            true, true, 0, stiffness, 0, 0.09, {}, false, attachments);
    }
    const double config[6]{};
    world.begin_step(restitution, 0, true, nullptr, 0, config);

    const double first_frequency = std::sqrt(stiffness / car_mass);
    const double onset = std::asin(gap * first_frequency / speed) / first_frequency;
    const double omega = std::sqrt(2 * stiffness / car_mass);
    const double amplitude = std::hypot(gap / 2, speed * std::cos(first_frequency * onset) / omega);
    const double phase = std::asin(gap / (2 * amplitude));
    const double compression = std::sqrt(2 * budgets[0] / stiffness);
    const double angle_at_cut = std::asin((compression - gap / 2) / amplitude);
    const double cut = onset + (angle_at_cut - phase) / omega;
    const double at_cut = amplitude * omega * std::cos(angle_at_cut);
    const double single_recoil = (1 + restitution) * at_cut / (inverse[0] + 1 / car_mass);
    const double continued_speed = at_cut - single_recoil / car_mass;
    const double continued_amplitude = std::hypot(compression - gap, continued_speed / first_frequency);
    const double continued_phase = std::asin((compression - gap) / continued_amplitude);
    const double turning = cut + (pi / 2 - continued_phase) / first_frequency;
    double end = cut;
    if (hold_second) end = turning + restitution * pi / (2 * first_frequency);
    else if (!simultaneous) end += (std::asin(std::sqrt(2 * budgets[1] / stiffness) / continued_amplitude) - continued_phase) / first_frequency;
    const double sample = (onset + cut) / 2;
    world.step_world(sample, step, false);
    world.read(state.data());
    if (world.active_campbell_bodies().size() != 4 || world.pole_fall(poles[0]) || world.pole_fall(poles[1])) {
        throw std::runtime_error("two independent fixed bases must respond to the same moving vehicle");
    }
    near(state[stride + 5], amplitude * omega * std::cos(omega * (sample - onset) + phase), 7e-5, "both bases contribute to the live vehicle speed");

    std::array<double, 2> times{}, impulses{};
    std::vector<std::array<double, 5>> seen;
    const auto step_and_record = [&](double span) {
        const auto& output = world.step_world(span, step, false);
        for (std::size_t j = 5; j + junction::physics_contact_stride <= output.size(); j += junction::physics_contact_stride) {
            const auto* row = output.data() + j;
            if (row[0] == 0) seen.push_back({row[1], row[2], row[3], row[16], row[28]});
            if (row[0] != 0) continue;
            if (hold_second && row[16] == junction::physics_contact_anchored_pole && (row[1] == poles[1] || row[2] == poles[1])) {
                if (times[1] != 0 || row[28] != 0) throw std::runtime_error("the stronger base must finish one uninterrupted unloading pulse");
                times[1] = row[3];
                near(row[17], row[3] - onset, 2e-5, "the stronger base keeps its own contact onset until unloading");
                continue;
            }
            if (row[16] != junction::physics_contact_breakaway) continue;
            const std::size_t actor = row[row[1] == 1 ? 2 : 1];
            const std::size_t i = actor == poles[0] ? 0 : 1;
            if (times[i] != 0 || actor != poles[i]) throw std::runtime_error("each base must record its own fracture once");
            times[i] = row[3];
            impulses[i] = row[10];
            near(row[17], budgets[i], 1e-9, "each base retains its own fracture budget");
            near(row[18], row[3] - (i == 0 ? 0 : onset), 2e-5, "each base retains its own contact onset");
        }
    };
    if (!simultaneous) {
        const double middle = (cut + std::min(turning, end)) / 2;
        step_and_record(middle - sample);
        if (!world.pole_fall(poles[0]) || world.pole_fall(poles[1]) || world.active_campbell_bodies().size() != 2) {
            std::cerr << "gap=" << gap << " cut=" << cut << " end=" << end << " middle=" << middle << " states=" <<
                bool(world.pole_fall(poles[0])) << ',' << bool(world.pole_fall(poles[1])) << " active=" << world.active_campbell_bodies().size() << '\n';
            for (const auto& row : seen) std::cerr << row[0] << ' ' << row[1] << ' ' << row[2] << ' ' << row[3] << ' ' << row[4] << '\n';
            throw std::runtime_error("the other base must continue loading after the first release");
        }
        world.read(state.data());
        near(state[stride + 5], continued_amplitude * first_frequency * std::cos(first_frequency * (middle - cut) + continued_phase),
            2.6e-4, "the remaining spring keeps its compression after the first recoil");
        step_and_record(end - middle + 0.0002);
    } else {
        step_and_record(end - sample + 0.0002);
        near(times[0], times[1], 1e-10, "both fracture thresholds were crossed at the same time");
        const double share = (1 + restitution) * at_cut / (1 + (1 / inverse[0] + 1 / inverse[1]) / car_mass);
        for (std::size_t i = 0; i < times.size(); ++i) {
            near(impulses[i], 0.5 * car_mass * (speed - at_cut) + share / inverse[i], 0.012,
                "simultaneous release transmits one jointly solved recoil at each base");
        }
    }
    near(times[0], cut, 1.6e-5, "first base fracture time");
    near(times[1], end, 2.1e-5, "second base fracture or unloading time");
    if (hold_second) {
        world.read(state.data());
        near(state[stride + 5], -restitution * continued_amplitude * first_frequency, 2e-4,
            "the surviving base returns its own spring energy at the configured restitution");
    }
    const bool second_released = world.pole_fall(poles[1]) != nullptr;
    if (!world.pole_fall(poles[0]) || second_released != !hold_second || !world.active_campbell_bodies().empty()) {
        throw std::runtime_error("the poles must finish in the expected states with their spring rows retired");
    }
}

void finite_compression() {
    junction::PhysicsWorld world;
    world.set_ids({u"pole", u"car"});
    const Row pole{1, 0, 0, 0, 0, 0, 0, 0, 0, pole_width, pole_width, pole_height, 0, 0, 1, -1, 0, 0, 0};
    const auto vehicle = car(-2.25, 0, 0);
    constexpr auto stride = junction::physics_body_stride;
    std::array<double, 2 * stride> states{};
    std::copy(pole.begin(), pole.end(), states.begin());
    std::copy(vehicle.begin(), vehicle.end(), states.begin() + stride);
    world.sync(states.data());
    world.set_effect_kind(1, 0);
    constexpr double work = 3200, stiffness = 80000;
    world.set_breakaway_support(0, work, pole_mass, pole_mass * pole_width * pole_width / 6, false, false, 0, stiffness);
    const double config[6]{};
    world.begin_step(restitution, 0, true, nullptr, 0, config);

    const double onset = 0.05 / speed;
    const double frequency = std::sqrt(stiffness / car_mass);
    const double duration = std::asin(std::sqrt(2 * work / (car_mass * speed * speed))) / frequency;
    const double mid_loading = onset + duration / 2;
    world.step_world(mid_loading, 0.01, false);
    world.read(states.data());
    if (states[14] != 1 || world.active_campbell_bodies().size() != 2) throw std::runtime_error("the pole must stay anchored during compression");
    near(states[stride + 5], speed * std::cos(frequency * duration / 2), 1e-9, "anchored spring speed during compression");
    near(states[stride + 1], -2.2 + speed / frequency * std::sin(frequency * duration / 2), 1e-9, "anchored spring displacement");

    const auto& output = world.step_world(duration / 2 + 1e-5, 0.01, false);
    const double remaining = std::sqrt(speed * speed - 2 * work / car_mass);
    const double reduced_mass = 1 / (1 / car_mass + 1 / pole_mass);
    const double free_impulse = (1 + restitution) * remaining * reduced_mass;
    std::size_t releases = 0;
    for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
        const auto* row = output.data() + i;
        if (row[0] != 0 || row[16] != junction::physics_contact_breakaway) continue;
        ++releases;
        near(row[3], onset + duration, 1e-8, "finite pole release time");
        near(row[18], duration, 1e-10, "recorded compression duration");
        near(row[17], work, 1e-9, "finite release consumes the fracture work once");
        near(row[10], car_mass * (speed - remaining) + free_impulse, 1e-7, "compression and free impact impulse");
        near(row[13], work + 0.5 * reduced_mass * remaining * remaining * (1 - restitution * restitution), 1e-7,
            "compression and free impact energy");
    }
    world.read(states.data());
    if (releases != 1 || states[14] != 0 || !world.active_campbell_bodies().empty()) throw std::runtime_error("expected one finite release");
    near(states[5], free_impulse / pole_mass, 1e-9, "released pole speed");
}

void finite_anchored_pulse(double bounce, double work, double slide_speed = 0, double friction = 0) {
    junction::PhysicsWorld world;
    world.set_ids({u"pole", u"car"});
    const Row pole{1, 0, 0, 0, 0, 0, 0, 0, 0, pole_width, pole_width, pole_height, 0, 0, 1, -1, 0, 0, 0};
    auto vehicle = car(-2.25, 0, 0);
    vehicle[6] = slide_speed;
    vehicle[13] = 0;  // Isolate the linear impulse and energy in the sliding fixture.
    constexpr auto stride = junction::physics_body_stride;
    std::array<double, 2 * stride> states{};
    std::copy(pole.begin(), pole.end(), states.begin());
    std::copy(vehicle.begin(), vehicle.end(), states.begin() + stride);
    world.sync(states.data());
    world.set_effect_kind(1, 0);
    constexpr double stiffness = 80000, damage_fraction = 0.5;
    world.set_breakaway_support(0, work, pole_mass, pole_mass * pole_width * pole_width / 6, true, false, damage_fraction, stiffness);
    const double config[6]{};
    world.begin_step(bounce, friction, true, nullptr, 0, config);

    const double onset = 0.05 / speed;
    const double frequency = std::sqrt(stiffness / car_mass);
    const double peak_time = pi / (2 * frequency);
    const double duration = peak_time * (1 + bounce);
    // The sweep resolves first contact within its spatial tolerance before the analytical pulse starts.
    const double onset_tolerance = 1e-6 / speed;
    const double speed_tolerance = onset_tolerance * speed * frequency;
    double age = peak_time / 2;
    world.step_world(onset + age, 0.01, false);
    world.read(states.data());
    if (states[14] != 1 || world.active_campbell_bodies().size() != 2) throw std::runtime_error("expected an anchored loading pulse");
    near(states[stride + 5], speed / std::sqrt(2.0), speed_tolerance, "anchored loading speed");
    near(*world.breakaway_remaining_work(0), work, 1e-9, "loading does not spend support work");

    if (bounce > 0) {
        const double midpoint = peak_time * (1 + bounce / 2);
        world.step_world(midpoint - age, 0.01, false);
        age = midpoint;
        world.read(states.data());
        if (states[14] != 1 || world.active_campbell_bodies().size() != 2) throw std::runtime_error("expected an anchored unloading pulse");
        near(states[stride + 5], -bounce * speed / std::sqrt(2.0), speed_tolerance, "anchored unloading speed");
        near(*world.breakaway_remaining_work(0), work, 1e-9, "unfinished unloading does not spend support work");
    }

    const auto& output = world.step_world(duration - age + 1e-5, 0.01, false);
    const double energy = 0.5 * car_mass * speed * speed * (1 - bounce * bounce);
    const double normal_impulse = (1 + bounce) * car_mass * speed;
    const double tangent_impulse = std::min(car_mass * slide_speed, friction * normal_impulse);
    const double tangent_energy = tangent_impulse * (slide_speed - 0.5 * tangent_impulse / car_mass);
    std::size_t contacts = 0;
    for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
        const auto* row = output.data() + i;
        if (row[0] != 0) continue;
        ++contacts;
        near(row[16], 1, 0, "anchored contact source");
        near(row[3], onset + duration, onset_tolerance, "anchored pulse end time");
        near(row[17], duration, 1e-10, "anchored pulse duration");
        near(row[18], speed / frequency, 1e-9, "anchored peak compression");
        near(row[10], normal_impulse, 1e-7, "anchored normal impulse");
        near(std::abs(row[11]), tangent_impulse, 1e-7, "anchored tangent impulse");
        near(row[13], energy + tangent_energy, 1e-7, "anchored dissipated work");
        near(row[25], energy * damage_fraction, 1e-7, "anchored support damage");
    }
    world.read(states.data());
    if (contacts != 1 || states[14] != 1 || world.pole_fall(0) || !world.active_campbell_bodies().empty()) {
        throw std::runtime_error("expected one completed pulse with the pole still anchored");
    }
    near(states[5], 0, 0, "anchored pole speed");
    near(states[stride + 5], -bounce * speed, 1e-9, "anchored pulse exit speed");
    near(states[stride + 6], slide_speed - tangent_impulse / car_mass, 1e-9, "anchored pulse exit slip");
    near(*world.breakaway_remaining_work(0), work - energy * damage_fraction, 1e-7, "support work after unloading");
}

// Opt-in reproduction of an open defect, run with the argument release-continuity: at release the
// clearance restoration moves one body by the whole support stroke, sqrt(2 * 3200 / 16000) m.
void release_keeps_positions_continuous() {
    junction::PhysicsWorld world;
    world.set_ids({u"pole", u"car"});
    const Row pole{1, 0, 0, 0, 0, 0, 0, 0, 0, pole_width, pole_width, pole_height, 0, 0, 1, -1, 0, 0, 0};
    const auto striker = car(-2.21, 0, 0);
    constexpr auto stride = junction::physics_body_stride;
    std::array<double, 2 * stride> states{};
    std::copy(pole.begin(), pole.end(), states.begin());
    std::copy(striker.begin(), striker.end(), states.begin() + stride);
    world.sync(states.data());
    world.set_effect_kind(1, 0);
    world.set_breakaway_support(0, 3200, pole_mass, pole_mass * pole_width * pole_width / 6, false, false, 0, 16000);
    const double config[6]{};
    world.begin_step(restitution, 0, true, nullptr, 0, config);
    constexpr double dt = 0.005;
    auto previous = states;
    std::size_t releases = 0;
    for (int step = 0; step < 60; ++step) {
        const auto& output = world.step_world(dt, dt, false);
        for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
            const auto* row = output.data() + i;
            if (row[0] == 0 && row[16] == junction::physics_contact_breakaway) ++releases;
        }
        world.read(states.data());
        // The struck pole may leave faster than the car arrived, up to (1 + restitution) times as fast.
        near(states[stride + 1] - previous[stride + 1], 0, speed * dt + 1e-6, "car position step across release");
        near(states[1] - previous[1], 0, (1 + restitution) * speed * dt + 1e-6, "pole position step across release");
        previous = states;
    }
    if (releases != 1) throw std::runtime_error("expected one release");
}

}  // namespace

int main(int argc, char** argv) {
    try {
        if (argc > 1 && std::string(argv[1]) == "release-continuity") {
            release_keeps_positions_continuous();
            return 0;
        }
        constexpr double work = 12000;
        const auto below = strike(17000, true, false);
        const auto disabled = strike(work, false, false);
        if (below.pole || disabled.pole) throw std::runtime_error("the pole should stay anchored");
        const auto balanced = strike(work, true, false);
        if (!balanced.pole || balanced.impacts != 2 || balanced.fracture_contacts != 2) throw std::runtime_error("expected a shared release");
        near(balanced.fracture_work, work, 1e-8, "one shared fracture budget");
        near(balanced.pole->velocity()[0], 0, 1e-8, "opposed pole impulse");
        near(balanced.state[junction::physics_body_stride + 5], -0.4, 5e-8, "opposed vehicle rebound");
        near(balanced.impact_work, 2 * 0.5 * car_mass * (speed * speed - 0.4 * 0.4), 1e-4, "opposed kinetic ledger");
        const auto planar = strike(work, true, false, false, false);
        if (planar.pole || planar.state[14] != 0) throw std::runtime_error("planar breakaway should release without creating a spatial body");
        near(planar.fracture_work, work, 1e-8, "planar fracture budget");

        const auto crossed = strike(work, true, true);
        const auto reversed = strike(work, true, true, true);
        if (!crossed.pole || !reversed.pole) throw std::runtime_error("expected spatial release from perpendicular contacts");
        const double lever = 0.75 - pole_height / 2;
        const double impulse = (1 + restitution) * 2 / (1 / car_mass + 1 / pole_mass + lever * lever / transverse_inertia);
        const auto v = crossed.pole->velocity(), omega = crossed.pole->angular_velocity();
        near(v[0], impulse / pole_mass, 1e-7, "first spatial pole impulse");
        near(v[1], impulse / pole_mass, 1e-7, "second spatial pole impulse");
        near(omega[0], -lever * impulse / transverse_inertia, 1e-7, "first transverse rotation");
        near(omega[1], lever * impulse / transverse_inertia, 1e-7, "second transverse rotation");
        near(crossed.fracture_work, work, 1e-8, "perpendicular fracture work");
        near(reversed.fracture_work, work, 1e-8, "reordered fracture work");
        for (std::size_t i = 0; i < 3; ++i) {
            near(reversed.pole->velocity()[i], v[i], 1e-8, "group ordering leaves velocity unchanged");
            near(reversed.pole->angular_velocity()[i], omega[i], 1e-8, "group ordering leaves angular velocity unchanged");
        }
        different_thresholds();
        elastic_plastic_normal_contact();
        released_contact_survives_reordered_branch();
        subsequent_strike_on_released_pole();
        opposed_housing_contacts(false);
        opposed_housing_contacts(true);
        opposed_housing_contacts(true, 200000);
        opposed_housing_contacts(true, 200000, 0.02);
        opposed_housing_contacts(true, 200000, 0.02, 17000);
        finite_housing_pulse(3200, 0);
        finite_housing_pulse(10000, 0.20);
        finite_housing_pulse(3200, 12, true);
        articulated_housing_pulse(false, 3600);
        articulated_housing_pulse(true, 3600);
        articulated_housing_pulse(false, 50000);
        articulated_housing_pulse(false, 50000, 0.20);
        articulated_housing_pulse(false, 50000, 0, true);
        coupled_housing_pulse(12000, 0.0005);
        coupled_housing_pulse(12000, 0.00025);
        coupled_housing_pulse(50000, 0.0005);
        coupled_housing_pulse(50000, 0.0005, 0, 0);
        coupled_housing_pulse(12000, 0.0005, 0.04);
        const double housing_error = car_housing_pulses(3200, 0.0005);
        const double refined_housing = car_housing_pulses(3200, 0.00025, 0, restitution, true);
        if (refined_housing > 0.30 * housing_error + 1e-8) throw std::runtime_error("same-car housing pulses must converge when halving the step");
        car_housing_pulses(3200, 0.0005, 0.04);
        car_housing_pulses(10000, 0.0005);
        car_housing_pulses(10000, 0.0005, 0, 0);
        car_housing_pulses(3200, 0.0005, 0, restitution, false, 0.28);
        separate_pole_pulses(0.0005, TwoPoleRelease::simultaneous);
        separate_pole_pulses(0.00025, TwoPoleRelease::simultaneous, 0, true);
        separate_pole_pulses(0.0005, TwoPoleRelease::staggered);
        separate_pole_pulses(0.0005, TwoPoleRelease::staggered, 0.055, true);
        separate_pole_pulses(0.0005, TwoPoleRelease::second_unloads);
        finite_compression();
        finite_anchored_pulse(0, 8000);
        finite_anchored_pulse(restitution, 10000);
        finite_anchored_pulse(restitution, 10000, 0.25, 0.02);
        finite_anchored_pulse(1, 10000);
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
