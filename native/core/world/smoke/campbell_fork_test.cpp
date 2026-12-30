#include "world.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <stdexcept>

namespace {

using junction::PhysicsWorld;
using Row = std::array<double, junction::physics_body_stride>;
constexpr double mass = 1275, inertia = 2400, length = 4.63, branch_time = 0.08;
constexpr junction::CampbellMaterial material{18000, 30000, 120000};
constexpr double striker_stiffness = 400000, target_stiffness = 100000;

Row vehicle(double x, double speed) {
    return {1, x, 0, 0, 0, speed, 0, 0, 0, length, 1.78, 1.435, 1 / mass, 1 / inertia, 0, -1, 0, 0, 0};
}

void close(const char* label, double actual, double expected) {
    if (std::abs(actual - expected) <= 1e-10 * std::max(1.0, std::abs(expected))) return;
    std::fprintf(stderr, "%s: got %.14g, expected %.14g\n", label, actual, expected);
    throw std::runtime_error(label);
}

void place(PhysicsWorld& world, const Row& striker, const Row& target, bool block, bool reverse = false, bool recessed = false) {
    std::vector<std::u16string> ids = reverse ? std::vector<std::u16string>{u"target", u"striker"} :
        std::vector<std::u16string>{u"striker", u"target"};
    if (block) ids.push_back(u"block");
    world.set_ids(ids);

    std::array<double, 3 * junction::physics_body_stride> rows{};
    const auto put = [&](std::size_t index, const Row& body) {
        std::copy(body.begin(), body.end(), rows.begin() + index * body.size());
    };
    put(reverse ? 1 : 0, striker);
    put(reverse ? 0 : 1, target);
    if (block) {
        const double x = target[1] + length / 2 + 0.09 + 0.25;
        put(2, {1, x, 0, target[3], 0, 0, 0, 0, 0, 0.5, 1, 0.5, 0, 0, 1, -1, 0, 0, 0});
    }
    world.sync(rows.data());
    std::array<double, junction::physics_damage_input> damage{};
    damage[0] = 1;
    damage[2] = mass;
    damage[3] = inertia;
    damage[19] = damage[22] = 200000;
    damage[20] = damage[23] = 0.9;
    for (std::size_t i = 0; i < 2; ++i) {
        world.set_damage(i, damage.data(), damage.size());
        world.set_effect_kind(i, 0);
    }
    if (recessed) {
        constexpr junction::FrontPlanform corners{0.22, 0.3};
        world.set_front_planform(reverse ? 1 : 0, corners,
            {{1.435, corners, 0, junction::FrontPlanformBand::CenterRecess{0.44, 0.58, 0.22}}});
    }
}

const std::vector<double>& step(PhysicsWorld& world, double origin, double duration) {
    constexpr double config[6]{};
    world.begin_step(0.1, 0, false, nullptr, 0, config, origin);
    return world.step_world(duration, 0.002, false);
}

struct Result {
    double time, impulse, peak, front, rear;
};

Result verify(PhysicsWorld& world, bool coupled, bool interrupted) {
    const auto& output = step(world, branch_time, 0.72);
    const double source = coupled ? (interrupted ? junction::physics_contact_coupled_interrupted : junction::physics_contact_coupled)
                                  : (interrupted ? 2 : 1);
    const double* pulse = nullptr;
    const double* obstruction = nullptr;
    for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
        const auto* row = output.data() + i;
        if (row[0] != 0 || row[10] <= 0) continue;
        const auto& a = world.body_id(static_cast<std::size_t>(row[1]));
        const auto& b = world.body_id(static_cast<std::size_t>(row[2]));
        if (a == u"block" || b == u"block") {
            if (!obstruction) obstruction = row;
        } else if (row[16] == source) {
            if (pulse) throw std::runtime_error("vehicle pair emitted its pulse twice");
            pulse = row;
        }
    }
    if (!pulse || !(pulse[18] > material.yield_force / material.unloading_stiffness)) {
        throw std::runtime_error("missing a pulse with plastic deformation");
    }
    if (interrupted) {
        if (!obstruction) throw std::runtime_error("missing the interrupting obstruction collision");
        close("pulse interruption coincides with rigid contact", pulse[3], obstruction[3]);
        close("no unloaded residual measurement after interruption", pulse[19], 0);
    }
    const auto first = static_cast<std::size_t>(pulse[1]);
    const auto second = static_cast<std::size_t>(pulse[2]);
    const bool striker_first = world.body_id(first) == u"striker";
    const double front = pulse[striker_first ? 21 : 22];
    const double rear = pulse[striker_first ? 22 : 21];
    const double residual = material.residual_at_peak(pulse[18]);
    if (!interrupted) close("normal unload retains full residual", pulse[19], residual);
    close("striker share follows its configured face compliance", front, residual / 5);
    close("target share follows its configured face compliance", rear, residual * 4 / 5);
    const auto striker_crush = world.permanent_crush(striker_first ? first : second);
    const auto target_crush = world.permanent_crush(striker_first ? second : first);
    close("striker permanent front outline", striker_crush.front, front);
    close("target permanent rear outline", target_crush.rear, rear);
    for (const auto& span : {striker_crush.contact_spans[0], target_crush.contact_spans[1]}) {
        if (!span) throw std::runtime_error("missing onset contact span after resuming the pulse");
        close("right edge of centered contact", (*span)[0], -0.89);
        close("left edge of centered contact", (*span)[1], 0.89);
    }
    if (!world.active_campbell_bodies().empty()) throw std::runtime_error("ended pulse stayed active");
    return {pulse[3], pulse[10], pulse[18], front, rear};
}

void restart_running_contact(bool coupled, bool block) {
    PhysicsWorld original, fork, reordered;
    original.set_campbell_material(material, coupled, true,
        {{u"striker", {striker_stiffness, 0}}, {u"target", {0, target_stiffness}}});
    place(original, vehicle(0, 13), vehicle(length + 0.2, 1), false);
    step(original, 0, branch_time);
    if (original.active_campbell_bodies().size() != 2) throw std::runtime_error("checkpoint needs an active two-vehicle pulse");

    std::array<double, 2 * junction::physics_body_stride> snapshot{};
    original.read(snapshot.data());
    Row striker{1}, target{1};
    std::copy_n(snapshot.begin() + 1, junction::physics_body_stride - 1, striker.begin() + 1);
    std::copy_n(snapshot.begin() + junction::physics_body_stride + 1, junction::physics_body_stride - 1, target.begin() + 1);

    fork.copy_campbell_contacts(original);
    reordered.copy_campbell_contacts(original);
    place(original, striker, target, block);
    place(fork, striker, target, block);
    place(reordered, striker, target, block, true);

    const auto reference = verify(original, coupled, block);
    for (auto* branch : {&fork, &reordered}) {
        const auto actual = verify(*branch, coupled, block);
        close("same end time after branching", actual.time, reference.time);
        close("same impulse after branching", actual.impulse, reference.impulse);
        close("same peak after branching", actual.peak, reference.peak);
        close("same front shortening after branching", actual.front, reference.front);
        close("same rear shortening after branching", actual.rear, reference.rear);
    }
    std::printf("%s %s: %.6f s after checkpoint, %.3f mm front, %.3f mm rear\n",
        coupled ? "coupled" : "analytic", block ? "interrupted" : "unloaded", reference.time,
        reference.front * 1000, reference.rear * 1000);
}

void profiled_face_exit(bool coupled) {
    PhysicsWorld original, fork;
    original.set_campbell_material(material, coupled, false, {}, std::nullopt, false, true);
    auto target = vehicle(length + 0.2, 1);
    target[10] = 0.24;
    place(original, vehicle(0, 13), target, false, false, true);
    step(original, 0, branch_time);
    if (original.active_campbell_bodies().size() != 2) throw std::runtime_error("narrow target should load the recess floor");

    std::array<double, 2 * junction::physics_body_stride> snapshot{};
    original.read(snapshot.data());
    Row striker{1};
    std::copy_n(snapshot.begin() + 1, junction::physics_body_stride - 1, striker.begin() + 1);
    std::copy_n(snapshot.begin() + junction::physics_body_stride + 1, junction::physics_body_stride - 1, target.begin() + 1);
    target[6] = 2.5;
    fork.copy_campbell_contacts(original);
    place(original, striker, target, false, false, true);
    place(fork, striker, target, false, true, true);

    const double source = coupled ? junction::physics_contact_coupled_interrupted : 2;
    const auto exited = [&](PhysicsWorld& world) -> std::array<double, 2> {
        const auto& output = step(world, branch_time, 0.30);
        for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
            const auto* row = output.data() + i;
            if (row[0] != 0 || row[16] != source) continue;
            const double expected = (0.44 - 0.12 - 1e-7) / 2.5;
            if (std::abs(row[3] - expected) > 1e-6) {
                std::fprintf(stderr, "profiled face exit: got %.9f, expected %.9f\n", row[3], expected);
                throw std::runtime_error("profiled pulse ends at face edge");
            }
            if (!(row[10] > 0) || row[19] != 0 || !world.active_campbell_bodies().empty()) {
                throw std::runtime_error("lateral exit should report an interrupted pulse and release it");
            }
            return {row[3], row[10]};
        }
        throw std::runtime_error("did not report the face edge exit");
    };
    const auto baseline = exited(original), resumed = exited(fork);
    close("reindexed profiled pulse exit time", resumed[0], baseline[0]);
    close("reindexed profiled pulse impulse", resumed[1], baseline[1]);
    std::printf("%s profiled pulse leaves the face %.6f s after the checkpoint\n", coupled ? "coupled" : "analytic", baseline[0]);
}

void repeated_offset_pulses(bool coupled) {
    using namespace junction;
    PhysicsWorld original, resumed, reordered;
    const auto setup = [&](PhysicsWorld& world, double lateral, bool reverse) {
        world.set_campbell_material(material, coupled, true,
            {{u"striker", {striker_stiffness, 0}}, {u"target", {0, target_stiffness}}}, std::nullopt, true, true);
        auto striker = vehicle(0, 7);
        striker[2] = lateral;
        striker[10] = 0.24;
        place(world, striker, vehicle(length + 0.03, 0), false, reverse);
    };
    const auto pulse = [&](PhysicsWorld& world, bool reverse) {
        const auto& output = step(world, 0, 0.8);
        const double source = coupled ? physics_contact_coupled : 1;
        const double interrupted = coupled ? physics_contact_coupled_interrupted : 2;
        for (std::size_t i = 5; i + physics_contact_stride <= output.size(); i += physics_contact_stride) {
            const auto* row = output.data() + i;
            if ((row[16] == source || row[16] == interrupted) && (row[21] > 0 || row[22] > 0)) {
                return world.permanent_crush(reverse ? 0 : 1);
            }
        }
        throw std::runtime_error("offset pulse did not produce a permanent imprint");
    };
    setup(original, -0.63, false);
    const auto first = pulse(original, false);
    const double first_depth = first.depth_at(false, 1.78, -0.63);
    if (first_depth <= 0 || first.depth_at(false, 1.78, 0) != 0) {
        throw std::runtime_error("the first offset pulse must leave the center intact");
    }
    setup(resumed, 0.63, false);
    setup(reordered, 0.63, true);
    resumed.set_permanent_crush(1, first);
    reordered.set_permanent_crush(0, first);
    const auto second = pulse(resumed, false);
    const auto mirrored_order = pulse(reordered, true);
    const double second_depth = second.depth_at(false, 1.78, 0.63);
    if (second.depth_profiles[1].empty() || second_depth <= 0) throw std::runtime_error("the second offset must receive its own imprint");
    close("first pulse depth survives a disjoint pulse", second.depth_at(false, 1.78, -0.63), first_depth);
    close("two pulse imprints leave the center intact", second.depth_at(false, 1.78, 0), 0);
    close("both pulse imprints survive reindexing", mirrored_order.depth_at(false, 1.78, 0.63), second_depth);
    close("reindexed branch preserves the first pulse", mirrored_order.depth_at(false, 1.78, -0.63), first_depth);
    std::printf("%s disjoint pulse depths %.3f and %.3f mm\n", coupled ? "coupled" : "analytic",
        1000 * first_depth, 1000 * second_depth);
}

void moving_crush_imprint() {
    using namespace junction;
    constexpr double probe_y = -0.50, target_width = 2.5, checkpoint = 0.10;
    const auto rig = [&](PhysicsWorld& world, double sideways, bool tracking) {
        auto striker = vehicle(0, 8), target = vehicle(length + 0.03, 0);
        striker[2] = probe_y;
        striker[6] = sideways;
        striker[10] = 0.25;
        target[10] = target_width;
        striker[13] = target[13] = 0;
        world.set_campbell_material(material, true, true, {}, std::nullopt, true, false, false, 0, tracking);
        place(world, striker, target, false);
    };
    struct Imprint { LongitudinalCrush shape; double front, rear, impulse, time; };
    const auto finish = [&](PhysicsWorld& world, double start, bool reversed = false) {
        const auto& output = step(world, start, 0.60);
        const double* pulse = nullptr;
        for (std::size_t i = 5; i + physics_contact_stride <= output.size(); i += physics_contact_stride) {
            if (output[i] == 0 && output[i + 16] == physics_contact_coupled) {
                if (pulse) throw std::runtime_error("Moving crush must still come from one pulse");
                pulse = output.data() + i;
            }
        }
        if (!pulse || pulse[21] <= 0 || pulse[22] <= 0) throw std::runtime_error("Expected a resolved plastic pulse");
        close("moving imprint keeps the same total plastic travel", pulse[21] + pulse[22], pulse[19]);
        const auto first_is_probe = world.body_id(static_cast<std::size_t>(pulse[1])) == u"striker";
        return Imprint{world.permanent_crush(reversed ? 0 : 1), pulse[first_is_probe ? 21 : 22],
            pulse[first_is_probe ? 22 : 21], pulse[10], pulse[3]};
    };
    PhysicsWorld stationary, stationary_legacy;
    rig(stationary, 0, true);
    rig(stationary_legacy, 0, false);
    const auto fixed = finish(stationary, 0), fixed_legacy = finish(stationary_legacy, 0);
    for (const double sample : {-0.8, -0.62, -0.50, -0.39, -0.1}) {
        close("stationary loading paints the original contact zone",
            fixed.shape.depth_at(false, target_width, sample), fixed_legacy.shape.depth_at(false, target_width, sample));
    }

    PhysicsWorld moving, legacy, reordered;
    rig(moving, 4.0, true);
    rig(legacy, 4.0, false);
    step(moving, 0, checkpoint);
    if (moving.active_campbell_bodies().size() != 2) throw std::runtime_error("Expected plastic loading at the checkpoint");
    std::array<double, 2 * physics_body_stride> snapshot{};
    moving.read(snapshot.data());
    Row striker{1}, target{1};
    std::copy_n(snapshot.begin() + 1, striker.size() - 1, striker.begin() + 1);
    std::copy_n(snapshot.begin() + striker.size() + 1, target.size() - 1, target.begin() + 1);
    reordered.copy_campbell_contacts(moving);
    place(reordered, striker, target, false, true);

    const auto active = finish(moving, checkpoint), branch = finish(reordered, checkpoint, true);
    step(legacy, 0, checkpoint);
    const auto from_onset = finish(legacy, checkpoint);
    close("moving damage retains contact duration", active.time, from_onset.time);
    close("moving damage retains normal pulse impulse", active.impulse, from_onset.impulse);
    close("moving damage retains total shortening allocated to the target", active.rear, from_onset.rear);
    if (!(active.shape.depth_at(false, target_width, -0.55) < from_onset.shape.depth_at(false, target_width, -0.55) &&
        active.shape.depth_at(false, target_width, 0.12) > from_onset.shape.depth_at(false, target_width, 0.12) + 1e-4)) {
        throw std::runtime_error("The late loaded part of the face should receive a share of the permanent crush");
    }
    close("face outside the moving imprint stays intact", active.shape.depth_at(false, target_width, 1.15), 0);
    for (int i = -20; i <= 20; ++i) {
        const double y = i * 0.06;
        close("reindexed active pulse retains the same damage path", branch.shape.depth_at(false, target_width, y),
            active.shape.depth_at(false, target_width, y));
    }
    const auto probe_time = [&](const LongitudinalCrush& crush) {
        const auto bands = localized_box_bands(length, target_width, 1.435, crush);
        SweepBody face{0, 0, 0, 0, 0, 0, 0, 0, length, target_width, 1.435};
        face.front_bands = &bands;
        const SweepBody probe{-length / 2 - 0.11, 0.12, 0.30, 0, 1, 0, 0, 0, 0.02, 0.002, 0.10};
        SweepResult hit;
        if (!sweep_shape(probe, {}, face, {}, 0.50, hit)) throw std::runtime_error("Probe did not reach the swept plastic imprint");
        return hit.time;
    };
    const auto later = probe_time(active.shape), earlier = probe_time(from_onset.shape);
    close("a new probe contacts the untouched late station at the nominal time", earlier, 0.10);
    if (!(later - earlier > 0.07 && later - earlier < 0.09)) {
        throw std::runtime_error("The tracked moving imprint must also move the actual collision surface");
    }
    std::printf("Moving plastic imprint at lateral 0.12 m: %.3f mm, later probe delays %.3f ms\n",
        1000 * active.shape.depth_at(false, target_width, 0.12), (later - earlier) * 1000);
}

void inclined_face_pulse(bool coupled, bool compound) {
    using namespace junction;
    constexpr double speed = 8, height = 1.435, shoulder = 0.60, setback = 0.50;
    constexpr double probe_z = 0.94, checkpoint = 0.067;
    constexpr CampbellMaterial inclined_material{30000, 850000, 950000};
    const double slope = setback / (height - shoulder);
    const double nx = 1 / std::hypot(1.0, slope), nz = nx * slope;
    const double onset = (0.15 + slope * (probe_z - shoulder)) / speed;
    const double effective_mass = mass / (2 * nx * nx);
    const CampbellContact expected(effective_mass, speed * nx, inclined_material);
    const FrontPlanform corners{0.24, 0.30};
    const std::vector<FrontPlanformBand> bands{{shoulder, corners}, {height, corners, setback}};
    auto target = vehicle(length + 0.15, 0);
    target[3] = probe_z;
    target[10] = 0.26;
    target[11] = 0.18;
    const auto set_geometry = [&](PhysicsWorld& world, std::size_t striker) {
        world.set_front_planform(striker, corners, bands, true);
        if (!compound) return;
        // Both support features span lateral tessellation seams. The old marks do not reach this slope.
        LongitudinalCrush striker_crush, target_crush;
        striker_crush.localized = target_crush.localized = true;
        striker_crush.add_shortening(true, 1.78, LongitudinalCrush::LateralSpan{0, 0.3}, 0.12, 1);
        target_crush.add_shortening(true, 0.26, LongitudinalCrush::LateralSpan{0.02, 0.09}, 0.04, 1);
        world.set_permanent_crush(striker, striker_crush);
        world.set_permanent_crush(1 - striker, target_crush);
    };
    const auto setup = [&](PhysicsWorld& world, bool profiled) {
        world.set_campbell_material(inclined_material, coupled, false, {}, std::nullopt, false, profiled);
        place(world, vehicle(0, speed), target, false);
        set_geometry(world, 0);
    };
    PhysicsWorld rigid;
    setup(rigid, false);
    const auto& control = step(rigid, 0, 0.24);
    if (control.size() < 5 + physics_contact_stride || control[5 + 16] != physics_contact_spatial_box) {
        throw std::runtime_error("the rigid control must reach the inclined face without a pulse");
    }

    PhysicsWorld original, fork;
    setup(original, true);
    step(original, 0, checkpoint);
    if (original.active_campbell_bodies().size() != 2) throw std::runtime_error("expected a spatial pulse on the inclined face");
    std::array<double, physics_body_stride * 2> snapshot{};
    original.read(snapshot.data());
    Row striker_after{1}, target_after{1};
    std::copy_n(snapshot.begin() + 1, physics_body_stride - 1, striker_after.begin() + 1);
    std::copy_n(snapshot.begin() + physics_body_stride + 1, physics_body_stride - 1, target_after.begin() + 1);
    fork.copy_campbell_contacts(original);
    place(fork, striker_after, target_after, false, true);
    set_geometry(fork, 1);

    PhysicsWorld blocked, reordered;
    for (const auto reverse : {false, true}) {
        auto& world = reverse ? reordered : blocked;
        world.copy_campbell_contacts(original);
        place(world, striker_after, target_after, true, reverse);
        set_geometry(world, reverse ? 1 : 0);
    }

    PhysicsWorld sliding;
    sliding.copy_campbell_contacts(original);
    constexpr double side_speed = 12.5;
    target_after[6] = side_speed;
    place(sliding, striker_after, target_after, false);
    set_geometry(sliding, 0);

    const auto check = [&](PhysicsWorld& world) -> std::array<double, 2> {
        const auto& output = step(world, checkpoint, 0.24);
        const double source = coupled ? physics_contact_coupled : 1;
        for (std::size_t i = 5; i + physics_contact_stride <= output.size(); i += physics_contact_stride) {
            const auto* row = output.data() + i;
            if (row[16] != source) continue;
            const double total_impulse = effective_mass * (expected.at(0).closing - expected.at(expected.duration()).closing);
            if (std::abs(row[3] + checkpoint - onset - expected.duration()) > 8e-6 ||
                std::abs(row[10] - total_impulse) > 0.12 ||
                std::abs(row[18] - expected.peak_compression()) > 3e-6) {
                std::fprintf(stderr, "inclined pulse: time %.9f vs %.9f, impulse %.5f vs %.5f, peak %.8f vs %.8f\n",
                    row[3] + checkpoint, onset + expected.duration(), row[10], total_impulse, row[18], expected.peak_compression());
                throw std::runtime_error("inclined pulse disagrees with the projected mass law");
            }
            close("inclined pulse reports its spatial normal", row[26], nz);
            close("inclined pulse retains horizontal projection", row[7], nx);
            if (row[27] != 1 || !world.active_campbell_bodies().empty()) throw std::runtime_error("inclined pulse did not unload");
            return {row[3], row[10]};
        }
        for (std::size_t i = 5; i + physics_contact_stride <= output.size(); i += physics_contact_stride) {
            const auto* row = output.data() + i;
            std::fprintf(stderr, "inclined record %.0f at %.9f s: source %.0f, age %.9f, depth %.9f, impulse %.4f\n",
                row[0], row[3], row[16], row[17], row[18], row[10]);
        }
        throw std::runtime_error("inclined pulse did not report a complete load and unload");
    };
    const auto a = check(original), b = check(fork);
    close("reindexed inclined pulse end", a[0], b[0]);
    close("reindexed inclined pulse impulse", a[1], b[1]);
    std::printf("%s inclined pulse with %s hulls finishes %.6f s after onset with %.2f N s\n",
        coupled ? "coupled" : "analytic", compound ? "precrushed" : "intact", a[0] + checkpoint - onset, a[1]);

    const double interrupted = coupled ? physics_contact_coupled_interrupted : 2;
    const auto blocked_pulse = [&](PhysicsWorld& world) -> std::array<double, 2> {
        const auto& output = step(world, checkpoint, 0.24);
        const double* pulse = nullptr;
        const double* obstruction = nullptr;
        for (std::size_t i = 5; i + physics_contact_stride <= output.size(); i += physics_contact_stride) {
            const auto* row = output.data() + i;
            if (row[0] != 0 || row[10] <= 0) continue;
            if (row[16] == interrupted && !pulse) pulse = row;
            if ((row[1] == 2 || row[2] == 2) && !obstruction) obstruction = row;
        }
        if (!pulse || !obstruction || pulse[27] != 1 || pulse[19] != 0 || pulse[10] >= a[1]) {
            throw std::runtime_error("obstruction must interrupt the inclined pulse during loading or unloading");
        }
        close("inclined pulse ends at the obstruction impact", pulse[3], obstruction[3]);
        close("interrupted inclined pulse retains its original normal", pulse[26], nz);
        return {pulse[3], pulse[10]};
    };
    const auto stopped = blocked_pulse(blocked), reordered_stop = blocked_pulse(reordered);
    close("reindexed obstruction time", stopped[0], reordered_stop[0]);
    close("reindexed impulse when blocked", stopped[1], reordered_stop[1]);
    std::printf("%s inclined pulse interrupted by obstruction %.6f s after the checkpoint\n",
        coupled ? "coupled" : "analytic", stopped[0]);

    const auto& output = step(sliding, checkpoint, 0.24);
    const double edge = (1.78 / 2 - corners.corner_width - 0.26 / 2 - 1e-7) / side_speed;
    for (std::size_t i = 5; i + physics_contact_stride <= output.size(); i += physics_contact_stride) {
        const auto* row = output.data() + i;
        if (row[0] != 0 || row[16] != interrupted) continue;
        if (std::abs(row[3] - edge) > 2e-6 || row[10] <= 0 || row[10] >= a[1] || row[19] != 0 || row[27] != 1) {
            std::fprintf(stderr, "inclined face exit: time %.9f vs %.9f, impulse %.5f, residual %.8f\n", row[3], edge, row[10], row[19]);
            throw std::runtime_error("inclined pulse must stop at the exposed face edge");
        }
        close("inclined edge exit reports its spatial normal", row[26], nz);
        std::printf("%s inclined pulse left the face %.6f s after the checkpoint\n", coupled ? "coupled" : "analytic", row[3]);
        return;
    }
    throw std::runtime_error("inclined pulse did not report its face edge exit");
}

void sprung_face_pulse() {
    using namespace junction;
    constexpr double speed = 8, height = 1.435, shoulder = 0.60, setback = 0.50;
    constexpr double probe_height = 0.94, checkpoint = 0.063;
    constexpr CampbellMaterial stiffness{30000, 850000, 950000};
    const FrontPlanform corners{0.24, 0.30};
    const std::vector<FrontPlanformBand> bands{{shoulder, corners}, {height, corners, setback}};
    auto target = vehicle(length + 0.15, 0);
    target[2] = 0.16;
    target[3] = probe_height;
    target[10] = 0.18;
    target[11] = 0.18;
    using VehicleOutput = std::array<double, 2 * vehicle_output_stride>;
    const auto suspension = [&](PhysicsWorld& world, std::size_t striker, const VehicleOutput& saved = {}, VehicleHeave heave = {}) {
        std::array<double, 3 * vehicle_input_stride> tyres{};
        auto* row = tyres.data() + striker * vehicle_input_stride;
        const std::array<double, 8> spec{1, mass, inertia, 1.3, 1.3, 1.78, 1.5, 0.55};
        std::copy(spec.begin(), spec.end(), row);
        row[21] = 1700;
        row[22] = 36000;
        row[23] = 2400;
        row[24] = 1350;
        std::copy_n(saved.begin() + 4, 4, row + 28);
        world.set_front_planform(striker, corners, bands, true);
        world.sync_vehicles(tyres.data());
        GuardrailVehicleGeometry geometry{0.62, 0.205, 1.28, 0.225, 0.6, 0.6, true,
            VehicleAxleSuspension{65000, 65000, 3500, 3500}};
        geometry.chassis_front_planform = true;
        world.set_guardrail_vehicle_geometry(striker, geometry);
        world.restore_guardrail_heave(striker, heave);
    };
    const auto setup = [&](PhysicsWorld& world, bool enabled, double side) {
        auto probe = target;
        probe[2] *= side;
        world.set_campbell_material(stiffness, true, false, {}, std::nullopt, false, enabled);
        place(world, vehicle(0, speed), probe, false);
        suspension(world, 0);
    };
    const auto read = [](PhysicsWorld& world, bool reverse = false) {
        VehicleOutput output{};
        world.read_vehicles(output.data());
        std::array<double, 2 * physics_body_stride> state{};
        world.read(state.data());
        const auto s = reverse ? vehicle_output_stride : 0;
        const auto b = reverse ? physics_body_stride : 0;
        return std::array{output[s+4], output[s+5], output[s+6], output[s+7], world.guardrail_heave(reverse ? 1 : 0)->displacement,
            world.guardrail_heave(reverse ? 1 : 0)->rate, state[b+5], state[b+6], state[physics_body_stride-b+5], state[physics_body_stride-b+6]};
    };

    PhysicsWorld rigid;
    setup(rigid, false, 1);
    const auto& control = step(rigid, 0, checkpoint);
    if (control.size() < 5 + physics_contact_stride || control[5 + 16] != physics_contact_spatial_box) {
        for (std::size_t i = 5; i + physics_contact_stride <= control.size(); i += physics_contact_stride) {
            const auto* row = control.data() + i;
            std::fprintf(stderr, "control record %.0f at %.9f s: source %.0f, impulse %.6f, nz %.6f\n", row[0], row[3], row[16], row[10], row[26]);
        }
        throw std::runtime_error("the sprung rigid control should hit the same high target at onset");
    }
    PhysicsWorld left, right, fork, refined;
    setup(left, true, 1);
    setup(right, true, -1);
    setup(refined, true, 1);
    constexpr double settings[6]{};
    refined.begin_step(0.1, 0, false, nullptr, 0, settings);
    refined.step_world(checkpoint, 0.00025, false);
    for (auto* world : {&left, &right}) {
        const auto& output = step(*world, 0, checkpoint);
        if (output.size() != 5 || world->active_campbell_bodies().size() != 2) {
            throw std::runtime_error("the sprung contact should still be loading at the checkpoint");
        }
    }
    const auto first = read(left), mirrored = read(right);
    if (!(first[1] > 0 && first[3] < 0 && first[5] < 0 && first[8] > 0)) {
        throw std::runtime_error("the ongoing pulse must transfer pitch, roll, heave and target translation");
    }
    for (const std::size_t index : {0, 1, 4, 5, 6, 8}) close("mirror preserves surge, pitch and heave", first[index], mirrored[index]);
    for (const std::size_t index : {2, 3, 7, 9}) close("mirror reverses roll and lateral motion", first[index], -mirrored[index]);

    std::array<double, 2 * physics_body_stride> snapshot{};
    VehicleOutput saved{};
    left.read(snapshot.data());
    left.read_vehicles(saved.data());
    Row striker_after{1}, target_after{1};
    std::copy_n(snapshot.begin() + 1, physics_body_stride - 1, striker_after.begin() + 1);
    std::copy_n(snapshot.begin() + physics_body_stride + 1, physics_body_stride - 1, target_after.begin() + 1);
    fork.copy_campbell_contacts(left);
    place(fork, striker_after, target_after, false, true);
    suspension(fork, 1, saved, *left.guardrail_heave(0));

    const auto finish = [&](PhysicsWorld& world, bool reverse, double interval = 0.002) -> std::array<double, 4> {
        world.begin_step(0.1, 0, false, nullptr, 0, settings, checkpoint);
        const auto& output = world.step_world(0.23, interval, false);
        for (std::size_t i = 5; i + physics_contact_stride <= output.size(); i += physics_contact_stride) {
            const auto* row = output.data() + i;
            if (row[0] != 0 || row[16] != physics_contact_coupled) continue;
            const auto end = read(world, reverse);
            close("integrated normal impulse equals the loss of horizontal momentum", row[7] * row[10], mass * (speed - end[6]));
            close("the other vehicle gains equal horizontal momentum", row[7] * row[10], mass * end[8]);
            close("integrated normal impulse equals the lateral momentum transfer", row[8] * row[10], mass * end[9]);
            if (row[17] <= 0.05 || row[26] <= 0 || row[27] != 1 || !world.active_campbell_bodies().empty()) {
                throw std::runtime_error("expected sustained three-dimensional compression followed by unloading");
            }
            return {row[3], row[10], row[26], end[4]};
        }
        throw std::runtime_error("the sprung pulse did not report unloading");
    };
    const auto baseline = finish(left, false), resumed = finish(fork, true);
    for (std::size_t i = 0; i < baseline.size(); ++i) close("reindexed sprung pulse and heave", resumed[i], baseline[i]);
    const auto fine = finish(refined, false, 0.00025);
    if (std::abs(baseline[0] - fine[0]) > 0.00008 || std::abs(baseline[1] - fine[1]) > 8) {
        std::fprintf(stderr, "sprung refinement: end %.9f vs %.9f, impulse %.5f vs %.5f\n", baseline[0], fine[0], baseline[1], fine[1]);
        throw std::runtime_error("sprung pulse should converge as the step is halved");
    }
    std::printf("Sprung pulse ended after %.6f s with %.2f N s; while loading, pitch %.5f, roll %.5f, heave %.5f\n",
        baseline[0] + checkpoint, baseline[1], first[0], first[2], first[4]);
    std::printf("Halving the sprung time step changes unload time by %.3f us and impulse by %.3f N s\n",
        1e6 * std::abs(baseline[0] - fine[0]), std::abs(baseline[1] - fine[1]));

    PhysicsWorld both;
    both.set_ids({u"sprung", u"left", u"right"});
    both.set_campbell_material(stiffness, true, false, {}, std::nullopt, false, true);
    const auto striker = vehicle(0, speed);
    auto opposite = target;
    target[2] = 0.29;
    opposite[2] = -target[2];
    std::array<double, 3 * physics_body_stride> rows{};
    std::copy(striker.begin(), striker.end(), rows.begin());
    std::copy(target.begin(), target.end(), rows.begin() + physics_body_stride);
    std::copy(opposite.begin(), opposite.end(), rows.begin() + 2 * physics_body_stride);
    both.sync(rows.data());
    for (std::size_t i = 0; i < 3; ++i) both.set_effect_kind(i, 0);
    suspension(both, 0);
    step(both, 0, checkpoint);
    if (both.active_campbell_bodies().size() != 4 || both.guardrail_heave(0)->rate >= 0) {
        throw std::runtime_error("both contacts must load the same sprung body");
    }
    std::array<double, 3 * vehicle_output_stride> sprung_sample{};
    both.read_vehicles(sprung_sample.data());
    close("opposing contact roll moments cancel", sprung_sample[7], 0);
    const auto& both_events = step(both, checkpoint, 0.23);
    both.read(rows.data());
    double total_impact_x = 0;
    std::size_t unloaded = 0;
    for (std::size_t i = 5; i + physics_contact_stride <= both_events.size(); i += physics_contact_stride) {
        const auto* row = both_events.data() + i;
        if (row[0] != 0 || row[16] != physics_contact_coupled) continue;
        total_impact_x += row[10] * row[7] * (row[1] == 0 ? 1 : -1);
        ++unloaded;
    }
    if (unloaded != 2) throw std::runtime_error("shared sprung body should unload both contacts");
    close("both contact impulses are carried by the sprung body's change in momentum", total_impact_x, mass * (speed - rows[5]));
    close("the two probes gain equal forward speed", rows[physics_body_stride + 5], rows[2 * physics_body_stride + 5]);
    std::printf("Two simultaneous pulses unload through the same sprung body with %.2f N s of total forward impulse\n", total_impact_x);
}

void coupled_contact_friction() {
    using namespace junction;
    constexpr double speed = 6, mu = 0.12, reduced_mass = mass / 2, k = 160000;
    constexpr CampbellMaterial elastic{1e7, k, k};
    for (const double slip : {-3.0, 0.4, 3.0}) {
        auto a = vehicle(0, speed), b = vehicle(length + 0.15, 0);
        a[6] = slip;
        a[13] = b[13] = 0;
        PhysicsWorld world;
        world.set_campbell_material(elastic, true, false, {}, std::nullopt, false, false, false, mu);
        place(world, a, b, false);
        constexpr double checkpoint = 0.10;
        step(world, 0, checkpoint);
        std::array<double, 2 * physics_body_stride> rows{};
        world.read(rows.data());
        const double impulse_so_far = mass * (speed - rows[5]);
        const double tangent_so_far = mass * (slip - rows[6]);
        close("friction acts before the pulse ends", std::abs(tangent_so_far),
            std::min(reduced_mass * std::abs(slip), mu * impulse_so_far));
        if (world.active_campbell_bodies().size() != 2) throw std::runtime_error("expected a running frictional pulse");

        PhysicsWorld fork;
        fork.copy_campbell_contacts(world);
        std::copy_n(rows.begin() + 1, a.size() - 1, a.begin() + 1);
        std::copy_n(rows.begin() + a.size() + 1, b.size() - 1, b.begin() + 1);
        place(fork, a, b, false, true);
        const auto check = [&](PhysicsWorld& actor, bool reversed) {
            const auto& output = step(actor, checkpoint, 0.30);
            const double* pulse = nullptr;
            for (std::size_t i = 5; i + physics_contact_stride <= output.size(); i += physics_contact_stride) {
                if (output[i] != 0 || output[i + 16] != physics_contact_coupled) continue;
                if (pulse) throw std::runtime_error("expected only one unloading event");
                pulse = output.data() + i;
            }
            if (!pulse) {
                std::fprintf(stderr, "Slip %.3f with %zu active bodies after %.3f s\n", slip, actor.active_campbell_bodies().size(), checkpoint + 0.30);
                for (std::size_t i = 5; i + physics_contact_stride <= output.size(); i += physics_contact_stride) {
                    std::fprintf(stderr, "contact row %.0f, source %.0f, duration %.6f s\n", output[i], output[i + 16], output[i + 17]);
                }
                throw std::runtime_error("expected the frictional pulse to unload");
            }
            const double duration = std::acos(-1.0) * std::sqrt(reduced_mass / k);
            if (std::abs(pulse[17] - duration) > 0.00003) throw std::runtime_error("elastic duration with independent tangent");
            const double expected_tangent = std::copysign(std::min(mu * pulse[10], reduced_mass * std::abs(slip)), slip);
            close("Coulomb impulse reaches the bound or stops sliding", pulse[11], expected_tangent);
            actor.read(rows.data());
            const auto first = rows.data() + (reversed ? physics_body_stride : 0);
            const auto second = rows.data() + (reversed ? 0 : physics_body_stride);
            close("forward momentum", first[5] + second[5], speed);
            close("sideways momentum", first[6] + second[6], slip);
            close("sideways impulse agrees with the final velocities", mass * second[6], expected_tangent);
            if ((first[6] - second[6]) * slip < -1e-10) throw std::runtime_error("friction reversed the slip");
            const double final_squares = first[5] * first[5] + second[5] * second[5] + first[6] * first[6] + second[6] * second[6];
            close("vehicle contact work agrees with lost kinetic energy", pulse[13], mass * (speed * speed + slip * slip - final_squares) / 2);
            close("an elastic pulse reports only tangential energy loss", pulse[28], pulse[13]);
            return std::array{pulse[17], pulse[10], pulse[11], pulse[13]};
        };
        const auto result = check(world, false), restarted = check(fork, true);
        for (std::size_t i = 0; i < result.size(); ++i) close("friction survives a reordered pulse checkpoint", restarted[i], result[i]);
        std::printf("Campbell slip %.2f m/s: tangent %.3f N s, work %.3f J\n", slip, result[2], result[3]);
    }
}

void coupled_friction_face_exit() {
    using namespace junction;
    PhysicsWorld world;
    world.set_campbell_material({1e7, 160000, 160000}, true, false, {}, std::nullopt, false, false, false, 0.12);
    auto a = vehicle(0, 6), b = vehicle(length + 0.15, 0);
    a[2] = 0.4;
    a[6] = 12;
    a[13] = b[13] = 0;
    place(world, a, b, false);
    const auto& output = step(world, 0, 0.30);
    for (std::size_t i = 5; i + physics_contact_stride <= output.size(); i += physics_contact_stride) {
        const auto* row = output.data() + i;
        if (row[0] != 0 || row[16] != physics_contact_coupled_interrupted) continue;
        if (!(row[17] > 0.085 && row[17] < 0.11) || !(row[11] > 0 && row[11] <= 0.12 * row[10] + 1e-8)) {
            throw std::runtime_error("expected Coulomb loading only up to the edge of the bumper");
        }
        std::printf("Campbell friction leaves the bumper after %.3f ms\n", row[17] * 1000);
        return;
    }
    throw std::runtime_error("the pulse must finish when the opposing faces lose lateral overlap");
}

void inclined_coupled_friction() {
    using namespace junction;
    constexpr double speed = 8, slip = 0.55, mu = 0.14;
    constexpr CampbellMaterial elastic{1e7, 420000, 420000};
    PhysicsWorld world;
    world.set_campbell_material(elastic, true, false, {}, std::nullopt, false, true, false, mu);
    auto a = vehicle(0, speed), b = vehicle(length + 0.15, 0);
    a[6] = slip;
    a[13] = b[13] = 0;
    b[3] = 0.94;
    b[10] = 0.26;
    b[11] = 0.18;
    place(world, a, b, false);
    const FrontPlanform corners{0.24, 0.30};
    world.set_front_planform(0, corners, {{0.60, corners}, {1.435, corners, 0.50}}, true);
    const auto& output = step(world, 0, 0.31);
    const double* pulse = nullptr;
    for (std::size_t i = 5; i + physics_contact_stride <= output.size(); i += physics_contact_stride) {
        if (output[i] == 0 && output[i + 16] == physics_contact_coupled && output[i + 27] == 1) pulse = output.data() + i;
    }
    if (!pulse || !(pulse[26] > 0.3 && pulse[11] > 0 && pulse[11] <= mu * pulse[10] + 1e-8 && pulse[13] > 1)) {
        throw std::runtime_error("expected a dissipative spatial friction impulse inside the cone");
    }
    std::array<double, 2 * physics_body_stride> rows{};
    world.read(rows.data());
    const auto other = rows.data() + physics_body_stride;
    close("spatial friction exchanges sideways momentum", rows[6] + other[6], slip);
    if (!(other[6] > 0)) throw std::runtime_error("spatial probe must gain lateral velocity");
    const double final_squares = rows[5] * rows[5] + other[5] * other[5] + rows[6] * rows[6] + other[6] * other[6];
    close("spatial projected contact work matches the kinetic loss", pulse[13], mass * (speed * speed + slip * slip - final_squares) / 2);
    close("the inclined elastic pulse attributes its loss to friction", pulse[28], pulse[13]);
    std::printf("Inclined Campbell face: tangent %.3f N s, work %.3f J\n", pulse[11], pulse[13]);
}

}  // namespace

int main() {
    for (const bool coupled : {false, true}) {
        for (const bool blocked : {false, true}) restart_running_contact(coupled, blocked);
        profiled_face_exit(coupled);
        repeated_offset_pulses(coupled);
        inclined_face_pulse(coupled, false);
        inclined_face_pulse(coupled, true);
    }
    sprung_face_pulse();
    moving_crush_imprint();
    coupled_contact_friction();
    coupled_friction_face_exit();
    inclined_coupled_friction();
}
