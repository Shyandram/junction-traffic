#include "guardrail_dynamics.h"
#include "contact.h"
#include "spatial_vector.h"
#include "world.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <stdexcept>
#include <utility>
#include <vector>

namespace {

using junction::GuardrailDynamicContact;
using junction::GuardrailDynamicSection;
using junction::advance_guardrail_dynamics;

void near(const char* label, double actual, double expected, double tolerance) {
    if (std::abs(actual - expected) <= tolerance) return;
    std::fprintf(stderr, "%s: got %.12g, expected %.12g\n", label, actual, expected);
    throw std::runtime_error("Guardrail dynamics check failed");
}

double mechanical_energy(const std::vector<GuardrailDynamicSection>& sections, const std::vector<double>& joints) {
    double total = 0;
    for (std::size_t i = 0; i < sections.size(); ++i) {
        const auto& section = sections[i];
        const double offset = section.plastic ? section.plastic->offset : 0;
        const double elastic = section.displacement - offset;
        const double post_elastic = section.post_loading ? section.post_loading->curve->elastic_displacement(
            section.displacement, section.post_loading->peak, section.post_stiffness) : section.displacement;
        total += 0.5 * (section.mass * section.velocity * section.velocity + section.stiffness * elastic * elastic +
            section.post_stiffness * post_elastic * post_elastic);
        if (section.plastic) {
            const double tangent = section.plastic->post_yield_stiffness;
            const double hardening = tangent / (1 - tangent / section.stiffness);
            total += 0.5 * hardening * offset * offset;
        }
        if (i == 0) continue;
        const auto& left = sections[i - 1];
        double strain = left.displacement - section.displacement;
        if (left.next_joint_tension) total += left.next_joint_tension->load(strain).stored_energy;
        if (const auto& joint = left.next_joint_plastic) {
            const double offset = joint->state.permanent_offset;
            const double h = joint->law.post_yield_stiffness / (1 - joint->law.post_yield_stiffness / joints[i - 1]);
            strain -= offset;
            total += 0.5 * h * offset * offset;
        }
        total += 0.5 * joints[i - 1] * strain * strain;
    }
    return total;
}

void supported_joint_tension() {
    using namespace junction;
    constexpr double mass = 50, speed = 2.4, transverse = 1900, axial = 1.2e6, slack = 0.02, chord = 2;
    const std::vector<double> joints{transverse};
    const double energy = mass * speed * speed;
    const GuardrailTensionLink link{{axial, slack}, {chord, 0}};
    const double engage = std::sqrt(slack * (2 * chord + slack));
    near("slack link stores no energy", link.load(engage / 2).stored_energy, 0, 0);
    double lower = engage, upper = std::sqrt(2 * energy / transverse);
    for (int i = 0; i < 50; ++i) {
        const double trial = (lower + upper) / 2;
        if (0.5 * transverse * trial * trial + link.load(trial).stored_energy >= energy) upper = trial;
        else lower = trial;
    }
    const double peak_expected = (lower + upper) / 2;
    for (const double sign : {-1.0, 1.0}) {
        constexpr double dt = 0.0002;
        std::vector<GuardrailDynamicSection> rail{{mass, 0, 0, 0, sign * speed}, {mass, 0, 0, 0, -sign * speed}};
        rail[0].next_joint_tension = link;
        double peak = 0;
        bool unloading = false, slack_again = false;
        for (int i = 0; i < 4000; ++i) {
            const auto step = advance_guardrail_dynamics(rail, joints, dt);
            const double difference = sign * (rail[0].displacement - rail[1].displacement);
            peak = std::max(peak, difference);
            near("tension transfers equal transverse impulses", mass * (rail[0].velocity + rail[1].velocity), 0, 1e-8);
            near("elastic tension returns its stored work", mechanical_energy(rail, joints), energy, 1e-6);
            near("a tension-only spring dissipates no energy", step.support_dissipation, 0, 0);
            unloading |= sign * (rail[0].velocity - rail[1].velocity) < 0;
            if (unloading && difference < engage && link.load(difference).tension == 0) {
                slack_again = true;
                break;
            }
        }
        near("transverse peak follows the chord-energy equation", peak, peak_expected, 5e-7);
        if (!slack_again) throw std::runtime_error("unloaded link did not return to slack");
    }
    const GuardrailTensionLink crooked{{axial, slack}, {chord, 0.04}};
    const double travel = -0.7;
    near("chord secant accounts for work across slack with a transverse installation offset",
        crooked.average_transverse_force(0.1, travel) * travel,
        crooked.load(0.1 + travel).stored_energy - crooked.load(0.1).stored_energy, 1e-10);
    std::printf("Supported rail tension engages after %.3f mm transverse travel and peaks at %.3f mm with %.2f N axial load\n",
        engage * 1000, peak_expected * 1000, link.load(peak_expected).tension);
}

void supported_joint_yield() {
    constexpr double mass = 50, speed = 1.5, stiffness = 40000, yield = 1200, tangent = 8000, dt = 0.0001;
    const std::vector<double> joints{stiffness};
    const double energy = mass * speed * speed;
    const double yield_extension = yield / stiffness;
    const double post_yield_travel = (std::sqrt(yield * yield + 2 * tangent * (energy - 0.5 * yield * yield_extension)) - yield) / tangent;
    const double permanent = (1 - tangent / stiffness) * post_yield_travel;
    for (double sign : {-1.0, 1.0}) {
        std::vector<GuardrailDynamicSection> rail{{mass, 0, 0, 0, sign * speed}, {mass, 0, 0, 0, -sign * speed}};
        rail[0].next_joint_plastic = GuardrailDynamicSection::JointPlastic{{yield, tangent}, {}};
        double loss = 0, peak = 0;
        for (int i = 0; i < 1000 && sign * (rail[0].velocity - rail[1].velocity) > 0; ++i) {
            const auto step = advance_guardrail_dynamics(rail, joints, dt);
            loss += step.support_dissipation;
            peak = std::max(peak, sign * (rail[0].displacement - rail[1].displacement));
            near("joint loading conserves transverse momentum", mass * (rail[0].velocity + rail[1].velocity), 0, 1e-9);
            near("joint mechanical energy plus plastic work", mechanical_energy(rail, joints) + loss, energy, 1e-6);
        }
        const auto history = rail[0].next_joint_plastic->state;
        near("bilinear joint peak extension", peak, yield_extension + post_yield_travel, 2e-7);
        near("signed joint permanent offset", history.permanent_offset, sign * permanent, 2e-7);
        near("joint ledger records the plastic work once", history.dissipated_energy, loss, 1e-8);
        for (int i = 0; i < 100; ++i) {
            const auto step = advance_guardrail_dynamics(rail, joints, dt);
            near("joint unloads without additional plastic work", step.plastic_work_j, 0, 1e-12);
        }
        near("offset persists during unloading", rail[0].next_joint_plastic->state.permanent_offset, sign * permanent, 2e-7);
    }
    std::printf("Supported joint yields at %.4f m, retains %.4f m and dissipates %.2f J\n", yield_extension, permanent, yield * permanent);
}

void post_curve_energy(double sign) {
    const junction::GuardrailPostCurve curve{{{0, 0}, {0.02, 1000}, {0.04, 7000}, {0.08, 4000}, {0.16, 0}}};
    if (!curve.valid()) throw std::runtime_error("A hardening then softening post curve is valid");
    near("hardening branch force", curve.force(0.03), 4000, 1e-9);
    near("first post connector crossing", curve.first_displacement_at_force(4000).value(), 0.03, 1e-12);
    near("loading envelope work to full fracture", curve.work(0, 0.16), 470, 1e-9);
    const double stiffness = curve.unloading_stiffness();
    constexpr double mass = 100, speed = 3.2, dt = 0.00025;
    std::vector<GuardrailDynamicSection> rail{{mass, 0, 0, 0, sign * speed, stiffness, std::nullopt,
        GuardrailDynamicSection::PostLoading{&curve, 0}}};
    const double energy = mechanical_energy(rail, {});
    double loss = 0;
    for (unsigned step = 0; step < 1500 && std::abs(rail[0].displacement) < 0.16; ++step) {
        const auto advanced = advance_guardrail_dynamics(rail, {}, dt);
        loss += advanced.support_dissipation;
        near("post dissipation closes the energy ledger", mechanical_energy(rail, {}) + loss, energy, 2e-7);
    }
    near("fracture dissipates the measured loading work", loss, 470, 2e-7);
    near("speed after the force envelope drops to zero", rail[0].velocity, sign * std::sqrt(2 * (energy - loss) / mass), 1e-8);

    constexpr double peak = 0.065;
    rail[0].displacement = sign * peak;
    rail[0].velocity = 0;
    rail[0].post_loading->peak = peak;
    const double force = curve.force(peak);
    const double elastic = force / stiffness;
    const double residual = peak - elastic;
    const double unload = std::acos(0.0) / std::sqrt(stiffness / mass);
    for (int i = 0; i < 128; ++i) {
        const auto advanced = advance_guardrail_dynamics(rail, {}, unload / 128);
        near("unloading does not advance post damage", advanced.support_dissipation, 0, 1e-12);
    }
    near("post unloads toward its permanent zero-force range", rail[0].displacement, sign * residual, 1e-6);
    near("released elastic energy gives the unloading speed", rail[0].velocity, -sign * force / std::sqrt(mass * stiffness), 4e-6);
    near("maximum deflection survives unloading", rail[0].post_loading->peak, peak, 1e-12);
}

void post_curve_continues_past_measurement() {
    constexpr double mass = 40, rail_stiffness = 80000, speed = 5;
    const junction::GuardrailPostCurve curve{{{0, 0}, {0.02, 2000}, {0.04, 800}}};
    for (const auto connector : {std::optional<double>{}, std::optional{1500.0}}) {
        std::array<double, junction::physics_body_stride> row{1, 0, 0, 0, 0, 0, speed, 0, 0,
            4, 0.24, 0.9, 0, 0, 1, -1, 0, 0, 0};
        junction::PhysicsWorld world;
        world.set_ids({u"rotating post"});
        world.sync(row.data());
        world.set_guardrail_material(0, {18000, 30000, rail_stiffness});
        junction::GuardrailPostSpec post{curve.unloading_stiffness(), 2000};
        post.force_displacement_curve = curve;
        post.curve_end_fractures = false;
        post.connector_failure_force = connector;
        world.set_guardrail_post(0, post, {0, 0});
        junction::GuardrailDynamicsSpec dynamics{10, 0, 180000};
        dynamics.event_timed_support_failure = true;
        dynamics.release_isolated_sections = true;
        world.set_guardrail_dynamics({{0, {0, 0}}}, {0, 1}, dynamics);
        const double config[6]{};
        world.begin_step(0, 0, true, nullptr, 0, config);
        world.step_world(0.018, 0.0005, false);
        world.read(row.data());
        const auto& failures = world.guardrail_post_failures();
        const double peak = world.guardrail_post_peak_deflection(0);
        if (connector) {
            if (failures.size() != 1 || !failures.front().connector || world.guardrail_releases().size() != 1) {
                throw std::runtime_error("An intact post can still lose its connector and release a section");
            }
            near("connector force on continued curve", failures.front().force, *connector, 1e-8);
            near("post stops loading after connector failure", peak, 0.015, 1e-10);
        } else {
            if (!failures.empty() || !world.guardrail_releases().empty() || !(peak > 0.04 && row[2] > 0.04 && row[6] > 0)) {
                throw std::runtime_error("The rail must remain guided and carry load outside the measured displacement range");
            }
            near("continued curve preserves the unreleased spring and work", 0.5 * (mass * row[6] * row[6] + rail_stiffness * row[2] * row[2]) +
                curve.work(0, row[2]), 0.5 * mass * speed * speed, 1e-7);
            std::printf("Intact post carries its terminal force through %.4f m of side travel\n", row[2]);
        }
    }
}

void direct_post_contact_survives_branch() {
    using junction::PhysicsWorld;
    constexpr auto stride = junction::physics_body_stride;
    constexpr junction::PlaneVector anchor{0, 4};
    constexpr double mass = 1200, speed = 10, preload_time = 0.266;
    using Row = std::array<double, stride>;
    const Row rail{1, 0, 4, 0.5, 0, 0, 0, 0, 0, 2, 0.24, 0.28, 0, 0, 1, -1, 0, 0, 0};
    const Row car{1, -4, 0, 0, 0, speed, 0, 0, 0, 4, 1.8, 1.5, 1 / mass, 1 / 1600.0, 0, -1, 0, 0, 0};
    junction::GuardrailPostSpec post{50000, 4000, junction::GuardrailPostSpec::Geometry{0.2, 0.2, 0.8, -4.75, -0.5, 0}};
    post.geometry->weak_axis_contact = junction::GuardrailPostSpec::Geometry::WeakAxisContact{
        18, 450000, 250, junction::GuardrailPostCurve{{{0, 0}, {0.04, 3000}, {0.12, 0}}}};
    const auto place = [&](PhysicsWorld& world, const Row& rail_row, const Row& car_row,
        junction::GuardrailPostMotion motion, bool reverse,
        std::optional<junction::GuardrailVehicleGeometry::WheelAssembly> assembly = std::nullopt) {
        world.set_ids(reverse ? std::vector<std::u16string>{u"car", u"post"} : std::vector<std::u16string>{u"post", u"car"});
        const unsigned post_index = reverse ? 1 : 0, vehicle_index = 1 - post_index;
        std::array<double, 2 * stride> states{};
        std::copy(rail_row.begin(), rail_row.end(), states.begin() + post_index * stride);
        std::copy(car_row.begin(), car_row.end(), states.begin() + vehicle_index * stride);
        world.sync(states.data());
        std::array<double, 2 * junction::vehicle_input_stride> vehicles{};
        const std::array<double, 8> spec{1, mass, 1600, 1, 1, 2, 1.5, 0.55};
        std::copy(spec.begin(), spec.end(), vehicles.begin() + vehicle_index * junction::vehicle_input_stride);
        vehicles[vehicle_index * junction::vehicle_input_stride + 21] = 1000;
        vehicles[vehicle_index * junction::vehicle_input_stride + 24] = 1600;
        world.sync_vehicles(vehicles.data());
        world.set_guardrail_post(post_index, post, anchor, 0.5, 0, false, true, false, 0, motion);
        junction::GuardrailVehicleGeometry geometry{0.6, 0.2, 1.1, 0.25};
        geometry.wheel_assembly = assembly;
        world.set_guardrail_vehicle_geometry(vehicle_index, geometry);
    };
    PhysicsWorld original, branch;
    place(original, rail, car, {}, false);
    double config[6]{};
    original.begin_step(0, 0, true, nullptr, 0, config);
    original.step_world(preload_time, 0.0005, false);
    const auto motion = original.guardrail_post_direct_motion(0);
    if (!motion || !(motion->weak.peak > 0 && motion->weak.peak < 0.12) || !original.guardrail_post_failures().empty() ||
        original.active_campbell_bodies().size() != 2) throw std::runtime_error("Expected an in-progress wheel contact with a moving upright");
    std::array<Row, 2> saved{};
    original.read(saved.front().data());
    saved[0][0] = saved[1][0] = 1;
    branch.copy_campbell_contacts(original);
    place(branch, saved[0], saved[1], *motion, true);
    config[3] = preload_time;
    const auto finish = [&](PhysicsWorld& world) {
        world.begin_step(0, 0, true, nullptr, 0, config);
        const auto& rows = world.step_world(0.06, 0.0005, false);
        std::array<double, 5> result{};
        unsigned count = 0;
        for (std::size_t i = 5; i + junction::physics_contact_stride <= rows.size(); i += junction::physics_contact_stride) {
            const auto* row = rows.data() + i;
            if (row[16] != junction::physics_contact_guardrail_post || row[19] <= 0) continue;
            result = {row[3], row[10], row[19], row[20], row[13]};
            ++count;
        }
        if (count != 1 || world.guardrail_post_failures().size() != 1 || !world.active_campbell_bodies().empty()) {
            throw std::runtime_error("Expected one finite-duration post contact and an independent post fracture");
        }
        near("fracture ends the direct pulse", world.guardrail_post_failures().front().time, result[0] + result[2], 1e-12);
        return result;
    };
    const auto pulse = finish(original);
    const auto copied = finish(branch);
    near("wheel first reaches weak-axis post", pulse[0], 0.26, 1e-6);
    near("direct post fracture reaches measured terminal deflection", pulse[3], 0.12, 1e-10);
    if (!(pulse[2] > 0.006 && pulse[1] > 0 && pulse[1] < mass * speed / 2 && pulse[4] > 0)) {
        throw std::runtime_error("The post should fracture after a finite compression without an instantaneous rigid stop");
    }
    for (std::size_t i = 0; i < pulse.size(); ++i) near("reindexed branch retains direct post contact", pulse[i], copied[i], 1e-9);
    std::printf("Direct wheel-to-post pulse %.6f s, %.2f N s at %.3f m fracture deflection\n", pulse[2], pulse[1], pulse[3]);

    // The wheel center is 0.30 m above the foot. A law at 0.60 m makes
    // wheel displacement half the modal displacement and doubles the wheel force.
    const auto rerun = [&] {
        PhysicsWorld world;
        place(world, rail, car, {}, false);
        config[3] = 0;
        world.begin_step(0, 0, true, nullptr, 0, config);
        world.step_world(preload_time, 0.0005, false);
        config[3] = preload_time;
        return finish(world);
    };
    auto& law = *post.geometry->weak_axis_contact;
    law.reference_height = 0.60;
    const auto height_law = law;
    const auto height_scaled = rerun();
    law.reference_height.reset();
    law.mass *= 4;
    law.damping *= 4;
    for (auto& knot : law.curve.points) {
        knot.displacement *= 0.5;
        knot.force *= 2;
    }
    const auto wheel_height = rerun();
    near("fracture displacement at wheel height", height_scaled[3], 0.060, 1e-9);
    for (std::size_t i = 0; i < height_scaled.size(); ++i) {
        near("virtual work at lower strike height matches a transformed contact law", height_scaled[i], wheel_height[i], 1e-7);
    }
    std::printf("Height-scaled wheel-to-post pulse %.6f s, %.2f N s at %.3f m wheel displacement\n",
        height_scaled[2], height_scaled[1], height_scaled[3]);

    law = height_law;
    law.curve.first_fracture_displacement = 0.08;
    const auto with_wheel = [&](double work, double step) {
        constexpr double wheel_mass = 38;
        PhysicsWorld world;
        place(world, rail, car, {}, false, junction::GuardrailVehicleGeometry::WheelAssembly{wheel_mass, work});
        config[3] = 0;
        world.begin_step(0, 0, true, nullptr, 0, config);
        const auto& rows = world.step_world(0.33, step, false);
        double clock = -1, separation = 0, compression = 0, loose_time = -1, momentum = mass * speed;
        int releases = 0, loose_contacts = 0;
        for (std::size_t i = 5; i + junction::physics_contact_stride <= rows.size(); i += junction::physics_contact_stride) {
            const auto* row = rows.data() + i;
            if (row[0] == 3) {
                ++releases;
                clock = row[3];
                near("pulse releases the right front wheel", row[4], 1, 0);
                near("pulse releases the configured assembly mass", row[5], wheel_mass, 0);
            } else if (row[0] == 7) {
                momentum += row[4];
            } else if (row[0] == 0 && row[16] == junction::physics_contact_guardrail_post) {
                momentum += row[7] * row[10];
                if (row[23] > 0) {
                    near("the pulse debits the bearing work once", row[23], work, 0);
                    if (row[13] < work) throw std::runtime_error("Bearing work must be included in dissipation");
                    separation = row[3] + row[19];
                    compression = row[19];
                }
                if (row[17] == 5 && row[19] > 0) {
                    ++loose_contacts;
                    if (loose_time < 0) loose_time = row[3];
                }
            }
        }
        const auto& cracks = world.guardrail_post_cracks();
        if (cracks.size() != 1 || cracks.front().axis != junction::GuardrailPostAxis::weak) {
            throw std::runtime_error("Expected one weak-axis crack transition during the post strike");
        }
        near("weak-axis crack takes place at the measured deflection", cracks.front().deflection, 0.08, 0);
        near("crack force comes from the active curve", cracks.front().force, law.curve.force(0.08), 0);
        if (work == 35) {
            near("one wheel released during compression", releases, 1, 0);
            near("release is timed at the end of the mounted-wheel pulse", clock, separation, 1e-10);
            if (!(compression > 0.0005 && loose_contacts > 0 && loose_time >= separation - 1e-10)) {
                throw std::runtime_error("Expected a finite loose-wheel pulse after the mounted wheel separated");
            }
            if (!(cracks.front().time > separation && cracks.front().time >= loose_time)) {
                throw std::runtime_error("The detached wheel crosses the crack threshold after separation");
            }
            std::array<Row, 3> final{};
            world.read(final.front().data());
            near("mounted and loose pulses conserve longitudinal momentum", final[1][5] / final[1][12] +
                final[2][5] / final[2][12], momentum, 1e-8);
        } else {
            near("the strong wheel bearing remains mounted", releases, 0, 0);
            near("the weak post fractures first", world.guardrail_post_failures().size(), 1, 0);
            if (!(cracks.front().time < world.guardrail_post_failures().front().time)) {
                throw std::runtime_error("The post must crack before losing support");
            }
        }
        return clock;
    };
    const double released = with_wheel(35, 0.0005);
    near("wheel failure converges with the world step", released, with_wheel(35, 0.00025), 2e-5);
    with_wheel(100000, 0.0005);
    std::printf("Finite wheel release at %.6f s debited 35 J once and continued against the post\n", released);

    PhysicsWorld rotated;
    law.soil_pivot_depth = 0.60;
    place(rotated, rail, car, {{0.075, 0, 0.09}, {}}, false);
    junction::GuardrailVehicleGeometry geometry{0.6, 0.2, 1.1, 0.25};
    geometry.chassis_follow_suspension = true;
    geometry.axle_suspension = junction::VehicleAxleSuspension{80000, 80000, 800, 800};
    rotated.set_guardrail_vehicle_geometry(1, geometry);
    config[3] = 0;
    rotated.begin_step(0, 0, true, nullptr, 0, config);
    const auto& impacts = rotated.step_world(0.35, 0.0005, false);
    double vertical_impulse = 0;
    for (std::size_t i = 5; i + junction::physics_contact_stride <= impacts.size(); i += junction::physics_contact_stride) {
        const double* row = impacts.data() + i;
        if (row[16] == junction::physics_contact_guardrail_post && row[19] > 0 && row[27] != 0) {
            vertical_impulse += row[10] * row[26];
        }
    }
    if (!(vertical_impulse > 10)) throw std::runtime_error("The inclined post must impart upward impulse during the wheel strike");
    std::printf("Inclined post and cylindrical tyre produced %.2f N s vertical impulse\n", vertical_impulse);
}

void post_rail_height_scales_connector_load(double soil_depth = 0) {
    constexpr double reference = 0.60, attachment = 0.30, stiffness = 100000, connector = 1600, panel_depth = 0.20;
    constexpr double installed_bottom = attachment - panel_depth / 2;
    constexpr junction::PlaneVector anchor{0, 0};
    std::array<double, junction::physics_body_stride> body{1, 0, 0, installed_bottom, 0, 0, 6, 0, 0,
        4, 0.24, panel_depth, 0, 0, 1, -1, 0, 0, 0};
    junction::GuardrailPostSpec spec{stiffness, 3000,
        junction::GuardrailPostSpec::Geometry{0.2, 0.2, 0.8, 0, -installed_bottom, 0}, connector};
    const junction::GuardrailPostCurve curve{{{0, 0}, {0.03, 3000}, {0.12, 0}}, 0.004};
    spec.force_displacement_curve = curve;
    spec.geometry->weak_axis_contact = junction::GuardrailPostSpec::Geometry::WeakAxisContact{18, 450000, 250, curve, reference,
        soil_depth > 0 ? std::optional{soil_depth} : std::nullopt};
    junction::PhysicsWorld world;
    world.set_ids({u"rail"});
    world.set_guardrail_material(0, {18000, 30000, 80000});
    world.set_guardrail_post(0, spec, anchor, installed_bottom, 0, false, false, false, 0, {}, panel_depth);
    world.sync(body.data());
    junction::GuardrailDynamicsSpec dynamics{10, 0, 180000};
    dynamics.event_timed_support_failure = true;
    world.set_guardrail_dynamics({{0, anchor}}, {0, 1}, dynamics);
    const double config[6]{};
    world.begin_step(0, 0, true, nullptr, 0, config);
    world.step_world(soil_depth > 0 ? 0.003 : 0.001, 0.0005, false);
    const auto& failures = world.guardrail_post_failures();
    if (failures.size() != 1 || !failures.front().connector) throw std::runtime_error("Expected connector release under height-scaled rail load");
    const double ratio = (attachment + soil_depth) / (reference + soil_depth);
    const double expected = connector * ratio * ratio / stiffness;
    near("connector load uses the height of the rail", failures.front().deflection, expected, 1e-11);
    const auto& cracks = world.guardrail_post_cracks();
    if (cracks.size() != 1 || cracks.front().axis != junction::GuardrailPostAxis::strong ||
        !(0 < cracks.front().time && cracks.front().time < failures.front().time)) {
        throw std::runtime_error("Expected a strong-axis crack while the connector is still attached");
    }
    near("crack deflection is scaled to rail height", cracks.front().deflection, 0.004 * ratio, 1e-11);
    near("crack force is scaled to rail height", cracks.front().force, 400 / ratio, 1e-8);
    const auto motion = world.guardrail_post_direct_motion(0);
    if (!motion || motion->strong.peak < expected / ratio - 1e-10) {
        throw std::runtime_error("Connector release must pass the loaded strong-axis state to the post");
    }
}

void tilted_post_velocity_matches_its_rigid_pose() {
    using namespace junction::spatial;
    constexpr Vector ground{1, -2, 0.20}, local{0.06, -0.09, 1.13};
    constexpr double yaw = 0.37, height = 0.635, depth = 0.67;
    const junction::GuardrailPostMotion motion{{0.23, 0.35, 0.23}, {-0.12, 0.27, 0.12}};
    const auto pivot = junction::guardrail_post_pivot(ground, yaw, motion, height, depth);
    const auto position = [&](double time) {
        const auto axes = pivot.axes(yaw, time);
        return add(pivot.position, add(scale(axes[0], local[0]), add(scale(axes[1], local[1]), scale(axes[2], local[2]))));
    };
    constexpr double delta = 1e-5;
    const auto numerical = scale(sub(position(delta), position(-delta)), 0.5 / delta);
    const auto analytic = pivot.velocity_at(position(0));
    for (std::size_t i = 0; i < 3; ++i) near("pivot velocity follows the displaced material point", analytic[i], numerical[i], 1e-9);
    near("the wood retains its rigid length about the buried pivot", norm(sub(position(0), pivot.position)), norm(local), 1e-12);
    const auto up = pivot.axes(yaw)[2];
    const auto datum = add(pivot.position, scale(up, (height + depth) / up[2]));
    near("reference height is a horizontal measurement datum", datum[2], ground[2] + height, 1e-12);
    near("reference point has the specified horizontal deflection", std::hypot(datum[0] - ground[0], datum[1] - ground[1]),
        std::hypot(motion.weak.displacement, motion.strong.displacement), 1e-12);
}

void strong_wood_crack_matches_bogie() {
    // FHWA-CFL/TD-12-010, Figure 9 and section 3.2.3 (GWPB-3).
    // Sample the center of the blue force curve; the report locates crack onset at 4.8 in.
    constexpr double samples[][2]{
        {0, 0}, {0.25, 0.570}, {0.5, 1.810}, {0.75, 3.590}, {1, 5.820},
        {1.25, 8.086}, {1.5, 9.710}, {1.65, 10.177}, {1.85, 9.705}, {2, 9.045},
        {2.25, 7.936}, {2.39, 7.639}, {2.5, 7.805}, {2.75, 8.828}, {3, 10.078},
        {3.25, 10.747}, {3.3, 10.754}, {3.5, 10.471}, {3.75, 9.928}, {4, 9.654},
        {4.25, 9.877}, {4.5, 10.313}, {4.8, 10.691}, {5, 10.586}, {5.25, 10.107},
        {5.5, 9.391}, {5.75, 8.468}, {6, 7.223}, {6.25, 5.603}, {6.5, 3.846},
        {6.75, 2.332}, {7, 1.219}, {7.2, 0.604},
    };
    constexpr double inch = 0.0254, kip = 4448.2216152605;
    constexpr double mass = 781.4, speed = 9.63, onset = 4.8 * inch, end = 7.2 * inch;
    junction::GuardrailPostCurve curve;
    for (const auto& [displacement, force] : samples) curve.points.push_back({displacement * inch, force * kip});
    curve.first_fracture_displacement = onset;
    near("GWPB-3 force curve work through the observed fracture", curve.work(0, end), 53.6 * kip * inch, 25);
    const auto replay = [&](double step) {
        junction::PhysicsWorld world;
        // The impactor and the loaded post point move together along the measured loading line.
        // The sole dynamic node carries the reported bogie mass, with no extra spring or damping.
        constexpr double rail_length = 4;
        constexpr std::array<double, junction::physics_body_stride> body{1, 0, 0, 0, 0, 0, speed, 0, 0,
            rail_length, 0.24, 0.3, 0, 0, 1, -1, 0, 0, 0};
        world.set_ids({u"GWPB-3"});
        world.sync(body.data());
        world.set_guardrail_material(0, {18000, 30000, 80000});
        junction::GuardrailPostSpec post{curve.unloading_stiffness(), 10.8 * kip};
        post.force_displacement_curve = curve;
        world.set_guardrail_post(0, post, {0, 0});
        junction::GuardrailDynamicsSpec dynamics{mass / rail_length, 0, 180000};
        dynamics.event_timed_support_failure = true;
        dynamics.release_isolated_sections = true;
        world.set_guardrail_dynamics({{0, {0, 0}}}, {0, 1}, dynamics);
        const double config[6]{};
        world.begin_step(0, 0, true, nullptr, 0, config);
        world.step_world(0.03, step, false);
        const auto& cracks = world.guardrail_post_cracks();
        const auto& failures = world.guardrail_post_failures();
        if (cracks.size() != 1 || cracks.front().axis != junction::GuardrailPostAxis::strong ||
            failures.size() != 1 || failures.front().connector || !(cracks.front().time < failures.front().time)) {
            throw std::runtime_error("GWPB-3 must crack before the post loses support");
        }
        near("GWPB-3 crack displacement", cracks.front().deflection, onset, 1e-12);
        near("GWPB-3 complete fracture displacement", failures.front().deflection, end, 1e-12);
        return std::array{cracks.front().time, failures.front().time};
    };
    const auto first = replay(0.0005), refined = replay(0.00025);
    near("GWPB-3 measured first crack time", refined[0], 0.013, 0.0001);
    near("GWPB-3 crack time resolves under step refinement", first[0], refined[0], 0.00001);
    near("GWPB-3 terminal time resolves under step refinement", first[1], refined[1], 0.00001);
    std::printf("GWPB-3 strong-axis crack %.6f s at %.2f mm, full fracture %.6f s at %.2f mm, %.1f J work\n",
        refined[0], onset * 1000, refined[1], end * 1000, curve.work(0, end));
}

void post_failure_splits_world_drift() {
    constexpr double mass = 40, rail_stiffness = 80000, post_stiffness = 20000;
    constexpr double speed = 4, limit = 0.03137;
    const double rate = std::sqrt((rail_stiffness + post_stiffness) / mass);
    const auto release = [&](double duration, double step, double start, double velocity, bool timed = true) {
        std::array<double, junction::physics_body_stride> row{1, 0, start, 0, 0, 0, velocity, 0, 0,
            4, 0.24, 0.9, 0, 0, 1, -1, 0, 0, 0};
        junction::PhysicsWorld world;
        world.set_ids({u"post-backed rail"});
        world.sync(row.data());
        world.set_guardrail_material(0, {18000, 30000, rail_stiffness});
        world.set_guardrail_post(0, {post_stiffness, post_stiffness * limit}, {0, 0});
        junction::GuardrailDynamicsSpec spec{10, 0, 180000};
        spec.release_isolated_sections = true;
        spec.event_timed_support_failure = timed;
        world.set_guardrail_dynamics({{0, {0, 0}}}, {0, 1}, spec);
        const double config[6]{};
        world.begin_step(0, 0, true, nullptr, 0, config);
        world.step_world(duration, step, false);
        world.read(row.data());
        if (!timed) {
            if (!world.guardrail_post_failures().empty() || !world.guardrail_releases().empty()) {
                throw std::runtime_error("The brief overload must begin and end inside the original substep");
            }
            return 0.0;
        }
        if (world.guardrail_post_failures().size() != 1 || world.guardrail_releases().size() != 1) {
            throw std::runtime_error("Exactly one post and one unsupported rail must release");
        }
        const auto& post = world.guardrail_post_failures().front();
        const auto& rail = world.guardrail_releases().front();
        near("post failure at configured force", post.force, post_stiffness * limit, 2e-6);
        near("released rail starts at failure displacement", std::abs(rail.position[1]), limit, 1e-9);
        near("post and section release together", rail.time, post.time, 1e-14);
        near("free rail drifts immediately with the release velocity", row[2],
            rail.position[1] + rail.velocity[1] * (duration - rail.time), 1e-12);
        near("released rail velocity obeys stored spring energy", std::abs(rail.velocity[1]),
            std::sqrt(velocity * velocity + rate * rate * (start * start - limit * limit)), 1e-8);
        return rail.time;
    };
    const double expected_time = std::asin(limit * rate / speed) / rate;
    const double coarse = release(0.024, 0.0005, 0, speed);
    const double fine = release(0.024, 0.00025, 0, -speed);
    near("post failure between rigid substeps", coarse, expected_time, 5e-7);
    near("halving the substep converges toward analytical time", fine, expected_time, 1.3e-7);
    std::printf("Analytic post failure %.9f s, 0.5 ms and 0.25 ms substeps %.9f s and %.9f s\n", expected_time, coarse, fine);
    constexpr double initial_deflection = 0.031369, initial_speed = 0.02;
    const double crest_time = std::atan2(initial_speed / rate, initial_deflection) / rate;
    const double crest = std::hypot(initial_deflection, initial_speed / rate);
    const double first_crossing = crest_time - std::acos(limit / crest) / rate;
    release(0.0005, 0.0005, initial_deflection, initial_speed, false);
    const double brief_crossing = release(0.0005, 0.0005, initial_deflection, initial_speed);
    near("brief overload first crosses while loaded", brief_crossing, first_crossing, 1e-9);
    std::printf("Brief in-step overload reached at %.9f s before turning at %.9f s\n", brief_crossing, crest_time);
}

void free_collision(double sign, double dt) {
    constexpr double vehicle_mass = 1250, section_mass = 44, speed = 12, stiffness = 120000;
    std::vector<GuardrailDynamicSection> rail(2, {section_mass, 0, 0});
    const std::vector<double> joints{60000};
    GuardrailDynamicContact contact{{{{0, sign * 0.5}, {1, sign * 0.5}}}, vehicle_mass, stiffness, speed};
    double pulse_time = 0, impulse = 0;
    bool released = false;
    for (double elapsed = 0; elapsed < 0.2; elapsed += dt) {
        const auto step = advance_guardrail_dynamics(rail, joints, dt, &contact);
        impulse += step.impulse;
        if (!step.release_time) continue;
        pulse_time = elapsed + *step.release_time;
        released = true;
        break;
    }
    if (!released) throw std::runtime_error("Unanchored rail contact must unload");
    const double moving_mass = 2 * section_mass;
    const double equivalent_mass = vehicle_mass * moving_mass / (vehicle_mass + moving_mass);
    const double expected_impulse = 2 * equivalent_mass * speed;
    const double expected_duration = std::acos(-1.0) * std::sqrt(equivalent_mass / stiffness);
    near("elastic duration", pulse_time, expected_duration, 1.1 * dt * dt / expected_duration);
    near("elastic contact impulse", impulse, expected_impulse, 1e-6);
    near("equal distribution across loaded joint", rail[0].velocity, rail[1].velocity, 1e-12);
    near("equal and opposite normal momentum", sign * moving_mass * rail[0].velocity, expected_impulse, 1e-6);
    near("elastic vehicle speed", contact.approach_velocity, speed - expected_impulse / vehicle_mass, 1e-9);
    near("open contact cannot pull", contact.compression, 0, 1e-11);
    near("undamped vehicle and rail energy", mechanical_energy(rail, joints) +
        0.5 * vehicle_mass * contact.approach_velocity * contact.approach_velocity, 0.5 * vehicle_mass * speed * speed, 1e-6);
    std::printf("Mirrored elastic contact (%+.0f), %.4f ms, %.2f N s\n", sign, pulse_time * 1000, impulse);
}

void travelling_response(bool disconnected) {
    constexpr double section_mass = 85, support = 80000, damping = 750, joint = 60000;
    constexpr double dt = 0.00025, vehicle_mass = 1275, contact_stiffness = 180000, speed = 15;
    std::vector<GuardrailDynamicSection> rail(5, {section_mass, support, damping});
    const std::vector<double> joints{joint, joint, joint, disconnected ? 0.0 : joint};
    GuardrailDynamicContact contact{{{{2, 1}, {0, 0}}}, vehicle_mass, contact_stiffness, speed};
    double time = 0, removed = 0, release = 0, end_at_release = 0, travel_after_release = 0;
    std::array<double, 5> peaks{}, arrival{};
    for (int i = 0; i < 2400; ++i) {
        const auto step = advance_guardrail_dynamics(rail, joints, dt, release ? nullptr : &contact);
        time += dt;
        removed += step.support_dissipation;
        if (step.release_time) {
            release = time - dt + *step.release_time;
            end_at_release = rail[4].displacement;
        }
        if (release) travel_after_release = std::max(travel_after_release, std::abs(rail[4].displacement - end_at_release));
        for (std::size_t j = 0; j < rail.size(); ++j) {
            if (arrival[j] == 0 && rail[j].displacement >= 0.01) arrival[j] = time;
            peaks[j] = std::max(peaks[j], rail[j].displacement);
        }
        const double remaining = mechanical_energy(rail, joints) +
            0.5 * (vehicle_mass * contact.approach_velocity * contact.approach_velocity +
                contact_stiffness * contact.compression * contact.compression);
        near("damped energy plus integrated support work", remaining + removed, 0.5 * vehicle_mass * speed * speed, 1e-6);
    }
    if (!(release > 0 && release < 0.6 && removed > 100)) throw std::runtime_error("Expected contact release and support damping");
    if (disconnected) {
        near("detached section receives no force", peaks[4], 0, 0);
        return;
    }
    near("mirrored adjacent peak", peaks[1], peaks[3], 1e-12);
    near("mirrored end peak", peaks[0], peaks[4], 1e-12);
    if (!(arrival[2] > 0 && arrival[2] < arrival[3] && arrival[3] < arrival[4])) {
        throw std::runtime_error("Response above 1 cm must arrive later farther from the strike");
    }
    if (!(travel_after_release > 0.001)) {
        throw std::runtime_error("Rail response must continue after the vehicle separates");
    }
    std::printf("Five sections, first 1 cm at %.2f / %.2f / %.2f ms from center to end, release %.2f ms\n",
        arrival[2] * 1000, arrival[3] * 1000, arrival[4] * 1000, release * 1000);
}

void contact_substeps() {
    constexpr double dt = 0.2, mass = 1200, rail_mass = 90, stiffness = 160000, speed = 10;
    std::vector<GuardrailDynamicSection> rail{{rail_mass, 0, 0}};
    GuardrailDynamicContact contact{{{{0, 1}, {0, 0}}}, mass, stiffness, speed};
    const auto step = advance_guardrail_dynamics(rail, {}, dt, &contact);
    if (!step.release_time) throw std::runtime_error("A coarse output interval must still resolve release");
    const double expected_impulse = 2 * speed / (1 / mass + 1 / rail_mass);
    near("coarse output interval resolves full impulse", step.impulse, expected_impulse, 1e-7);
    near("vehicle travel includes coasting after release", step.vehicle_travel,
        speed * *step.release_time - expected_impulse / mass * (*step.release_time / 2) +
        contact.approach_velocity * (dt - *step.release_time), 1e-9);
    near("no work against an unanchored rail", step.support_dissipation, 0, 0);
    near("coarse output interval accounts for rail drift", rail[0].displacement,
        step.vehicle_travel - (contact.approach_velocity - rail[0].velocity) * (dt - *step.release_time), 1e-9);
}

void contact_edge_release() {
    constexpr double mass = 1500, speed = 8, stiffness = 80000, dt = 0.4;
    const std::vector<GuardrailDynamicSection> initial{{1000, 10000, 0}};
    const GuardrailDynamicContact incoming{{{{0, 1}, {0, 0}}}, mass, stiffness, speed};
    std::vector<GuardrailDynamicSection> rail = initial;
    auto contact = incoming;
    constexpr double edge = 0.35;
    const auto result = junction::advance_guardrail_contact_to_edge(rail, {}, dt, contact,
        [](double, double travel, double) { return travel >= edge; });
    if (!result.edge_time || result.release_time || !(*result.edge_time > edge / speed && *result.edge_time < 0.07)) {
        throw std::runtime_error("Expected the moving load to leave the physical edge before unloading");
    }
    auto reference_rail = initial;
    auto reference_contact = incoming;
    const auto loaded = advance_guardrail_dynamics(reference_rail, {}, *result.edge_time, &reference_contact);
    near("rail edge occurs at the impulse-corrected travel", loaded.vehicle_travel, edge, 3e-7);
    near("rail edge stops applying impulse", result.impulse, loaded.impulse, 1e-9);
    const auto free = advance_guardrail_dynamics(reference_rail, {}, dt - *result.edge_time);
    near("rail moves freely after the car leaves the edge", rail[0].displacement, reference_rail[0].displacement, 1e-12);
    near("rail velocity after physical edge exit", rail[0].velocity, reference_rail[0].velocity, 1e-12);
    near("car coasts after the edge", result.vehicle_travel,
        loaded.vehicle_travel + (dt - *result.edge_time) * contact.approach_velocity, 1e-12);
    near("contact spring dissipates at the edge", result.contact_dissipation, 0.5 * stiffness * reference_contact.compression * reference_contact.compression, 1e-8);
    near("edge spring loss is reported separately", result.edge_spring_loss, reference_contact.spring_energy(), 1e-8);
    near("contact spring is open after the physical edge", contact.compression, 0, 0);
    near("late unforced rail work remains separate", result.support_dissipation, loaded.support_dissipation + free.support_dissipation, 1e-12);
    near("kinetic and structural energy plus the edge loss", mechanical_energy(rail, {}) +
        0.5 * mass * contact.approach_velocity * contact.approach_velocity + result.contact_dissipation, 0.5 * mass * speed * speed, 1e-6);

    rail = initial;
    contact = incoming;
    const auto natural = junction::advance_guardrail_contact_to_edge(rail, {}, dt, contact,
        [](double time, double, double) { return time >= 0.35; });
    if (!natural.release_time || natural.edge_time || !(*natural.release_time < 0.35)) {
        throw std::runtime_error("Natural unloading must take precedence over later travel past the edge");
    }
    near("natural unloading has no abrupt spring loss", natural.edge_spring_loss, 0, 0);

    rail = initial;
    contact = incoming;
    contact.compression = 0.08;
    const auto outside = junction::advance_guardrail_contact_to_edge(rail, {}, dt, contact, [](double, double, double) { return true; });
    if (outside.edge_time != 0 || outside.release_time) throw std::runtime_error("An outside contact exits immediately");
    near("no load beyond the physical edge", outside.impulse, 0, 0);
    near("spring energy when already beyond the edge", outside.contact_dissipation, 256, 1e-9);
    near("outside contact reports discarded spring energy", outside.edge_spring_loss, 256, 1e-9);
}

void sliding_contact(double sign) {
    constexpr double mass = 1250, inertia = 2000, normal_arm = 1.1, tangent_arm = 0.4;
    constexpr double normal_projection = 0.8, tangent_projection = -0.6;
    constexpr double coefficient = 0.3, dt = 0.001;
    double normal_speed = 7, tangent_speed = sign * 11, yaw_rate = 0.15;
    std::vector<GuardrailDynamicSection> rail{{95, 0, 0, 0, -1}};
    const double inverse_normal = 1 / mass + normal_arm * normal_arm / inertia;
    GuardrailDynamicContact contact{{{{0, normal_projection}, {0, 0}}}, 1 / inverse_normal, 120000,
        normal_speed + normal_arm * yaw_rate, 0.05};
    contact.friction = GuardrailDynamicContact::Friction{coefficient, tangent_speed + tangent_arm * yaw_rate,
        1 / mass + tangent_arm * tangent_arm / inertia, normal_arm * tangent_arm / inertia,
        tangent_projection / normal_projection};
    const auto energy = [&] {
        return 0.5 * (mass * (normal_speed * normal_speed + tangent_speed * tangent_speed) +
            inertia * yaw_rate * yaw_rate) + mechanical_energy(rail, {}) + contact.spring_energy();
    };
    const double initial_energy = energy();
    const auto step = advance_guardrail_dynamics(rail, {}, dt, &contact);
    if (!(step.impulse > 0 && step.contact_dissipation > 0) || step.release_time) {
        throw std::runtime_error("Expected a loaded sliding contact");
    }
    // One midpoint step with a constant sliding-force direction and the four physical masses.
    near("coupled normal impulse", step.impulse, sign > 0 ? 6.476599748 : 6.476036527, 1e-9);
    near("Coulomb force under sliding", step.tangent_impulse, sign * coefficient * step.impulse, 1e-12);
    near("rail receives the normal and friction reactions", 95 * (rail.front().velocity + 1),
        normal_projection * step.impulse + tangent_projection * step.tangent_impulse, 1e-11);
    const double initial_tangent = tangent_speed + tangent_arm * yaw_rate;
    normal_speed -= step.impulse / mass;
    tangent_speed -= step.tangent_impulse / mass;
    yaw_rate -= (normal_arm * step.impulse + tangent_arm * step.tangent_impulse) / inertia;
    near("normal velocity includes tangential impulse coupling", contact.approach_velocity,
        normal_speed + normal_arm * yaw_rate, 1e-12);
    near("tangent velocity includes normal impulse coupling", contact.friction->velocity,
        tangent_speed + tangent_arm * yaw_rate, 1e-12);
    near("tangent travel agrees with the physical point motion", step.tangent_travel,
        dt * (initial_tangent + tangent_speed + tangent_arm * yaw_rate) / 2, 1e-12);
    near("friction dissipates the mechanical energy removed from both bodies", energy() + step.contact_dissipation,
        initial_energy, 1e-8);
}

void slow_slip_and_edge() {
    constexpr double mass = 1000, dt = 0.001;
    const std::vector<GuardrailDynamicSection> initial{{1000, 0, 0}};
    const auto incoming = [](double speed) {
        GuardrailDynamicContact contact{{{{0, 1}, {0, 0}}}, mass, 200000, 3, 0.08};
        contact.friction = GuardrailDynamicContact::Friction{0.3, speed, 1 / mass, 0, 0};
        return contact;
    };
    auto rail = initial;
    auto contact = incoming(0.002);
    const auto slow = advance_guardrail_dynamics(rail, {}, dt, &contact);
    near("slow slip stops without reversal", contact.friction->velocity, 0, 1e-15);
    near("slow slip impulse is capped by momentum", slow.tangent_impulse, 2, 1e-12);
    near("slow slip loses exactly its initial tangent energy", slow.contact_dissipation, 0.002, 1e-12);

    rail = initial;
    contact = incoming(10);
    constexpr double edge = 0.19, total = 0.15;
    const auto step = junction::advance_guardrail_contact_to_edge(rail, {}, total, contact,
        [](double, double, double travel) { return travel >= edge; });
    if (!step.edge_time || step.release_time) throw std::runtime_error("Tangential travel must locate the rail edge");
    auto reference_rail = initial;
    auto reference = incoming(10);
    const auto loaded = advance_guardrail_dynamics(reference_rail, {}, *step.edge_time, &reference);
    near("rail edge occurs at friction-corrected tangent travel", loaded.tangent_travel, edge, 1e-6);
    near("tangent impulse stops at the edge", step.tangent_impulse, loaded.tangent_impulse, 1e-12);
    near("vehicle coasts tangentially after it leaves the edge", step.tangent_travel,
        loaded.tangent_travel + (total - *step.edge_time) * reference.friction->velocity, 1e-12);
    near("friction and lost spring energy are counted once", step.contact_dissipation,
        loaded.contact_dissipation + reference.spring_energy(), 1e-9);
    near("edge energy closes the total balance", mechanical_energy(rail, {}) + step.contact_dissipation +
        0.5 * mass * (contact.approach_velocity * contact.approach_velocity + contact.friction->velocity * contact.friction->velocity),
        0.5 * mass * (3 * 3 + 10 * 10) + incoming(10).spring_energy(), 1e-7);
}

void analytic_yield(double sign, double speed) {
    constexpr double mass = 80, elastic = 80000, tangent = 20000, yield = 8000;
    const junction::CampbellContact expected(mass, speed, yield, tangent, elastic);
    const GuardrailDynamicSection::PlasticSupport law{yield, tangent, 0};
    std::vector<GuardrailDynamicSection> rail{{mass, elastic, 0, 0, sign * speed, 0, law}};
    constexpr double dt = 0.000025;
    double time = 0, absorbed = 0;
    while (time < expected.duration()) {
        const double span = std::min(dt, expected.duration() - time);
        const auto result = advance_guardrail_dynamics(rail, {}, span);
        time += span;
        absorbed += result.plastic_work_j;
        const auto sample = expected.at(time);
        near("bilinear motion follows analytic loading and unload", sign * rail[0].displacement, sample.compression, 2e-7);
        near("free yielding rail energy", mechanical_energy(rail, {}) + absorbed, 0.5 * mass * speed * speed, 1e-7);
    }
    near("yielding leaves a signed plastic offset", sign * rail[0].plastic->offset, expected.residual_compression(), 2e-7);
    near("plastic work is yield force times total plastic travel", absorbed, yield * expected.residual_compression(), 0.002);
}

void plastic_run() {
    constexpr double vehicle_mass = 1275, contact_stiffness = 180000, speed = 15, dt = 0.0005;
    const GuardrailDynamicSection::PlasticSupport law{18000, 30000, 0};
    std::vector<GuardrailDynamicSection> rail(3, {85, 80000, 1000, 0, 0, 0, law});
    rail[1].post_stiffness = 30000;
    const std::vector<double> joints{60000, 60000};
    const auto strike = [&](double sign) {
        GuardrailDynamicContact contact{{{{1, sign}, {0, 0}}}, vehicle_mass, contact_stiffness, speed};
        const double energy = mechanical_energy(rail, joints) + 0.5 * vehicle_mass * speed * speed;
        double removed = 0, plastic_work = 0;
        bool released = false;
        for (int i = 0; i < 8500; ++i) {
            const auto step = advance_guardrail_dynamics(rail, joints, dt, released ? nullptr : &contact);
            released |= step.release_time.has_value();
            removed += step.support_dissipation;
            plastic_work += step.plastic_work_j;
            const double remaining = mechanical_energy(rail, joints) + 0.5 * (vehicle_mass * contact.approach_velocity *
                contact.approach_velocity + contact_stiffness * contact.compression * contact.compression);
            near("plastic run accounts for work during motion, unloading and reverse yielding", remaining + removed, energy, 1e-6);
        }
        if (!released || !(plastic_work > 100)) throw std::runtime_error("Expected unloading and plastic work");
        if (!(std::abs(rail[1].displacement) > 0.02 && std::abs(rail[1].velocity) < 1e-5)) {
            throw std::runtime_error("The supported sections must come to rest away from their installation positions");
        }
        near("load sharing across the yielded run", rail[0].displacement, rail[2].displacement, 1e-12);
        return plastic_work;
    };
    const double first_work = strike(1);
    const double first_offset = rail[1].displacement;
    const double reverse_work = strike(-1);
    if (!(first_offset > 0 && rail[1].displacement < 0)) throw std::runtime_error("Reverse impact must change the permanent set");
    std::printf("Yielded supported rail rests at %.4f m then %.4f m after the reverse hit, with %.1f / %.1f J of plastic work\n",
        first_offset, rail[1].displacement, first_work, reverse_work);
}

void isolated_release_keeps_profile() {
    using World = junction::PhysicsWorld;
    using Row = std::array<double, junction::physics_body_stride>;
    constexpr double section_length = 4, width = 0.24;
    constexpr Row displaced{1, 0, 0.8, 0, 0, 0, 0, 0, 0, section_length, width, 0.9, 0, 0, 1, -1, 0, 0, 0};
    constexpr Row attached{1, section_length, 0, 0, 0, 0, 0, 0, 0, section_length, width, 0.9, 0, 0, 1, -1, 0, 0, 0};
    constexpr Row striker{1, 1.8, 0, 0, 1.5707963267948966, 0, 20, 0, 0, 0.1, 0.1, 1,
        1 / 100.0, 1.0, 0, -1, 0, 0, 0};
    constexpr junction::CampbellMaterial material{12000, 25000, 80000};
    constexpr junction::GuardrailDynamicsSpec dynamics{10, 0, 180000, false, true};
    std::array<double, 6> config{};
    std::array<double, 2 * junction::physics_body_stride> rows{};
    std::copy(displaced.begin(), displaced.end(), rows.begin());
    std::copy(attached.begin(), attached.end(), rows.begin() + displaced.size());

    World world;
    world.set_ids({u"displaced", u"attached"});
    world.sync(rows.data());
    world.set_guardrail_material(0, material);
    world.set_guardrail_material(1, material);
    world.link_guardrail_sections(0, 1, 60000, 1000, junction::PlaneVector{1, 0});
    world.set_guardrail_dynamics({{0, {0, 0}, 0, false, true}, {1, {section_length, 0}, 0, false, false}}, {0, 1}, dynamics);
    world.begin_step(0, 0, true, nullptr, 0, config.data());
    world.step_world(0.0005, 0.0005, false);
    world.read(rows.data());

    if (world.guardrail_joint_failures().size() != 1 || world.guardrail_releases().size() != 1 ||
        world.guardrail_releases().front().section != 0 || !world.guardrail_span_releases().empty() ||
        world.released_guardrail_span_root(0)) {
        throw std::runtime_error("A joint break must free just the unsupported section");
    }
    const auto* profile = world.guardrail_profile(0);
    if (!profile || profile->joined[0] || profile->joined[1]) throw std::runtime_error("Released profile must have closed ends");
    const auto midpoint_y = [](const auto& station) { return (station[0][1] + station[1][1]) / 2; };
    near("free end retains the centerline", midpoint_y(profile->stations.front()), rows[2], 1e-12);
    near("broken seam retains the bent centerline", midpoint_y(profile->stations.back()),
        (rows[2] + rows[displaced.size() + 2]) / 2, 1e-12);

    const auto saved_profile = *profile;
    std::copy(striker.begin(), striker.end(), rows.begin() + displaced.size());
    for (const bool restore_profile : {false, true}) {
        World restored;
        restored.set_ids({u"displaced", u"striker"});
        restored.sync(rows.data());
        restored.restore_released_guardrail(0);
        if (restore_profile) restored.restore_released_guardrail_profile(0, saved_profile);
        restored.begin_step(0, 0, true, nullptr, 0, config.data());
        const auto& contacts = restored.step_world(0.024, 0.002, false);
        bool struck = false;
        for (std::size_t i = 5; i + junction::physics_contact_stride <= contacts.size(); i += junction::physics_contact_stride) {
            struck |= contacts[i] == 0 && contacts[i + 1] == 0 && contacts[i + 2] == 1 && contacts[i + 10] > 0;
        }
        if (struck != restore_profile) throw std::runtime_error("Only the restored curved tip can be struck by the probe");
    }
}

void connected_release() {
    using World = junction::PhysicsWorld;
    using Row = std::array<double, junction::physics_body_stride>;
    constexpr double width = 0.24, length_a = 4, length_b = 8, density = 10, car_mass = 1100;
    constexpr double a_mass = density * length_a, b_mass = density * length_b, mass = a_mass + b_mass;
    constexpr junction::GuardrailDynamicsSpec dynamics{density, 0, 180000, false, false, true};
    constexpr junction::CampbellMaterial material{12000, 25000, 80000};
    constexpr Row a{1, 0, 0, 0, 0, 0, 2, 0, 0, length_a, width, 0.9, 0, 0, 1, -1, 0, 0, 0};
    constexpr Row b{1, 6, 0.6, 0, 0, 0, 6, 0, 0, length_b, width, 0.9, 0, 0, 1, -1, 0, 0, 0};
    constexpr Row car{1, 8, -5.5, 0, 1.5707963267948966, 0, 35, 0, 0, 4.2, 1.8, 1.5,
        1 / car_mass, 1 / 1600.0, 0, -1, 0, 0, 0};
    constexpr junction::PlaneVector along{1, 0};
    for (const auto [last_post_failed, flexible] : {std::pair{false, false}, std::pair{true, false}, std::pair{true, true}}) {
        World world;
        world.set_ids({u"section-a", u"section-b", u"vehicle"});
        std::array<double, 3 * junction::physics_body_stride> rows{};
        std::copy(a.begin(), a.end(), rows.begin());
        std::copy(b.begin(), b.end(), rows.begin() + a.size());
        std::copy(car.begin(), car.end(), rows.begin() + 2 * a.size());
        world.sync(rows.data());
        world.set_guardrail_material(0, material);
        world.set_guardrail_material(1, material);
        world.link_guardrail_sections(0, 1, 60000, 0, along);
        auto spec = dynamics;
        if (flexible) spec.released_bending = junction::ReleasedGuardrailBending{18000, 1200};
        world.set_guardrail_dynamics({{0, {0, 0}, 0, true, true}, {1, {6, 0}, 0, true, last_post_failed}}, {0, 1}, spec);
        std::array<double, 6> config{};
        world.begin_step(0, 0, true, nullptr, 0, config.data());
        world.step_world(0.002, 0.002, false);
        if (!last_post_failed) {
            if (!world.guardrail_span_releases().empty()) throw std::runtime_error("An intact post retains the whole connected span");
            continue;
        }
        const auto release = world.guardrail_span_releases().at(0);
        if (release.sections != std::vector<std::size_t>{0, 1}) throw std::runtime_error("Both connected sections must detach together");
        near("span center x", release.position[0], 4, 1e-12);
        near("span center y", release.position[1], 0.4, 1e-12);
        const double momentum = a_mass * 2 + b_mass * 6;
        near("captured transverse momentum", release.velocity[1] * mass, momentum, 1e-10);
        const double angular = -4 * a_mass * 2 + 2 * b_mass * 6;
        const double inertia = a_mass * ((length_a * length_a + width * width) / 12 + 16.16) +
            b_mass * ((length_b * length_b + width * width) / 12 + 4.04);
        const double expected_rate = angular / inertia;
        const double rigid_loss = (a_mass * 4 + b_mass * 36 - momentum * momentum / mass - angular * expected_rate) / 2;
        if (flexible) {
            near("flexible span has no rigid capture", release.capture_loss, 0, 0);
            if (!release.joint_capture_loss || *release.joint_capture_loss <= 0 || *release.joint_capture_loss >= rigid_loss) {
                throw std::runtime_error("Pin capture must leave relative bending energy in the released span");
            }
        } else near("kinetic energy removed by rigid capture", release.capture_loss, rigid_loss, 1e-9);
        world.read(rows.data());
        if (!flexible) near("captured angular momentum", rows[8] * inertia, angular, 1e-9);
        near("section mass stays visible in output", 1 / rows[12], a_mass, 1e-12);
        const auto station = [&](std::size_t index, bool end) {
            const auto& profile = *world.guardrail_profile(index);
            return end ? profile.stations.back() : profile.stations.front();
        };
        if (station(0, true) != station(1, false)) throw std::runtime_error("The original deflected seam must stay closed");
        world.begin_step(0, 0, true, nullptr, 0, config.data());
        const auto& contacts = world.step_world(0.16, 0.002, false);
        bool hit_second = false;
        for (std::size_t i = 5; i + junction::physics_contact_stride <= contacts.size(); i += junction::physics_contact_stride) {
            if (contacts[i] == 0 && contacts[i + 10] > 0 &&
                ((contacts[i + 1] == 1 && contacts[i + 2] == 2) || (contacts[i + 1] == 2 && contacts[i + 2] == 1))) hit_second = true;
        }
        if (!hit_second) throw std::runtime_error("A later impact must contact the actual outer section of the detached span");
        world.read(rows.data());
        const double* first = rows.data();
        const double* second = first + a.size();
        const double* vehicle = second + b.size();
        const double bend = second[4] - first[4];
        if (flexible) {
            if (std::abs(bend) < 0.03 || std::abs(first[8] - second[8]) < 0.1) {
                throw std::runtime_error("Secondary impact must bend the free span and load its joint");
            }
            if (!world.guardrail_profile(0)->flexible_span || !world.guardrail_profile(1)->flexible_span) {
                throw std::runtime_error("Flexible profiles must be identifiable downstream");
            }
        } else {
            near("span center spacing after impact", std::hypot(second[1] - first[1], second[2] - first[2]), std::hypot(6, 0.6), 1e-9);
            near("span feeds impulse into both sections", first[8], second[8], 1e-12);
        }
        near("contact conserves transverse momentum", a_mass * first[6] + b_mass * second[6] + car_mass * vehicle[6],
            momentum + car_mass * 35, 1e-7);
        if (station(0, true) != station(1, false)) throw std::runtime_error("A secondary impact must preserve the shared seam");
        if (flexible) {
            std::printf("Flexible release: %.2f J pin capture loss, %.4f rad of bend after secondary impact\n", *release.joint_capture_loss, bend);
        } else {
            std::printf("Connected span released with %.2f m/s, %.3f rad/s and %.2f J capture loss\n", momentum / mass, expected_rate, rigid_loss);
        }
    }
}

void released_guardrail_plasticity() {
    using junction::ReleasedGuardrailBending;
    constexpr ReleasedGuardrailBending bending{1000, 0, ReleasedGuardrailBending::Plasticity{100, 200}};
    junction::ReleasedGuardrailPlasticState state;
    bending.update_plasticity(0.08, state);
    near("small bend has elastic moment", state.moment, 80, 1e-12);
    near("small bend creates no permanent angle", state.permanent_angle, 0, 0);
    bending.update_plasticity(0.3, state);
    near("post-yield bending moment", state.moment, 140, 1e-12);
    near("permanent angle after loading", state.permanent_angle, 0.16, 1e-12);
    near("plastic work on forward loading", state.dissipated_energy, 16, 1e-12);
    const double hardening = 200.0 / (1 - 200.0 / 1000);
    const double stored = state.moment * state.moment / 2000 + 0.5 * hardening * state.permanent_angle * state.permanent_angle;
    near("loading work equals elastic energy, hardening and plastic dissipation", stored + state.dissipated_energy, 29, 1e-12);
    bending.update_plasticity(0.16, state);
    near("unloading to zero torque retains the permanent bend", state.moment, 0, 1e-12);
    near("elastic unloading creates no plastic work", state.dissipated_energy, 16, 1e-12);
    bending.update_plasticity(-0.2, state);
    near("reverse bending yields with kinematic hardening", state.moment, -120, 1e-12);
    near("reverse loading changes permanent bend sign", state.permanent_angle, -0.08, 1e-12);
    near("reversed plastic work adds to forward plastic work", state.dissipated_energy, 40, 1e-12);
    const auto mirror = [&] {
        junction::ReleasedGuardrailPlasticState reversed;
        for (const double rotation : {-0.08, -0.3, -0.16, 0.2}) bending.update_plasticity(rotation, reversed);
        return reversed;
    }();
    near("opposite bend mirrors torque", mirror.moment, -state.moment, 1e-12);
    near("opposite bend retains the same plastic loss", mirror.dissipated_energy, state.dissipated_energy, 1e-12);
}

void free_guardrail_bending(bool plastic = false) {
    using junction::GuardrailProfile;
    constexpr double length = 4, width = 0.24, mass = 40, stiffness = 1000;
    constexpr double inertia = mass * (length * length + width * width) / 12;
    constexpr double speed = 0, dt = 0.001;
    const double angle = plastic ? 0.3 : 0.02, half = angle / 2;
    const double offset = length / 2 * std::cos(half), y = length / 2 * std::sin(half);
    using Row = std::array<double, junction::physics_body_stride>;
    const Row first{1, -offset, y, 0, -half, speed, 0, 0, 0, length, width, 0.9, 1 / mass, 1 / inertia, 0, -1, 0, 0, 0};
    const Row second{1, offset, y, 0, half, speed, 0, 0, 0, length, width, 0.9, 1 / mass, 1 / inertia, 0, -1, 0, 0, 0};
    std::array<double, 2 * junction::physics_body_stride> rows{};
    std::copy(first.begin(), first.end(), rows.begin());
    std::copy(second.begin(), second.end(), rows.begin() + first.size());
    const auto station = [&](double x, double elevation) -> GuardrailProfile::Station {
        return {{{x, elevation + width / 2, 0}, {x, elevation - width / 2, 0}}};
    };
    GuardrailProfile a{{station(-2 * offset, 2 * y), station(0, 0)}, {false, true}};
    GuardrailProfile b{{station(0, 0), station(2 * offset, 2 * y)}, {true, false}};
    a.next_joint_rest_angle = 0;
    junction::PhysicsWorld world;
    world.set_ids({u"first", u"second"});
    world.sync(rows.data());
    world.restore_released_guardrail(0);
    world.restore_released_guardrail(1);
    junction::ReleasedGuardrailBending bending{stiffness, plastic ? 400.0 : 0.0};
    if (plastic) bending.plasticity = junction::ReleasedGuardrailBending::Plasticity{100, 200};
    world.restore_released_guardrail_span({0, 1}, {a, b}, bending);
    const double settings[6]{};
    const double frequency = std::sqrt(2 * stiffness / inertia);
    const double initial = 0.5 * stiffness * angle * angle;
    double worst_energy = 0;
    for (int i = 1; i <= (plastic ? 4000 : 800); ++i) {
        world.begin_step(0, 0, false, nullptr, 0, settings);
        world.step_world(dt, dt, false);
        world.read(rows.data());
        const auto* right = rows.data() + first.size();
        const double twist = right[4] - rows[4];
        const double kinetic = 0.5 * (mass * (rows[5] * rows[5] + rows[6] * rows[6] + right[5] * right[5] + right[6] * right[6]) +
            inertia * (rows[8] * rows[8] + right[8] * right[8]));
        if (!plastic) {
            worst_energy = std::max(worst_energy, std::abs(kinetic + 0.5 * stiffness * twist * twist - initial) / initial);
            near("free bend agrees with the small-angle two-link oscillator", twist, angle * std::cos(frequency * dt * i), 1e-4);
        } else {
            const auto& state = world.guardrail_profile(0)->next_joint_plastic.value();
            near("reported rotation follows the constrained seam", state.angle, twist, 1e-10);
            near("passive unloading leaves the permanent rotation fixed", state.permanent_angle, 0.16, 1e-9);
            near("passive unloading creates no new plastic work", state.dissipated_energy, 16, 1e-7);
        }
        near("end constraint preserves transverse center of mass", (rows[2] + right[2]) / 2, y, 1e-9);
        if (world.guardrail_profile(0)->stations.back() != world.guardrail_profile(1)->stations.front()) {
            throw std::runtime_error("Both free sections must publish a common end profile");
        }
    }
    if (plastic) {
        const auto& state = world.guardrail_profile(0)->next_joint_plastic.value();
        near("the unloaded free rail keeps its permanent rotation", state.angle, 0.16, 1e-6);
        near("no residual spring torque after damped unloading", state.moment, 0, 1e-3);
        std::printf("Free joint unloaded to %.6f rad with %.2f J plastic work\n", state.angle, state.dissipated_energy);
        return;
    }
    if (worst_energy > 0.003) throw std::runtime_error("An undamped free span must retain its bending energy");
    std::printf("Free bending oscillator %.4f rad/s with relative energy deviation %.3g\n", frequency, worst_energy);
}

void released_guardrail_fracture() {
    using junction::GuardrailProfile;
    using Row = std::array<double, junction::physics_body_stride>;
    constexpr double length = 4, width = 0.24, mass = 40, inertia = mass * (length * length + width * width) / 12;
    constexpr double bend_rate = 1.8, spin = 0.25, dt = 0.0001;
    constexpr double stiffness = 1000, yield = 100, hardened = 200, budget = 8;
    constexpr double plastic_angle = budget / yield, yield_angle = yield / stiffness;
    constexpr double expected_angle = yield_angle + plastic_angle / (1 - hardened / stiffness);
    constexpr double expected_moment = stiffness * (expected_angle - plastic_angle);
    const Row first{1, -length / 2, 0, 0, 0, 0, -spin * length / 2, 0, spin - bend_rate, length, width, 0.9, 1 / mass, 1 / inertia, 0, -1};
    const Row second{1, length / 2, 0, 0, 0, 0, spin * length / 2, 0, spin + bend_rate, length, width, 0.9, 1 / mass, 1 / inertia, 0, -1};
    std::array<double, 2 * junction::physics_body_stride> rows{};
    std::copy(first.begin(), first.end(), rows.begin());
    std::copy(second.begin(), second.end(), rows.begin() + first.size());
    auto station = [](double x) -> GuardrailProfile::Station {
        return {{{x, width / 2, 0}, {x, -width / 2, 0}}};
    };
    junction::PhysicsWorld world;
    world.set_ids({u"first", u"second"});
    world.sync(rows.data());
    world.restore_released_guardrail_span({0, 1},
        {GuardrailProfile{{station(-length), station(0)}, {false, true}},
            GuardrailProfile{{station(0), station(length)}, {true, false}}},
        junction::ReleasedGuardrailBending{stiffness, 0, junction::ReleasedGuardrailBending::Plasticity{yield, hardened, budget}});
    const double settings[6]{};
    int events = 0;
    double time = 0;
    for (int i = 0; i < 1000; ++i) {
        world.begin_step(0, 0, false, nullptr, 0, settings);
        world.step_world(dt, dt, false);
        for (const auto& failure : world.guardrail_joint_failures()) {
            if (!failure.released_bend || failure.sections != std::array<std::size_t, 2>{0, 1}) {
                throw std::runtime_error("Unexpected free seam fracture");
            }
            events++;
            const auto& bend = *failure.released_bend;
            near("fracture records the specified plastic-work threshold", failure.fracture_work, budget, 0);
            if (bend.dissipated_energy < budget || bend.dissipated_energy > budget + 0.04) {
                throw std::runtime_error("Fracture should be localized to the first step crossing the plastic-work threshold");
            }
            near("fracture occurs at the closed-form rotation", bend.angle, expected_angle, 0.0004);
            near("fracture carries the closed-form moment", bend.moment, expected_moment, 0.1);
            near("remaining spring and hardening energy", failure.stored_energy, 8, 0.05);
            time = i * dt + failure.time;
        }
    }
    if (events != 1 || world.released_guardrail_span_root(0) != 0 || world.released_guardrail_span_root(1) != 1) {
        throw std::runtime_error("A seam fracture must permanently split the assemblies");
    }
    const auto& a = *world.guardrail_profile(0);
    const auto& b = *world.guardrail_profile(1);
    if (a.joined[1] || b.joined[0] || a.next_joint_plastic || a.stations.back() == b.stations.front()) {
        throw std::runtime_error("The former seam must become two separately moving caps");
    }
    world.read(rows.data());
    const auto* right = rows.data() + first.size();
    near("fracture conserves transverse momentum", mass * (rows[6] + right[6]), 0, 1e-9);
    near("fracture conserves longitudinal momentum", mass * (rows[5] + right[5]), 0, 1e-9);
    std::printf("Released seam fractured once at %.3f ms and %.3f rad, plastic threshold %.1f J\n",
        time * 1000, expected_angle, budget);
}

void spatial_released_guardrail() {
    using junction::GuardrailProfile;
    using Row = std::array<double, junction::physics_body_stride>;
    constexpr double length = 4, width = 0.24, height = 0.78, mass = 40, car_mass = 900;
    constexpr double panel = height * (1 - junction::guardrail_panel_base_fraction);
    constexpr double inertia = mass * (width * width + panel * panel) / 12;
    const auto end = [](double x) -> GuardrailProfile::Station {
        return {{{x, width / 2, 0}, {x, -width / 2, 0}}};
    };
    const GuardrailProfile profile{{end(-length / 2), end(length / 2)}, {false, false}};
    junction::ReleasedGuardrailRoll rail({0, 0, 0}, 0, {length, width, height}, mass, 0.4, profile);
    const double center = rail.motion.center()[2];
    near("released steel panel starts above the original ground", rail.envelope().z, height - panel, 1e-12);
    near("released steel panel preserves its W-beam height", rail.envelope().height, panel, 1e-12);
    junction::ContactBody bodies[]{{{0,-2}, {0,3}, 0, 1 / car_mass, 0}, {{0,0}, {}, 0, 1 / mass, 0}};
    constexpr double arm = 0.1;
    junction::GroupContact hit{0, 1, {0, -width / 2}, {0, 1}, 0.2, 0};
    hit.height = center + arm;
    hit.normal_z = 0;
    hit.second_pole = &rail.motion;
    junction::solve_contact_group(bodies, &hit, 1, 200);
    const double impulse = 3 * 1.2 / (1 / car_mass + 1 / mass + arm * arm / inertia);
    near("spatial guardrail impulse accounts for its roll mobility", hit.normal_impulse, impulse, 1e-10);
    near("above-center impact delivers a true roll moment", rail.motion.angular_velocity()[0], -arm * impulse / inertia, 1e-10);
    near("coupled impact conserves lateral momentum", car_mass * bodies[0].velocity.y + mass * rail.motion.velocity()[1], 3 * car_mass, 1e-8);

    junction::PhysicsWorld world;
    const Row steel{1, 0, 0, 0, 0, 0, 0, 0, 0, length, width, height, 1 / mass, 1 / 60.0, 0, -1};
    const Row striker{1, 0, -5, 0.22, 1.5707963267948966, 0, 6, 0, 0, 4.2, 1.8, 0.4, 1 / car_mass, 1 / 1600.0, 0, -1};
    std::array<double, 2 * junction::physics_body_stride> rows{};
    std::copy(steel.begin(), steel.end(), rows.begin());
    std::copy(striker.begin(), striker.end(), rows.begin() + steel.size());
    world.set_ids({u"rail", u"probe"});
    world.sync(rows.data());
    world.restore_released_guardrail_roll(0, junction::ReleasedGuardrailRoll({0, 0, 0}, 0, {length, width, height}, mass, 0.4, profile));
    const double settings[6]{};
    bool contacted = false, grounded_before_impact = false;
    double largest_roll = 0;
    for (int step = 0; step < 320; ++step) {
        world.begin_step(0.12, 0, false, nullptr, 0, settings);
        const auto& events = world.step_world(0.004, 0.002, false);
        const auto& rigid = *world.released_guardrail_roll(0);
        if (!contacted && rigid.motion.ground_impulse() > 0) grounded_before_impact = true;
        for (std::size_t at = 5; at + junction::physics_contact_stride <= events.size(); at += junction::physics_contact_stride) {
            contacted |= events[at] == 0 && events[at + 10] > 0 && events[at + 27] == 1;
        }
        const auto up = *rigid.profile().panel_up;
        if (contacted) largest_roll = std::max(largest_roll, std::abs(std::atan2(up[1], up[2])));
        if (rigid.envelope().z < -0.0025) throw std::runtime_error("Rolled steel must remain above its ground plane");
    }
    if (!grounded_before_impact || !contacted || largest_roll < 0.18) {
        throw std::runtime_error("The released panel should fall, then roll under a later spatial impact");
    }
    std::printf("Free steel panel: %.2f N s off-axis impulse; later impact rolled the landed beam %.2f rad\n", impulse, largest_roll);
}

void released_guardrail_on_mapped_road() {
    using namespace junction;
    using namespace junction::spatial;
    constexpr double length = 4, width = 0.24, height = 0.8, mass = 56, base = 0.4;
    constexpr double bank = 0.12, slope_level = 0.30, crest = 0.66;
    const auto end = [](double x) -> GuardrailProfile::Station {
        return {{{x, width / 2, base}, {x, -width / 2, base}}};
    };
    const GuardrailProfile profile{{end(-length / 2), end(length / 2)}, {false, false}};
    const auto cut = [](double x, double z, double crossfall = 0) -> WheelRoadSurface::Cut {
        return {{x, 2, z + 2 * crossfall}, {x, -2, z - 2 * crossfall}};
    };
    for (const auto sign : {-1.0, 1.0}) {
        const auto road = std::make_shared<WheelRoadSurface>(std::vector<WheelRoadSurface::Lane>{
            {0, {cut(-5, slope_level, sign * bank), cut(5, slope_level, sign * bank)}},
        }, -0.02);
        ReleasedGuardrailRoll rail({0, 0, base}, 0, {length, width, height}, mass, 0, profile, road);
        double gap = INFINITY;
        for (const auto& piece : *rail.hulls) for (const auto& local : piece.hull.points) {
            const auto point = rail.world_point(local);
            gap = std::min(gap, point[2] - slope_level - sign * bank * point[1]);
        }
        const double expected = std::sqrt(2 * gap / 9.81);
        for (int i = 0; i < 600 && !rail.motion.ground_impulse(); ++i) rail.motion.advance(0.001);
        if (!rail.motion.base_ground_contact_s() || rail.motion.shaft_ground_contact_s()) {
            throw std::runtime_error("The unbroken crossfall first meets the lower edge of the W cross section");
        }
        near("crossfall strike at analytic contact time", *rail.motion.base_ground_contact_s(), expected, 2e-8);
        near("crossfall plane sends the rail downhill", rail.motion.velocity()[1],
            -sign * bank * rail.motion.ground_impulse() / (mass * std::hypot(1.0, bank)), 1e-9);
    }

    const auto road = std::make_shared<WheelRoadSurface>(std::vector<WheelRoadSurface::Lane>{
        {0, {cut(-1, 0.5), cut(0, crest), cut(1, 0.5)}},
        {1, {cut(-4, 1.6), cut(4, 1.6)}},
    }, -0.02);
    ReleasedGuardrailRoll rail({0, 0, base}, 0, {length, width, height}, mass, 0, profile, road);
    ReleasedGuardrailRoll flat({0, 0, base}, 0, {length, width, height}, mass, 0, profile);
    const double expected = std::sqrt(2 * (rail.envelope().z - crest) / 9.81);
    for (int i = 0; i < 80; ++i) {
        rail.motion.advance(0.002);
        flat.motion.advance(0.002);
    }
    if (rail.motion.ground_impulse() != 0) throw std::runtime_error("An overhead deck cannot catch a panel from underneath");
    auto branch = rail;
    for (int i = 0; i < 100 && !rail.motion.ground_impulse(); ++i) {
        rail.motion.advance(0.002);
        branch.motion.advance(0.002);
        flat.motion.advance(0.002);
    }
    if (!rail.motion.shaft_ground_contact_s() || rail.motion.base_ground_contact_s() ||
        rail.motion.tip_ground_contact_s() || flat.motion.ground_impulse() != 0) {
        throw std::runtime_error("The road crest first meets the interior of the steel panel while both ends remain airborne");
    }
    near("crest strike at analytic contact time", *rail.motion.shaft_ground_contact_s(), expected, 2e-8);
    near("released mapped-road fork retains the contact clock", *branch.motion.shaft_ground_contact_s(), expected, 2e-8);
    near("released mapped-road fork retains the captured surface and hull", branch.motion.ground_impulse(),
        rail.motion.ground_impulse(), 0);
    near("first strike comes from the underlying lane", rail.envelope().z, crest, 0.008);
    std::printf("Mapped W-beam: both banks transfer the analytic normal impulse. Crest contact at %.6f s, %.2f N s\n",
        expected, rail.motion.ground_impulse());
}

void supported_beam_impulse() {
    using namespace junction;
    constexpr double first_mass = 120, second_mass = 185, wheel_mass = 30, vehicle_mass = 1200;
    constexpr double x = 0.6, z = 0.8, w0 = 0.25, w1 = 0.75;
    double first_speed = 0, second_speed = 0, wheel_speed = 0;
    ContactBody bodies[]{{}, {{0, 0}, {-5, 0}, 0, 1 / vehicle_mass, 0}};
    GroupContact hit{0, 1, {}, {x, 0}, 0, 0};
    hit.normal_z = z;
    hit.first_rail = GuidedRailContact{{1, 0}, {{{&first_speed, w0, 1 / first_mass}, {&second_speed, w1, 1 / second_mass}}}};
    hit.second_wheel = UnsprungContact{&wheel_speed, 1 / wheel_mass, 0};
    solve_contact_group(bodies, &hit, 1, 20);
    const double mobility = x * x * (w0 * w0 / first_mass + w1 * w1 / second_mass + 1 / vehicle_mass) + z * z / wheel_mass;
    const double impulse = 5 * x / mobility;
    near("guided beam and hub agree with projected inverse mass", hit.normal_impulse, impulse, 1e-11);
    near("first mount receives its shape-function impulse", first_mass * first_speed, -w0 * x * impulse, 1e-11);
    near("second mount receives its shape-function impulse", second_mass * second_speed, -w1 * x * impulse, 1e-11);
    near("horizontal impulse balances both beam masses", vehicle_mass * (bodies[1].velocity.x + 5), x * impulse, 1e-10);
    near("rail support leaves vertical impulse with the tyre", wheel_mass * wheel_speed, z * impulse, 1e-11);
}

struct SupportedBeamTrial {
    std::array<double, 5> upward, first;
    std::array<double, 3> deflection;
    double heave, body_work, final_x, vehicle_length;
};

SupportedBeamTrial supported_beam_trial(double height, int ticks, std::optional<double> depth = std::nullopt, double speed = 9) {
    using namespace junction;
    constexpr double length = 4, width = 0.25, quarter_turn = 1.5707963267948966, mass = 1200, step = 0.004;
    constexpr auto stride = physics_body_stride;
    std::array<double, 4 * stride> rows{};
    std::vector<PhysicsWorld::GuardrailMount> mounts;
    for (unsigned i = 0; i < 3; ++i) {
        const double y = (static_cast<double>(i) - 1) * length;
        const std::array<double, stride> row{1, 0, y, 0, quarter_turn, 0, 0, 0, 0, length, width, height, 0, 0, 1, -1, 0, 0.55, 0};
        std::copy(row.begin(), row.end(), rows.begin() + i * stride);
        mounts.push_back({i, {0, y}});
    }
    const std::array<double, stride> car{1, -3.2, 0, 0, 0, speed, 0, 0, 0, 4.1, 1.8, 1.5,
        1 / mass, 1 / 1600.0, 0, -1, 0, 0.18, 0};
    std::copy(car.begin(), car.end(), rows.begin() + 3 * stride);
    PhysicsWorld world;
    world.set_ids({u"left", u"center", u"right", u"car"});
    world.sync(rows.data());
    for (const auto& mount : mounts) {
        world.set_guardrail_material(mount.section, {25000, 45000, 120000});
        world.set_guardrail_post(mount.section, {780000, 400000}, mount.anchor, 0);
    }
    world.link_guardrail_sections(0, 1, 170000, 0, PlaneVector{0, 1});
    world.link_guardrail_sections(1, 2, 170000, 0, PlaneVector{0, 1});
    GuardrailDynamicsSpec run{35, 2300, 200000};
    run.supported_beam_contacts = true;
    run.panel_depth = depth;
    world.set_guardrail_dynamics(mounts, {1, 0}, run);
    std::array<double, 4 * vehicle_input_stride> input{};
    const std::array<double, 8> spec{1, mass, 1600, 1.27, 1.33, 2, 1.5, 0.55};
    std::copy(spec.begin(), spec.end(), input.begin() + 3 * vehicle_input_stride);
    input[3 * vehicle_input_stride + 21] = 1000;
    input[3 * vehicle_input_stride + 24] = 1600;
    world.sync_vehicles(input.data());
    GuardrailVehicleGeometry geometry{0.62, 0.205, 1.28, 0.225, 0.6, 0.6, true,
        VehicleAxleSuspension{68000, 65000, 3600, 3500}, GuardrailVehicleGeometry::WheelAssembly{30, 8000, true}};
    geometry.released_beam_contacts = true;
    world.set_guardrail_vehicle_geometry(3, geometry);
    std::array<double, physics_damage_input> damage{1, 0, mass, 1600, 1.27, 1.33, 1.5, 0.6};
    for (unsigned face = 0; face < 4; ++face) {
        damage[18 + face * 3] = 25000;
        damage[19 + face * 3] = 120000;
        damage[20 + face * 3] = 0.75;
    }
    world.set_damage(3, damage.data(), damage.size());
    const double settings[6]{1, 0, 0};
    std::array<double, 5> upward{}, first;
    first.fill(INFINITY);
    std::array<double, 3> deflection{};
    double heave = 0, body_work = 0;
    for (int i = 0; i < ticks; ++i) {
        world.begin_step(0.02, 0.22, true, nullptr, 0, settings);
        const auto& events = world.step_world(step, 0.0005, false);
        world.read(rows.data());
        heave = std::max(heave, world.guardrail_heave(3)->displacement);
        for (unsigned j = 0; j < deflection.size(); ++j) {
            deflection[j] = std::max(deflection[j], std::abs(rows[j * stride + 1]));
            near("supported beam retains its installation height", rows[j * stride + 3], 0, 1e-12);
        }
        if (!world.guardrail_releases().empty() || !world.guardrail_post_failures().empty()) {
            throw std::runtime_error("The supported beam must keep its posts through the entire test");
        }
        for (std::size_t at = 5; at + physics_contact_stride <= events.size(); at += physics_contact_stride) {
            const auto* row = events.data() + at;
            if (row[0] != 0 && row[0] != 6) continue;
            if (row[16] != physics_contact_supported_guardrail_beam || row[27] != 1) {
                throw std::runtime_error("Supported beam must use the 3D face, not the legacy envelope");
            }
            const auto part = static_cast<unsigned>(row[17]);
            upward.at(part) += row[10] * std::max(0.0, row[26]);
            body_work += row[37];
            if (row[0] == 0) first.at(part) = std::min(first[part], i * step + row[3]);
        }
    }
    const auto pose = world.guardrail_vehicle_shell(3);
    const auto* profile = world.guardrail_profile(1);
    if (depth && (!profile || profile->panel_depth != depth)) {
        throw std::runtime_error("The contact rail and its observed W-beam must share the configured depth");
    }
    if (depth) {
        const auto bounds = guardrail_envelope(*profile, quarter_turn, height);
        near("the supported panel envelope starts at its steel lower edge", bounds.z, height - *depth, 1e-12);
        near("the supported panel envelope measures the steel depth", bounds.height, *depth, 1e-12);
    }
    return {upward, first, deflection, heave, body_work, pose.x, pose.length};
}

void supported_beam_crossing(bool low) {
    const double height = low ? 0.18 : 0.78;
    const auto [upward, first, deflection, heave, body_work, x, length] = supported_beam_trial(height, low ? 300 : 135);
    if (low) {
        if (!std::all_of(upward.begin(), upward.begin() + 4, [](double impulse) { return impulse > 100; }) ||
            !(std::max(first[0], first[1]) < std::min(first[2], first[3])) ||
            !(heave > 0.06 && x - length / 2 > deflection[1] + 0.125)) {
            throw std::runtime_error("A low supported beam must lift both axles in order and clear the entire vehicle");
        }
    } else if (!(x < -length / 2 && first[4] < 0.3 && heave < 0.005 && body_work > 100 &&
        std::all_of(upward.begin(), upward.begin() + 4, [](double impulse) { return impulse == 0; }))) {
        throw std::runtime_error("A tall supported beam must contain the same vehicle without lifting its wheels");
    }
    if (!(deflection[1] > 0.05 && deflection[0] > 0.01 && deflection[2] > 0.01)) {
        throw std::runtime_error("Mounted-wheel impulse must excite the central and adjoining beams");
    }
    std::printf("Supported beam %.2f m: axle times %.6f / %.6f s, heave %.3f m, rail peak %.3f m, car x %.3f m\n",
        height, first[0], first[2], heave, deflection[1], x);
    if (!low) std::printf("Supported high beam chassis work %.1f J\n", body_work);
}

void fixed_depth_guardrail_panel() {
    using namespace junction;
    constexpr double top = 1.86, depth = 0.31;
    const auto clear = supported_beam_trial(top, 225, depth);
    const auto blocked = supported_beam_trial(top, 135, 0.52);
    if (!(clear.final_x > clear.vehicle_length / 2 && clear.deflection[1] == 0 && !std::isfinite(clear.first[4]))) {
        throw std::runtime_error("A steel panel entirely above the car must let the car pass under the installed rail");
    }
    if (!(blocked.final_x < -blocked.vehicle_length / 2 && blocked.first[4] < 0.3 && blocked.body_work > 100)) {
        throw std::runtime_error("Increasing the panel depth at the same top elevation must block the same car");
    }
    constexpr double height = 0.78, length = 4, width = 0.25, mass = 40;
    const auto end = [](double x) -> GuardrailProfile::Station { return {{{x, width / 2, 0}, {x, -width / 2, 0}}}; };
    GuardrailProfile profile{{end(-length / 2), end(length / 2)}};
    profile.panel_depth = depth;
    ReleasedGuardrailRoll panel({0, 0, 0}, 0, {length, width, height}, mass, 0.4, profile);
    near("a released fixed-depth panel keeps its installed lower edge", panel.envelope().z, height - depth, 1e-12);
    near("a released fixed-depth hull keeps the stamped steel depth", panel.envelope().height, depth, 1e-12);
    near("the roll inertia uses the stamped depth", panel.motion.angular_inverse_mass({1, 0, 0}),
        12 / (mass * (width * width + depth * depth)), 1e-12);
    panel.motion.advance(0.9);
    if (panel.motion.ground_impulse() <= 0 || panel.envelope().z < -0.003 || panel.profile().panel_depth != depth) {
        throw std::runtime_error("The fixed-depth panel must keep its section through ground impact");
    }
    std::printf("Fixed top %.2f m: %.2f m steel clears the car, 0.52 m steel strikes the chassis at %.6f s\n",
        top, depth, blocked.first[4]);
}

void unsprung_wheel_momentum() {
    using namespace junction;
    constexpr double dt = 0.0005, wheel_mass = 30, total_mass = 1200, gravity = 9.81;
    VehicleState car;
    car.spec.mass = total_mass;
    car.spec.a = car.spec.b = 1.3;
    car.spec.track = 1.5;
    car.spec.pitch_inertia = 1600;
    car.spec.roll_inertia = 700;
    car.wheel_assembly_mass = wheel_mass;
    car.four_corner_road_support = true;
    car.unsprung_wheels.emplace();
    car.axle_suspension = VehicleAxleSuspension{68000, 65000, 3600, 3500};
    for (const auto load : car.kick_corner_suspension(dt, 0, 0)) {
        near("nominal weight includes sprung and unsprung mass", load, total_mass * gravity / 4, 1e-10);
    }
    near("nominal chassis stays in vertical equilibrium", car.heave.rate, 0, 1e-12);

    double& left_rate = (*car.unsprung_wheels)[0].rate;
    ContactBody bodies[]{{}, {{0, 0}, {}, 0, 1 / total_mass, 0}};
    bodies[0].vertical_velocity = 4;
    bodies[0].inverse_vertical_mass = 1 / 85.0;
    bodies[1].inverse_vertical_mass = 1 / car.sprung_mass();
    GroupContact contact{0, 1, {}, {}, 0, 0};
    contact.normal_z = 1;
    contact.second_wheel = UnsprungContact{&left_rate, 1 / wheel_mass, 0};
    solve_contact_group(bodies, &contact, 1, 20);
    const double impact = 4 / (1 / 85.0 + 1 / wheel_mass);
    near("beam sees only the hub mass vertically", contact.normal_impulse, impact, 1e-10);
    near("beam impulse accelerates the struck wheel", left_rate, impact / wheel_mass, 1e-10);
    near("same impulse does not directly accelerate the sprung mass", bodies[1].vertical_velocity, 0, 0);
    near("other front wheel keeps its original rate", (*car.unsprung_wheels)[1].rate, 0, 0);
    car.advance_unsprung_wheels(dt);
    const auto reactions = car.kick_corner_suspension(dt, 0, 0);
    double momentum = car.sprung_mass() * car.heave.rate, road_impulse = 0;
    for (unsigned i = 0; i < reactions.size(); ++i) {
        momentum += wheel_mass * (*car.unsprung_wheels)[i].rate;
        road_impulse += dt * reactions[i];
    }
    near("wheel gets no road support in the air", reactions[0], 0, 0);
    near("springs pass internal impulses between the body and wheels", momentum, impact + road_impulse - dt * total_mass * gravity, 1e-9);
    if (!(car.heave.rate > 0 && car.pitch_rate < 0 && car.roll_rate > 0)) {
        throw std::runtime_error("The rising left tyre must lift and tilt the chassis through its spring");
    }
    (*car.unsprung_wheels)[0] = {0.02, -2};
    near("landing is split at the first zero tread offset", car.next_wheel_boundary(), 0.01, 1e-12);
    car.advance_unsprung_wheels(0.01);
    near("landed tyre stays above the road", (*car.unsprung_wheels)[0].displacement, 0, 0);
    near("road stops the downward hub velocity", left_rate, 0, 0);
    std::printf("Unsprung wheel: %.2f N s at the hub before vertical spring transfer\n", impact);
}

void compliant_tyres_and_travel_stops() {
    using namespace junction;
    constexpr double dt = 0.0005, tyre_rate = 220000, tyre_limit = 0.09, static_load = 300 * 9.81;
    constexpr double bump = 0.10, droop = 0.14;
    VehicleState car;
    car.spec.mass = 1200;
    car.spec.a = car.spec.b = 1.3;
    car.spec.track = 1.5;
    car.spec.pitch_inertia = 1600;
    car.spec.roll_inertia = 700;
    car.wheel_assembly_mass = 30;
    car.four_corner_road_support = true;
    car.unsprung_wheels.emplace();
    car.axle_suspension = VehicleAxleSuspension{68000, 65000, 3600, 3500};
    car.axle_suspension->travel_limits = {{{bump, droop}, {0.12, 0.15}}};
    car.tyre_compliance = VehicleTyreCompliance{tyre_rate, 1000, tyre_limit};
    const auto& static_hubs = *car.unsprung_wheels;
    const auto loads = car.kick_corner_suspension(dt, 0, 0);
    for (unsigned i = 0; i < loads.size(); ++i) {
        near("loaded tyre deflection follows weight and stiffness", car.tyre_compression(i), static_load / tyre_rate, 1e-15);
        near("compliant tyre supports the static corner load", loads[i], static_load, 1e-6);
        near("static loaded hub remains at equilibrium", static_hubs[i].rate, 0, 1e-9);
    }
    near("sprung body remains at equilibrium", car.heave.rate, 0, 1e-10);
    auto unloaded = car;
    (*unloaded.unsprung_wheels)[0].rate = 5;
    near("road damper never pulls a separating hub down", unloaded.kick_corner_suspension(dt, 0, 0)[0], 0, 0);
    (*unloaded.unsprung_wheels)[0] = {0.02, -2};
    near("free tread reaches the road before the rim",
        unloaded.next_wheel_boundary(), (0.02 - static_load / tyre_rate) / 2, 1e-12);
    near("airborne tyre returns to its free radius", unloaded.tyre_compression(0), 0, 0);

    // Positive approach speed compresses the spring. Test the opposite direction at full extension.
    for (const double speed : {2.0, -2.0}) {
        auto stopped = car;
        stopped.heave = {0.25, 0};
        for (auto& hub : *stopped.unsprung_wheels) hub = {0.25, 0};
        auto& hub = (*stopped.unsprung_wheels)[0];
        const double limit = speed > 0 ? -bump : droop;
        hub = {stopped.heave.displacement - limit - speed * dt, speed};
        near("hard travel stop splits drift at the limit", stopped.next_wheel_boundary(), dt, 1e-12);
        const double mass = stopped.sprung_mass(), wheel = stopped.wheel_assembly_mass;
        const double impulse = speed / (1 / wheel + 1 / mass + 1.3 * 1.3 / stopped.spec.pitch_inertia +
            0.75 * 0.75 / stopped.spec.roll_inertia);
        stopped.advance_unsprung_wheels(dt);
        near("travel reaches the configured bound", stopped.suspension_travel(0), limit, 1e-12);
        near("stop impulse moves the body in the approaching direction", stopped.heave.rate, impulse / mass, 1e-10);
        near("stop impulse applies the corresponding pitch torque", stopped.pitch_rate, -1.3 * impulse / stopped.spec.pitch_inertia, 1e-10);
        near("stop impulse applies the corresponding roll torque", stopped.roll_rate, 0.75 * impulse / stopped.spec.roll_inertia, 1e-10);
        near("stop impulse conserves total vertical momentum", mass * stopped.heave.rate + wheel * hub.rate, wheel * speed, 1e-9);
        near("relative travel speed stops at the bound",
            stopped.heave.rate - 1.3 * stopped.pitch_rate + 0.75 * stopped.roll_rate - hub.rate, 0, 1e-10);
        const double energy_after = 0.5 * (mass * stopped.heave.rate * stopped.heave.rate +
            stopped.spec.pitch_inertia * stopped.pitch_rate * stopped.pitch_rate +
            stopped.spec.roll_inertia * stopped.roll_rate * stopped.roll_rate + wheel * hub.rate * hub.rate);
        near("inelastic travel stop removes the expected kinetic energy", energy_after,
            0.5 * (wheel * speed * speed - impulse * speed), 1e-10);
    }
    car.axle_suspension->travel_limits.reset();
    auto& hub = (*car.unsprung_wheels)[0];
    hub = {car.wheel_stop_height(0) - 0.01, -2};
    car.advance_unsprung_wheels(0);
    near("rim contact is capped by the allowed tyre compression", car.tyre_compression(0), tyre_limit, 1e-15);
    near("the rim limits inward hub motion", hub.rate, 0, 1e-12);
    std::printf("Compliant tyres: %.2f mm static deflection, momentum verified at compression and extension stops\n",
        1000 * static_load / tyre_rate);
}

void compliant_tread_impulse() {
    using namespace junction;
    constexpr double nx = 0.6, nz = 0.8, car_mass = 1200, hub_mass = 30, left_mass = 45, right_mass = 55;
    constexpr double k = 450000, c = 1200, h = 0.0005, limit = 0.04;
    constexpr double left_share = 0.35, right_share = 1 - left_share;
    constexpr double inverse_mass = nx * nx * (1 / car_mass + left_share * left_share / left_mass +
        right_share * right_share / right_mass) + nz * nz / hub_mass;
    for (const auto [depth, speed] : {std::pair{0.0, -4.0}, std::pair{0.016, -4.0}, std::pair{0.020, 1.0},
        std::pair{0.002, 8.0}, std::pair{0.0399, -6.0}}) {
        double hub = nz * speed, left = 0, right = 0;
        ContactBody bodies[]{{}, {{0, 0}, {nx * speed, 0}, 0, 1 / car_mass, 0}};
        GroupContact contact{0, 1, {}, {nx, 0}, 0, 0};
        contact.normal_z = nz;
        contact.persistent = true;
        contact.second_wheel = UnsprungContact{&hub, 1 / hub_mass, 0};
        contact.first_rail = GuidedRailContact{{1, 0}, {{{&left, left_share, 1 / left_mass},
            {&right, right_share, 1 / right_mass}}}};
        contact.normal_compliance = NormalContactCompliance{k, c, depth, limit, h};
        solve_contact_group(bodies, &contact, 1, 20);
        const double coefficient = h * (c + h * k);
        const double spring = (h * k * depth - coefficient * speed) / (1 + coefficient * inverse_mass);
        const double stop = ((depth - limit) / h - speed) / inverse_mass;
        const double expected = std::max({0.0, spring, stop});
        const double end_speed = speed + inverse_mass * expected;
        const double end_depth = std::clamp(depth - h * end_speed, 0.0, limit);
        const double elastic = 0.5 * k * (end_depth * end_depth - depth * depth);
        near("tread patch impulse matches the implicit spring, damper and hard stop", contact.normal_impulse, expected, 1e-10);
        near("tread patch pushes the hub vertically", hub, nz * speed + nz * expected / hub_mass, 1e-10);
        near("loaded steel distributes the opposing impulse to the first mount", left * left_mass, -nx * expected * left_share, 1e-10);
        near("loaded steel distributes the opposing impulse to the second mount", right * right_mass, -nx * expected * right_share, 1e-10);
        near("beam and tyre conserve horizontal momentum", car_mass * bodies[1].velocity.x + left * left_mass +
            right * right_mass, car_mass * nx * speed, 1e-9);
        near("predicted tread compression is bounded", contact.normal_compliance->predicted_compression, end_depth, 1e-13);
        near("recoverable work follows tread spring energy", contact.normal_compliance->elastic_energy_change, elastic, 1e-9);
        near("kinetic loss accounts for stored elastic work", contact.dissipated_normal_energy + elastic,
            -0.5 * expected * (speed + end_speed), 1e-9);
        if (((stop > std::max(0.0, spring)) != (contact.normal_compliance->bottoming_work > 0))) {
            throw std::runtime_error("Transfer to steel crushing must require a hard-stop impulse");
        }
    }
    std::puts("Beam tread: implicit impulse, unload, hard stop, spring work and supported steel momentum verified");
}

void rolling_wheel_impulses() {
    using namespace junction;
    constexpr double dt = 0.0005, mass = 1200, wheel_mass = 30, inertia = 1.2, radius = 0.30, stiffness = 65000;
    VehicleState car;
    car.spec.mass = mass;
    car.spec.inertia = car.spec.pitch_inertia = 1600;
    car.spec.roll_inertia = 700;
    car.spec.a = car.spec.b = 1.3;
    car.spec.wheelbase = 2.6;
    car.spec.track = 1.5;
    car.spec.power = 80000;
    car.spec.drive_front = 1;
    car.env.peak = 0.85;
    car.env.slide = 0.70;
    car.axle_suspension = VehicleAxleSuspension{68000, 65000, 3600, 3500};
    car.wheel_assembly_mass = wheel_mass;
    car.four_corner_road_support = true;
    car.unsprung_wheels.emplace();
    car.wheel_spin = VehicleWheelSpin{{inertia, stiffness}, radius};
    constexpr double speed = 10, axle_speed = (speed - 0.2) / radius;
    car.initialize_wheel_spin(speed, 0, 0);
    for (auto& wheel : car.wheel_spin->wheels) {
        near("entering the physics phase initializes a rolling wheel", wheel.rate, speed / radius, 1e-12);
        wheel.rate = axle_speed;
    }
    auto in_air = car;
    double pose[physics_body_stride]{0, 0, 0, 0, speed, 0, 0, 0, 4.1, 1.8, 1.4};
    const double response = dt * stiffness / speed;
    const double impulse = response * (radius * axle_speed - speed) /
        (1 + response * (4 / mass + radius * radius / inertia));
    car.step(pose, dt, 0, false);
    near("road slip impulse decelerates the vehicle body", pose[4], speed + 4 * impulse / mass, 1e-11);
    const auto& first = car.wheel_spin->wheels[0];
    near("road slip impulse spins up the under-rotating tyre", first.rate, axle_speed - radius * impulse / inertia, 1e-10);
    const double energy_before = 0.5 * mass * speed * speed + 2 * inertia * axle_speed * axle_speed;
    const double energy_after = 0.5 * mass * pose[4] * pose[4] + 2 * inertia * first.rate * first.rate;
    near("road contact loses the predicted slip work", energy_after - energy_before,
        2 * impulse * (speed + pose[4] - radius * (axle_speed + first.rate)), 1e-8);
    if (!(energy_after < energy_before)) throw std::runtime_error("Passive wheel slip must remove kinetic energy");
    car.advance_unsprung_wheels(0.2);
    near("rotor angle is integrated using its solved angular rate", first.angle, 0.2 * first.rate, 1e-12);
    for (auto& wheel : *in_air.unsprung_wheels) wheel.displacement = 0.25;
    in_air.heave.displacement = 0.25;
    pose[4] = speed;
    in_air.control.ax = 2;
    in_air.step(pose, dt, dt, false);
    near("an airborne driven wheel produces no road traction", pose[4], speed, 1e-12);
    near("the airborne front wheel responds to drive torque", in_air.wheel_spin->wheels[0].rate,
        axle_speed + dt * radius * mass / inertia, 1e-12);
    near("an airborne non-driven wheel coasts", in_air.wheel_spin->wheels[2].rate, axle_speed, 1e-12);
    in_air.initialize_wheel_spin(-speed, 0, 0);
    pose[4] = -speed;
    in_air.control.ax = -2;
    in_air.control.has_ax = true;
    in_air.step(pose, dt, 2 * dt, false);
    near("an airborne driven wheel can accelerate in reverse", in_air.wheel_spin->wheels[0].rate,
        -speed / radius - dt * radius * mass / inertia, 1e-12);
    near("driving in reverse does not brake the other axle", in_air.wheel_spin->wheels[2].rate, -speed / radius, 1e-12);

    // A rotating tread touches a horizontal beam face with slip along the wheel's forward direction.
    constexpr double beam_mass = 85, hub_up_speed = -4, incoming_speed = 3, incoming_rate = 8;
    double hub = hub_up_speed, omega = incoming_rate, beam_rate = 0;
    ContactBody bodies[]{{}, {{0, 0}, {incoming_speed, 0}, 0, 1 / mass, 0}};
    GroupContact hit{0, 1, {}, {}, 0, 0.70};
    hit.normal_z = 1;
    hit.second_wheel = UnsprungContact{&hub, 1 / wheel_mass, 0,
        UnsprungContact::Spin{&omega, 1 / inertia, {-radius, 0, 0}}};
    hit.first_rail = GuidedRailContact{{1, 0}, {{{&beam_rate, 1, 1 / beam_mass}, {}}}};
    solve_contact_group(bodies, &hit, 1, 20);
    const double friction = (incoming_speed - radius * incoming_rate) /
        (1 / mass + 1 / beam_mass + radius * radius / inertia);
    near("axle spin adds its inertia to beam tangent mobility", hit.tangent_impulse, friction, 1e-10);
    near("beam friction transmits the opposite axle torque", omega, incoming_rate + friction * radius / inertia, 1e-10);
    near("steel, chassis and rotor have no residual slip", bodies[1].velocity.x - beam_rate - omega * radius, 0, 1e-10);
    near("beam contact preserves total horizontal momentum", bodies[1].velocity.x * mass + beam_rate * beam_mass,
        incoming_speed * mass, 1e-9);
    const double beam_energy_before = 0.5 * (mass * incoming_speed * incoming_speed + wheel_mass * hub_up_speed * hub_up_speed +
        inertia * incoming_rate * incoming_rate);
    const double beam_energy_after = 0.5 * (mass * bodies[1].velocity.x * bodies[1].velocity.x + wheel_mass * hub * hub +
        beam_mass * beam_rate * beam_rate + inertia * omega * omega);
    near("beam dissipation accounts for spin energy", hit.dissipated_energy, beam_energy_before - beam_energy_after, 1e-9);
    std::puts("Wheel spin: road slip, airborne drive torque and beam contact momentum and energy verified");
}

void tyres_cross_released_guardrail(double clearance, bool enabled, bool unsprung = false) {
    using namespace junction;
    constexpr double length = 8, width = 0.25, height = 0.25, rail_mass = 85, car_mass = 1200;
    constexpr double quarter_turn = 1.5707963267948966, step = 0.004;
    constexpr auto stride = physics_body_stride;
    std::array<double, 2 * stride> rows{
        1, 0, 0, 0, quarter_turn, 0, 0, 0, 0, length, width, height, 1 / rail_mass, 1 / 600.0, 0, -1, 0, 0.55, 0,
        1, -3.2, 0, 0, 0, 10, 0, 0, 0, 4.1, 1.8, 1.5, 1 / car_mass, 1 / 1600.0, 0, -1, 0, 0.25, 0};
    const auto station = [](double y) -> GuardrailProfile::Station {
        return {{{-width / 2, y, 0}, {width / 2, y, 0}}};
    };
    ReleasedGuardrailRoll rail({0, 0, 0}, quarter_turn, {length, width, height}, rail_mass, 0.7,
        {{station(-length / 2), station(length / 2)}, {false, false}});
    for (int i = 0; i < 1000; ++i) rail.motion.advance(0.002);

    PhysicsWorld world;
    world.set_ids({u"rail", u"car"});
    world.sync(rows.data());
    std::array<double, 2 * vehicle_input_stride> vehicles{};
    const std::array<double, 8> spec{1, car_mass, 1600, 1.27, 1.33, 2, 1.5, 0.55};
    auto* input = vehicles.data() + vehicle_input_stride;
    std::copy(spec.begin(), spec.end(), input);
    input[21] = 1000;
    input[24] = 1600;
    world.sync_vehicles(vehicles.data());
    GuardrailVehicleGeometry geometry{0.62, 0.205, 1.28, clearance, 0.6, 0.6, true,
        VehicleAxleSuspension{68000, 65000, 3600, 3500}, GuardrailVehicleGeometry::WheelAssembly{30, 8000, unsprung}};
    geometry.released_beam_contacts = enabled;
    world.set_guardrail_vehicle_geometry(1, geometry);
    world.restore_released_guardrail_roll(0, rail);
    const auto initial_geometry = world.guardrail_suspension_geometry(1);
    if (bool(initial_geometry) != enabled) throw std::runtime_error("The new geometry is enabled with beam contacts");
    if (initial_geometry) {
        near("wheel replay uses the configured diameter", initial_geometry->wheel_diameter, 0.62, 0);
        near("wheel replay uses the configured width", initial_geometry->wheel_width, 0.205, 0);
        near("body rotates about the sprung mass center", initial_geometry->body_pivot[2], 0.55, 0);
        for (unsigned i = 0; i < initial_geometry->wheels.size(); ++i) {
            const auto& wheel = initial_geometry->wheels[i].value();
            near("wheel pose uses the correct axle", wheel.offset[0], i < 2 ? 1.27 : -1.33, 1e-12);
            near("wheel pose uses the correct side", wheel.offset[1], i % 2 ? -0.75 : 0.75, 1e-12);
            near("loaded tyre bottom starts at the road", wheel.offset[2], 0, 0);
            if (bool(wheel.vertical_rate) != unsprung) throw std::runtime_error("Only the dynamic tyre reports its vertical rate");
        }
    }
    std::array<double, 5> upward{};
    std::array<double, 5> first;
    first.fill(INFINITY);
    double peak_heave = 0, peak_separation = 0;
    bool front_raised = false, front_landed = false, rear_raised = false, rear_landed = false;
    bool legacy_contact = false;
    const double settings[6]{};
    for (int i = 0; i < 412; ++i) {
        world.begin_step(0.02, 0.25, true, nullptr, 0, settings);
        const auto& events = world.step_world(step, 0.0005, false);
        peak_heave = std::max(peak_heave, world.guardrail_heave(1)->displacement);
        if (const auto gr = world.guardrail_suspension_geometry(1)) {
            double low = INFINITY, high = 0;
            for (const auto& wheel : gr->wheels) {
                low = std::min(low, wheel.value().offset[2]);
                high = std::max(high, wheel.value().offset[2]);
            }
            if (low < 1e-9) peak_separation = std::max(peak_separation, high - low);
            front_raised |= gr->wheels[0]->offset[2] > 0.025;
            rear_raised |= gr->wheels[2]->offset[2] > 0.025;
            front_landed |= front_raised && gr->wheels[0]->offset[2] < 1e-8;
            rear_landed |= rear_raised && gr->wheels[2]->offset[2] < 1e-8;
        }
        for (std::size_t at = 5; at + physics_contact_stride <= events.size(); at += physics_contact_stride) {
            const auto* row = events.data() + at;
            if (row[1] != 0 || row[2] != 1 || (row[0] != 0 && row[0] != 6)) continue;
            if (row[16] != physics_contact_released_guardrail_beam) {
                legacy_contact |= row[0] == 0 && row[16] == physics_contact_spatial_box;
                continue;
            }
            if (!enabled || row[27] != 1) throw std::runtime_error("Invalid spatial beam contact row");
            near("wheel and beam contact reports a unit normal", std::hypot(row[7], row[8], row[26]), 1, 1e-10);
            const auto part = static_cast<unsigned>(row[17]);
            if (part >= upward.size()) throw std::runtime_error("Unrecognized vehicle part");
            upward[part] += row[10] * std::max(0.0, row[26]);
            if (row[0] == 0 && row[26] > 0.2) first[part] = std::min(first[part], i * step + row[3]);
        }
        if (world.released_guardrail_roll(0)->envelope().z < -0.0025) {
            throw std::runtime_error("Wheel crossing must not push the steel below the road");
        }
    }
    if (!enabled) {
        if (!legacy_contact) throw std::runtime_error("The disabled option must use the existing spatial envelope");
        near("legacy spatial envelope has no sprung heave response", peak_heave, 0, 1e-12);
        return;
    }
    if (legacy_contact) throw std::runtime_error("The vehicle must not also collide through its old envelope");
    const auto tyre_lifted = [](double impulse) { return impulse > 100; };
    if (!std::all_of(upward.begin(), upward.begin() + 4, tyre_lifted) || !(peak_heave > 0.08) ||
        !(std::max(first[0], first[1]) < std::min(first[2], first[3]))) {
        throw std::runtime_error("Both axles must receive upward impulses in order and raise the chassis");
    }
    if (clearance < 0.2 && !(upward[4] > 80 && first[4] > std::max(first[0], first[1]) &&
        first[4] < std::min(first[2], first[3]))) {
        throw std::runtime_error("The low underside must contact between the axles");
    }
    if (clearance > 0.3) near("the high underside clears the panel", upward[4], 0, 0);
    const auto steel = world.released_guardrail_roll(0)->envelope();
    const auto car = world.guardrail_vehicle_shell(1);
    const auto horizontal_x = [](SweepBody box) {
        return (std::abs(std::cos(box.yaw)) * box.length + std::abs(std::sin(box.yaw)) * box.width) / 2;
    };
    if (!(car.x - horizontal_x(car) > steel.x + horizontal_x(steel))) {
        throw std::runtime_error("The entire vehicle must clear the moving beam");
    }
    if (!(peak_separation > 0.04)) throw std::runtime_error("A mounted tyre must lift while another remains on the road");
    if (unsprung && !(front_landed && rear_landed)) throw std::runtime_error("Both independently integrated axles must return to the road");
    world.restore_guardrail_wheels(1, {{0.02, -0.01}, 1u << 1});
    const auto separated = world.guardrail_suspension_geometry(1).value();
    if (separated.wheels[1] || !separated.wheels[0] || !separated.wheels[2] || !separated.wheels[3]) {
        throw std::runtime_error("The separated tyre must disappear from the mounted pose stream");
    }
    near("detachment moves the sprung rotation center", separated.body_pivot[0], 0.02, 1e-12);
    near("the shell-relative axle offset survives a mass-center shift", separated.wheels[0]->offset[0], 1.27, 1e-12);
    std::printf("Released beam crossing (%s), clearance %.2f m: front %.3f s, rear %.3f s, peak heave %.3f m, underside %.1f N s upward\n",
        unsprung ? "dynamic hubs" : "quasi-static hubs", clearance, std::min(first[0], first[1]),
        std::min(first[2], first[3]), peak_heave, upward[4]);
    std::printf("Peak mounted tyre height difference with another tyre on the road: %.1f mm\n", peak_separation * 1000);
}

void spatial_connected_guardrail() {
    using namespace junction;
    constexpr double length = 4, width = 0.24, height = 0.78, mass = 40;
    constexpr double panel_center = height * (1 + guardrail_panel_base_fraction) / 2;
    constexpr double panel_height = height * (1 - guardrail_panel_base_fraction);
    constexpr double section_yaw_inertia = mass * (length * length + width * width) / 12;
    const auto part = [&](std::u16string id, double x, std::array<bool, 2> joined) {
        const auto station = [&](double dx) -> GuardrailProfile::Station {
            return {{{x + dx, width / 2, -panel_center}, {x + dx, -width / 2, -panel_center}}};
        };
        return ReleasedGuardrailRoll::Section{std::move(id), {x, 0, 0}, 0, length, width, height, mass,
            section_yaw_inertia, GuardrailProfile{{station(-length / 2), station(length / 2)}, joined}};
    };
    ReleasedGuardrailRoll span(PoleFall({0, 0, 0}, 0, {2 * length, width, 2 * panel_center}, 2 * mass, 0.4, 0),
        {part(u"left", -length / 2, {false, true}), part(u"right", length / 2, {true, false})});
    const auto impulse_point = span.world_point({length / 2, 0, 0.1});
    span.motion.apply_impulse(impulse_point, {0, 80, 0});
    const double roll_inertia = 2 * mass * (width * width + panel_height * panel_height) / 12;
    const double yaw_inertia = 2 * section_yaw_inertia + 2 * mass * (length / 2) * (length / 2);
    near("spatial span carries the mass of both sections", span.motion.velocity()[1], 80 / (2 * mass), 1e-12);
    near("raised impulse rolls the whole span", span.motion.angular_velocity()[0], -8 / roll_inertia, 1e-12);
    near("off-center impulse uses the parallel-axis yaw inertia", span.motion.angular_velocity()[2], 160 / yaw_inertia, 1e-12);
    span.motion.advance(0.06);
    GuardrailProfile left, right;
    span.transform_profile((*span.sections)[0].profile, left);
    span.transform_profile((*span.sections)[1].profile, right);
    if (left.stations.back() != right.stations.front()) throw std::runtime_error("A rotating seam must remain coincident");
    const auto& second = (*span.sections)[1];
    auto removed = second;
    removed.profile.joined = {false, false};
    const auto expected_center = span.world_point(second.center);
    const auto expected_speed = span.motion.velocity_at(expected_center);
    ReleasedGuardrailRoll fragment(span.motion, {std::move(removed)});
    GuardrailProfile split;
    fragment.transform_profile(fragment.sections->front().profile, split);
    for (std::size_t axis = 0; axis < 3; ++axis) {
        near("Clearing a connected section preserves the remaining position", fragment.motion.center()[axis], expected_center[axis], 1e-12);
        near("Clearing a connected section preserves the local velocity field", fragment.motion.velocity()[axis], expected_speed[axis], 1e-12);
        near("Clearing a connected section preserves the current angular velocity",
            fragment.motion.angular_velocity()[axis], span.motion.angular_velocity()[axis], 1e-12);
        near("Clearing a section closes its seam at the existing point", split.stations.front()[1][axis], right.stations.front()[1][axis], 1e-12);
    }
    std::printf("Spatial connected W-beam: roll and yaw momentum, coincident seam, and spatial state preserved after clearing\n");
}

void spatial_guardrail_pin() {
    using namespace junction;
    using namespace junction::spatial;
    constexpr double first_mass = 40, second_mass = 55;
    PoleFall first({-2, 0, 1}, 0.2, {4, 0.24, 0.35}, first_mass, 0.4, 0);
    PoleFall second({2, 0, 1}, 0.5, {4, 0.24, 0.35}, second_mass, 0.4, 0);
    near("spatial joint rest yaw produces no rotation error", norm(first.relative_rotation(second, 0.3)), 0, 1e-14);
    near("spatial joint error changes correctly with the rest yaw", first.relative_rotation(second, 0.2)[2], 0.1, 1e-14);
    const Vector point{0, 0.02, 1.22};
    first.apply_impulse({-2.2, -0.12, 1.35}, {17, 22, 31});
    const auto total_linear = [&] { return add(scale(first.velocity(), first_mass), scale(second.velocity(), second_mass)); };
    const auto yaw_momentum = [](const PoleFall& part, double mass) {
        return part.angular_momentum_z() + mass * cross(part.center(), part.velocity())[2];
    };
    const auto before = total_linear();
    const auto before_yaw = yaw_momentum(first, first_mass) + yaw_momentum(second, second_mass);
    const auto before_kinetic = first.kinetic_energy() + second.kinetic_energy();
    const SpatialPinJoint pin(first, second, point, point);
    solve_contact_group(nullptr, nullptr, 0, 64, nullptr, 0, nullptr, &pin, 1);
    near("spatial joint closes all three relative point velocities", norm(sub(first.velocity_at(point), second.velocity_at(point))), 0, 1e-10);
    near("spatial pin conserves total linear momentum", norm(sub(total_linear(), before)), 0, 1e-12);
    near("spatial pin conserves total yaw angular momentum", yaw_momentum(first, first_mass) + yaw_momentum(second, second_mass),
        before_yaw, 1e-12);
    if (!(second.velocity()[2] > 0 && first.kinetic_energy() + second.kinetic_energy() < before_kinetic)) {
        throw std::runtime_error("Closing a spatial pin should transmit vertical impulse and reduce initial relative motion");
    }
    std::printf("Spatial guardrail pin: three-axis closure, momentum conservation and vertical impulse transfer\n");
}

void spatial_guardrail_plasticity() {
    using namespace junction;
    using namespace junction::spatial;
    const ReleasedGuardrailBending model{1000, 0, ReleasedGuardrailBending::Plasticity{100, 200, 8}, true};
    SpatialGuardrailPlasticState state;
    const Vector diagonal{0.6, 0, 0.8};
    model.update_plasticity(scale(diagonal, 0.2), state);
    near("spatial diagonal loading gives an isotropic permanent set", norm(sub(state.permanent_angle, scale(diagonal, 0.08))), 0, 1e-12);
    near("spatial hardening raises the moment after yield", norm(state.moment), 120, 1e-12);
    near("spatial plastic work uses the length of the increment", state.dissipated_energy, 8, 1e-12);
    near("spatial fracture removes elastic and hardening energy", model.stored_energy(state), 8, 1e-12);

    model.update_plasticity(scale(diagonal, -0.12), state);
    near("unloading keeps a permanent diagonal angle", norm(sub(state.angle, scale(diagonal, 0.08))), 0, 1e-12);
    near("unloaded spatial joint has zero moment", norm(state.moment), 0, 1e-12);
    near("elastic unloading charges no plastic work", state.dissipated_energy, 8, 1e-12);

    model.update_plasticity({0, 0.14, 0}, state);
    const auto effective_moment = sub(state.moment, scale(state.permanent_angle, 250));
    near("a change of bending direction returns to the same yield surface", norm(effective_moment), 100, 1e-12);
    if (!(state.permanent_angle[1] > 0 && state.dissipated_energy > 8)) {
        throw std::runtime_error("Spatial yield must follow the new load direction and accumulate work");
    }

    PoleFall first({-2, 0, 5}, 0.4, {4, 0.24, 0.35}, 40, 0.4, 0);
    PoleFall second({2, 0, 5}, 3.53, {4, 0.24, 0.35}, 40, 0.4, 0);
    std::array<double, 4> previous{std::cos(3.13 / 2), 0, 0, std::sin(3.13 / 2)};
    first.set_planar_velocity(0, 0, 0.8);
    second.set_planar_velocity(0, 0, 0.8);
    first.advance(0.05);
    second.advance(0.05);
    near("common spin produces no joint strain", norm(first.relative_rotation_increment(second, previous)), 0, 1e-12);
    second.set_planar_velocity(0, 0, 1.6);
    first.advance(0.05);
    second.advance(0.05);
    near("incremental material rotation crosses the principal angle cut", first.relative_rotation_increment(second, previous)[2], 0.04, 1e-7);
    std::printf("Spatial guardrail plasticity: radial yield, unloading, energy and rotation continuity\n");
}

void guardrail_local_panel_fold() {
    using namespace junction;
    constexpr double length = 4, width = 0.24, height = 0.78;
    const auto station = [](double x) -> GuardrailProfile::Station {
        return {{{x, width / 2, 0}, {x, -width / 2, 0}}};
    };
    GuardrailProfile profile{{station(-length / 2), station(length / 2)}};
    profile.fold_spec = GuardrailPanelFoldSpec{50, 4000, 0.52, 0.08};
    ReleasedGuardrailRoll rail({0, 0, 0}, 0, {length, width, height}, 40, 0.4, profile);
    const auto hit_time = [&](double x, const ReleasedGuardrailRoll& panel) {
        SpatialContactShape steel{};
        steel.body = panel.envelope();
        steel.crush_pieces = panel.hulls.get();
        steel.free_body = &panel.motion;
        const SweepBody probe{x, -0.8, 0.62, 0, 0, 2.0, 0, 0, 0.08, 0.08, 0.12, false, nullptr, 0};
        SweepResult hit;
        if (!sweep_spatial_boxes({probe}, steel, 0.7, hit)) throw std::runtime_error("Expected a probe to hit the steel panel");
        return hit.time;
    };
    const auto pristine_center = hit_time(0, rail);
    const auto pristine_end = hit_time(1.55, rail);
    const auto pristine = rail.profile();
    GuardrailPanelFold fold{};
    near("a scrape below yield leaves no fold", rail.fold_panel(0, {0, -0.08, 0.74}, {0, 1, 0}, 30, fold), 0, 1e-12);
    near("a high-energy side impact consumes only the capped plastic work",
        rail.fold_panel(0, {0, -0.08, 0.74}, {0, 1, 0}, 500, fold), 320, 1e-10);
    near("the upper steel offset reaches the depth stop", fold.upper_offset, 0.08, 1e-10);
    if (!(fold.upper_offset > fold.lower_offset && fold.lower_offset > 0)) {
        throw std::runtime_error("The struck upper flange should fold farther inward than the lower flange");
    }
    const auto& deformed = rail.profile();
    if (deformed.stations.front() != pristine.stations.front() || deformed.stations.back() != pristine.stations.back() ||
        deformed.station_panel_up.size() != deformed.stations.size() || deformed.stations.size() <= pristine.stations.size()) {
        throw std::runtime_error("A local fold must keep the original ends and add sampled cross-sections");
    }
    const double delay = hit_time(0, rail) - pristine_center;
    if (!(delay > 0.02 && delay < 0.05)) throw std::runtime_error("The folded panel must delay the next local impact");
    near("the same probe hits an undamaged part at the original time", hit_time(1.55, rail), pristine_end, 1e-9);
    near("a capped crease receives no extra plastic work", rail.fold_panel(0, {0, -0.08, 0.74}, {0, 1, 0}, 500, fold), 0, 1e-12);
    near("a reverse scrape does not erase the crease", rail.fold_panel(0, {0, 0.08, 0.74}, {0, -1, 0}, 500, fold), 0, 1e-12);
    const auto copy = rail;
    near("a restored panel preserves collision geometry", hit_time(0, copy), pristine_center + delay, 1e-12);
    std::printf("Local W-beam fold: 320 J, 80 mm upper flange, later probe delayed %.2f ms\n", delay * 1000);
}

void installation_measurements() {
    using Row = std::array<double, junction::physics_body_stride>;
    const auto strike = [&](double sign, double offset) {
        constexpr double car_mass = 1100, rail_width = 0.24, car_length = 4.2;
        const Row rail{1, 0, sign * offset, 0, 0, 0, 0, 0, 0, 8, rail_width, 0.9, 0, 0, 1, -1, 0, 0, 0};
        const Row car{1, 0, sign * (offset - 2.7), 0, sign * std::acos(-1.0) / 2, 0, sign * 8, 0, 0,
            car_length, 1.8, 1.5, 1 / car_mass, 1 / 1600.0, 0, -1, 0, 0, 0};
        std::array<double, 2 * junction::physics_body_stride> states{};
        std::copy(rail.begin(), rail.end(), states.begin());
        std::copy(car.begin(), car.end(), states.begin() + rail.size());
        junction::PhysicsWorld world;
        world.set_ids({u"rail", u"car"});
        world.sync(states.data());
        constexpr junction::CampbellMaterial material{100000, 20000, 80000};
        world.set_guardrail_material(0, material);
        world.set_guardrail_dynamics({{0, {0, 0}, sign * offset}}, {0, 1}, {85 / 8.0, 1200, 180000, true});
        const std::array<double, junction::physics_damage_input> damage{1, 0, car_mass, 1600, 1.1, 1.5, 1.5, 0.6};
        world.set_damage(1, damage.data(), damage.size());
        const double config[6]{};
        world.begin_step(0, 0, true, nullptr, 0, config);
        const auto& output = world.step_world(0.5, 0.002, false);
        for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
            const auto* row = output.data() + i;
            if (row[0] != 0 || row[16] != junction::physics_contact_guardrail || row[26] == 0) continue;
            return std::array<double, 4>{row[18], row[20], row[21], row[22]};
        }
        throw std::runtime_error("Expected a completed dynamic guardrail pulse");
    };
    constexpr double offset = 0.35;
    for (const double sign : {-1.0, 1.0}) {
        const auto regular = strike(sign, 0);
        const auto displaced = strike(sign, offset);
        if (!(regular[0] > 0 && regular[3] >= 0.24)) throw std::runtime_error("Expected a measurable lateral excursion");
        near("local peak on a previously displaced rail", displaced[0], regular[0], 1e-8);
        near("local working width on a previously displaced rail", displaced[1], regular[1], 1e-8);
        near("installation peak includes existing signed offset", displaced[2], regular[2] + offset, 1e-8);
        near("installation width includes existing signed offset", displaced[3], regular[3] + offset, 1e-8);
    }
}

void moving_contact_midpoint() {
    using Row = std::array<double, junction::physics_body_stride>;
    constexpr auto stride = junction::physics_body_stride;
    constexpr double mass = 1100, section_length = 2, mass_per_length = 250, width = 0.24;
    constexpr double lateral_speed = 4, along_speed = 40, car_width = 0.4;
    constexpr double rail_stiffness = 10000, joint = 1, contact_stiffness = 50000;
    constexpr double car_y = -(width + car_width) / 2;
    for (double dt : {0.0005, 0.00025}) {
        const Row first{1, 0, 0, 0, 0, 0, 0, 0, 0, section_length, width, 0.9, 0, 0, 1, -1, 0, 0, 0};
        auto second = first;
        second[1] = section_length;
        const Row car{1, 0, car_y, 0, 0, along_speed, lateral_speed, 0, 0,
            0.6, car_width, 1.5, 1 / mass, 0, 0, -1, 0, 0, 0};
        std::array<double, 3 * stride> states{};
        std::copy(first.begin(), first.end(), states.begin());
        std::copy(second.begin(), second.end(), states.begin() + stride);
        std::copy(car.begin(), car.end(), states.begin() + 2 * stride);
        junction::PhysicsWorld world;
        world.set_ids({u"first", u"second", u"car"});
        world.sync(states.data());
        world.set_guardrail_material(0, {18000, 5000, rail_stiffness});
        world.set_guardrail_material(1, {18000, 5000, rail_stiffness});
        world.link_guardrail_sections(0, 1, joint, 0, junction::PlaneVector{1, 0});
        world.set_guardrail_dynamics({{0, {0, 0}}, {1, {section_length, 0}}}, {0, 1},
            {mass_per_length, 0, contact_stiffness, false, false, false, true});
        const std::array<double, junction::physics_damage_input> damage{1, 0, mass, 1600, 1.1, 1.5, 1.5, 0.6};
        world.set_damage(2, damage.data(), damage.size());
        const double config[6]{};
        world.begin_step(0, 0, true, nullptr, 0, config);
        world.step_world(dt, dt, false);
        world.read(states.data());

        const double fraction = along_speed * dt / (2 * section_length);
        const double weight = fraction * fraction * (3 - 2 * fraction);
        const double first_velocity = states[6], second_velocity = states[stride + 6];
        if (!(first_velocity > 0 && second_velocity > 0)) throw std::runtime_error("Expected contact work on both supports");
        near("crossing load weight is evaluated at the midpoint", second_velocity / (first_velocity + second_velocity), weight, 3e-7);
        const double left = states[2], right = states[stride + 2];
        const double compression = states[2 * stride + 2] - car_y - ((1 - weight) * left + weight * right);
        const double speed = states[2 * stride + 6];
        const double final_energy = (mass * speed * speed + section_length * mass_per_length *
            (first_velocity * first_velocity + second_velocity * second_velocity) + rail_stiffness * (left * left + right * right) +
            joint * (left - right) * (left - right) + contact_stiffness * compression * compression) / 2;
        near("midpoint load and impulse conserve transverse energy in the undamped substep", final_energy,
            mass * lateral_speed * lateral_speed / 2, 2e-6);
    }
}

void moving_surface_witness_geometry() {
    using junction::PlaneVector;
    const std::vector<PlaneVector> outline{{0, 0}, {2, 0.4}, {2, -0.6}, {0, -1}};
    const std::vector<junction::GuardrailSurfaceStation> bent{{0, 0, 0.1}, {2, 0.4, 0.1}};
    const auto curved = junction::guardrail_surface_witness(outline, bent, {1.7, 0.3});
    if (!curved) throw std::runtime_error("Expected a witness within the bent rail");
    const double station = 1 - std::sqrt(1.0 / 3);
    near("curved rail loads the interior of a vehicle edge", curved->x, station, 1e-12);
    near("selected point lies on the vehicle edge", curved->y, 0.2 * station, 1e-12);

    const std::vector<PlaneVector> box{{0.2, 0}, {1.8, 0}, {1.8, -1}, {0.2, -1}};
    const std::vector<junction::GuardrailSurfaceStation> flat{{0, 0, 0.1}, {2, 0, 0.1}};
    const auto along_face = junction::guardrail_surface_witness(box, flat, {1.25, 0});
    if (!along_face) throw std::runtime_error("Expected contact along the parallel edge");
    near("a parallel face keeps the earlier location", along_face->x, 1.25, 1e-12);

    const std::vector<junction::GuardrailSurfaceStation> taper{{0, 0, 0.1}, {2, 0, 0.2}};
    const auto wide = junction::guardrail_surface_witness(box, taper, {0.2, 0});
    if (!wide) throw std::runtime_error("Expected contact along the wider rail");
    near("profile width contributes to the gap", wide->x, 1.8, 1e-12);

    auto beyond_end = box;
    for (auto& point : beyond_end) point.x += 3;
    if (junction::guardrail_surface_witness(beyond_end, flat, {1.25, 0})) {
        throw std::runtime_error("The beam must exert no force outside its longitudinal bounds");
    }
}

void moving_contact_on_bent_rail() {
    using Row = std::array<double, junction::physics_body_stride>;
    constexpr auto stride = junction::physics_body_stride;
    constexpr double mass = 1100, length = 2, width = 0.24, speed = 4, station = 0.75, probe_length = 0.2;
    constexpr double fraction = station / length;
    constexpr double weight = fraction * fraction * (3 - 2 * fraction);
    for (double deflection : {-0.4, 0.4}) {
        const Row first{1, 0, 0, 0, 0, 0, 0, 0, 0, length, width, 0.9, 0, 0, 1, -1, 0, 0, 0};
        auto second = first;
        second[1] = length;
        second[2] = deflection;
        const double surface = deflection * weight - width / 2;
        const Row car{1, station, surface - probe_length / 2 - 0.001, 0, std::acos(-1.0) / 2, 0, speed, 0, 0,
            probe_length, 0.004, 1.5, 1 / mass, 0, 0, -1, 0, 0, 0};
        std::array<double, 3 * stride> states{};
        std::copy(first.begin(), first.end(), states.begin());
        std::copy(second.begin(), second.end(), states.begin() + stride);
        std::copy(car.begin(), car.end(), states.begin() + 2 * stride);
        junction::PhysicsWorld world;
        world.set_ids({u"first", u"second", u"probe"});
        world.sync(states.data());
        world.set_guardrail_material(0, {18000, 5000, 10000});
        world.set_guardrail_material(1, {18000, 5000, 10000});
        world.link_guardrail_sections(0, 1, 1, 0, junction::PlaneVector{1, 0});
        world.set_guardrail_dynamics({{0, {0, 0}}, {1, {length, 0}}}, {0, 1},
            {250, 0, 50000, false, false, false, true});
        const std::array<double, junction::physics_damage_input> damage{1, 0, mass, 1600, 1.1, 1.5, 1.5, 0.6};
        world.set_damage(2, damage.data(), damage.size());
        const double config[6]{};
        world.begin_step(0, 0, true, nullptr, 0, config);
        world.step_world(0.0005, 0.0005, false);
        world.read(states.data());

        const double transverse_change = states[2 * stride + 6] - speed;
        if (world.active_campbell_bodies().size() != 3 || !(transverse_change < 0)) {
            throw std::runtime_error("The probe must be loading one compliant rail pulse");
        }
        const double slope = deflection * 6 * fraction * (1 - fraction) / length;
        near("moving rail normal uses the bent surface slope once", states[2 * stride + 5] / transverse_change, -slope, 0.001);
    }
}

void moving_contact_load() {
    using Row = std::array<double, junction::physics_body_stride>;
    constexpr double car_mass = 1100, longitudinal = 16, lateral = 4, gap_time = 0.025;
    constexpr double rail_width = 0.24, rail_length = 2, car_length = 3, car_width = 1.4;
    constexpr double start_station = -0.65, finish_time = 0.16;
    struct Result { double target_displacement, opposite_displacement; std::size_t active; };
    const auto strike = [&](double direction, bool follow) {
        const double vx = direction * longitudinal;
        const double heading = std::atan2(lateral, vx);
        const double nose_x = direction * (std::abs(std::cos(heading)) * car_length - std::sin(heading) * car_width) / 2;
        const double nose_y = (std::sin(heading) * car_length + std::abs(std::cos(heading)) * car_width) / 2;
        const Row car{1, direction * start_station - nose_x - vx * gap_time, -rail_width / 2 - nose_y - lateral * gap_time, 0, heading,
            vx, lateral, 0, 0, car_length, car_width, 1.5, 1 / car_mass, 0, 0, -1, 0, 0, 0};
        std::array<double, 4 * junction::physics_body_stride> states{};
        std::vector<junction::PhysicsWorld::GuardrailMount> mounts;
        junction::PhysicsWorld world;
        world.set_ids({u"left", u"center", u"right", u"car"});
        for (std::size_t i = 0; i < 3; ++i) {
            const double center = (static_cast<double>(i) - 1) * rail_length;
            const Row rail{1, center, 0, 0, 0, 0, 0, 0, 0, rail_length, rail_width, 0.9, 0, 0, 1, -1, 0, 0, 0};
            std::copy(rail.begin(), rail.end(), states.begin() + i * rail.size());
            mounts.push_back({i, {center, 0}});
        }
        std::copy(car.begin(), car.end(), states.begin() + 3 * car.size());
        world.sync(states.data());
        for (std::size_t i = 0; i < 3; ++i) world.set_guardrail_material(i, {18000, 5000, 10000});
        const junction::PlaneVector along{1, 0};
        world.link_guardrail_sections(0, 1, 1, 0, along);
        world.link_guardrail_sections(1, 2, 1, 0, along);
        world.set_guardrail_dynamics(std::move(mounts), {0, 1}, {250, 0, 50000, false, false, false, follow});
        const std::array<double, junction::physics_damage_input> damage{1, 0, car_mass, 1600, 1.1, 1.5, 1.5, 0.6};
        world.set_damage(3, damage.data(), damage.size());
        const double config[6]{};
        world.begin_step(0, 0, true, nullptr, 0, config);
        world.step_world(finish_time, 0.002, false);
        world.read(states.data());
        const std::size_t target = direction > 0 ? 2 : 0;
        const std::size_t opposite = 2 - target;
        return Result{states[target * car.size() + 2], states[opposite * car.size() + 2], world.active_campbell_bodies().size()};
    };
    const auto fixed = strike(1, false), right = strike(1, true), left = strike(-1, true);
    if (!(right.target_displacement > 0.015 && right.target_displacement > fixed.target_displacement + 0.01 && right.active == 4)) {
        std::fprintf(stderr, "Moving rail load after seam: fixed %.12g, moving %.12g, active %zu\n", fixed.target_displacement,
            right.target_displacement, right.active);
        throw std::runtime_error("Expected one dynamic pulse to deliver load across the seam");
    }
    near("mirrored downstream rail response", left.target_displacement, right.target_displacement, 1e-8);
    near("mirrored upstream rail response", left.opposite_displacement, right.opposite_displacement, 1e-8);
    near("mirrored contact remains active", left.active, right.active, 0);
}

void moving_contact_termination() {
    using Row = std::array<double, junction::physics_body_stride>;
    using Termination = junction::GuardrailTermination;
    constexpr double car_mass = 1100, car_length = 3, car_width = 1.4, lateral = 4, gap_time = 0.025;
    constexpr double rail_length = 6, rail_width = 0.24, near_end = 2.5;
    const auto strike = [](Termination expected, bool failed_post = false) {
        const bool edge = expected == Termination::rail_end;
        const bool detached = expected == Termination::support_failure;
        const double vx = edge ? 16.0 : 0;
        const double heading = std::atan2(lateral, vx);
        const double nose_x = (std::cos(heading) * car_length - std::sin(heading) * car_width) / 2;
        const double nose_y = (std::sin(heading) * car_length + std::cos(heading) * car_width) / 2;
        const Row rail{1, 0, 0, 0, 0, 0, 0, 0, 0, rail_length, rail_width, 0.9, 0, 0, 1, -1, 0, 0, 0};
        const Row car{1, edge ? near_end - nose_x - vx * gap_time : 0, -rail_width / 2 - nose_y - lateral * gap_time, 0, heading,
            vx, lateral, 0, 0, car_length, car_width, 1.5, 1 / car_mass, 0, 0, -1, 0, 0, 0};
        std::array<double, 2 * junction::physics_body_stride> states{};
        std::copy(rail.begin(), rail.end(), states.begin());
        std::copy(car.begin(), car.end(), states.begin() + rail.size());
        junction::PhysicsWorld world;
        world.set_ids({u"rail", u"car"});
        world.sync(states.data());
        world.set_guardrail_material(0, {18000, 5000, 10000});
        world.set_guardrail_dynamics({{0, {0, 0}}}, {0, 1}, {80, 0, 50000, false, detached, false, true});
        if (failed_post || detached) world.set_guardrail_post(0, {60000, 800}, {0, 0});
        const std::array<double, junction::physics_damage_input> damage{1, 0, car_mass, 1600, 1.1, 1.5, 1.5, 0.6};
        world.set_damage(1, damage.data(), damage.size());
        const double config[6]{};
        world.begin_step(0, 0, true, nullptr, 0, config);
        const auto& output = world.step_world(0.4, 0.002, false);
        near("post failure event count", world.guardrail_post_failures().size(), failed_post || detached ? 1 : 0, 0);
        near("weak post detaches the section when enabled", world.guardrail_releases().size(), detached ? 1 : 0, 0);
        for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
            const auto* row = output.data() + i;
            if (row[0] != 0 || row[26] == 0 ||
                (row[16] != junction::physics_contact_guardrail && row[16] != junction::physics_contact_guardrail_interrupted)) continue;
            near("dynamic rail end reason", row[23], static_cast<double>(expected), 0);
            if (expected == Termination::unloaded) near("no spring energy lost on natural unloading", row[19], 0, 0);
            else if (!(row[19] > 0 && row[13] >= row[19])) throw std::runtime_error("Expected accounted spring energy on abrupt release");
            if (failed_post && !(row[3] - world.guardrail_post_failures().front().time > 0.02)) {
                throw std::runtime_error("The contact must continue on an attached section after its post fails");
            }
            if (edge) near("moving rail pulse ends when the car witness passes the rail end", row[3], gap_time + (rail_length / 2 - near_end) / vx, 2.5e-5);
            return;
        }
        throw std::runtime_error("Expected a moving-load termination event");
    };
    strike(Termination::unloaded);
    strike(Termination::unloaded, true);
    strike(Termination::support_failure);
    strike(Termination::rail_end);
}

void moving_contact_after_joint_failure(bool loaded_joint) {
    using Row = std::array<double, junction::physics_body_stride>;
    constexpr double length = 2, width = 0.24, mass = 1100;
    junction::PhysicsWorld world;
    world.set_ids({u"struck", u"middle", u"end", u"car"});
    std::array<double, 4 * junction::physics_body_stride> states{};
    std::vector<junction::PhysicsWorld::GuardrailMount> mounts;
    for (std::size_t i = 0; i < 3; ++i) {
        const double x = static_cast<double>(i) * length;
        const Row rail{1, x, 0, 0, 0, 0, 0, 0, 0, length, width, 0.9, 0, 0, 1, -1, 0, 0, 0};
        std::copy(rail.begin(), rail.end(), states.begin() + i * rail.size());
        mounts.push_back({i, {x, 0}});
    }
    // The front edge should meet one section. A simultaneous contact on both sides of the seam starts a rigid group.
    const Row car{1, loaded_joint ? 0.72 : -0.73, -width / 2 - 1.7, 0, std::acos(-1.0) / 2, 0, 5, 0, 0,
        3.2, 0.45, 1.5, 1 / mass, 0, 0, -1, 0, 0, 0};
    std::copy(car.begin(), car.end(), states.begin() + 3 * car.size());
    world.sync(states.data());
    for (std::size_t i = 0; i < 3; ++i) world.set_guardrail_material(i, {18000, 5000, 10000});
    const junction::PlaneVector along{1, 0};
    world.link_guardrail_sections(0, 1, 50000, loaded_joint ? 0.1 : 0, along);
    world.link_guardrail_sections(1, 2, 50000, loaded_joint ? 0 : 0.1, along);
    world.set_guardrail_dynamics(std::move(mounts), {0, 1}, {250, 0, 50000, false, false, false, true});
    const std::array<double, junction::physics_damage_input> damage{1, 0, mass, 1600, 1.1, 1.5, 1.5, 0.6};
    world.set_damage(3, damage.data(), damage.size());
    const double config[6]{};
    world.begin_step(0, 0, true, nullptr, 0, config);
    const auto& output = world.step_world(0.65, 0.002, false);
    near(loaded_joint ? "loaded weak joint failed once" : "remote weak joint failed once", world.guardrail_joint_failures().size(), 1, 0);
    const auto& failure = world.guardrail_joint_failures().front();
    const std::size_t broken_joint = loaded_joint ? 0 : 1;
    if (failure.sections != std::array<std::size_t, 2>{broken_joint, broken_joint + 1}) {
        throw std::runtime_error("Expected the weak joint to fail");
    }
    for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
        const auto* row = output.data() + i;
        if (row[0] != 0 || row[26] == 0) continue;
        if (loaded_joint) {
            near("loaded joint break interrupts the load", row[16], junction::physics_contact_guardrail_interrupted, 0);
            near("loaded joint failure terminates the pulse", row[23], static_cast<double>(junction::GuardrailTermination::support_failure), 0);
            near("pulse ends at the loaded joint failure", row[3], failure.time, 1e-12);
            if (!(row[19] > 0 && row[13] >= row[19])) throw std::runtime_error("Expected loaded joint spring loss to be accounted for");
            return;
        }
        near("remote break does not interrupt the load", row[16], junction::physics_contact_guardrail, 0);
        near("moving contact unloads after remote break", row[23], static_cast<double>(junction::GuardrailTermination::unloaded), 0);
        near("remote break does not discard the contact spring energy", row[19], 0, 0);
        if (row[3] - failure.time > 0.02) return;
        throw std::runtime_error("The pulse ended too early after the remote joint broke");
    }
    throw std::runtime_error("Expected the moving contact to finish after the joint failed");
}

void direct_post_contact(bool failed, double stump, double front_extension = 0, double rear_extension = 0,
    bool reverse = false, bool connector = false, double post_preload = 0, bool curved = false, bool curve_fractures = true) {
    using Row = std::array<double, junction::physics_body_stride>;
    constexpr double mass = 1200, inertia = 1600, speed = 10, track = 1.5;
    const Row rail{1, 0, connector ? 4.05 : 4.0 + post_preload, 0.5, 0, 0, 0, 0, 0, 2, 0.24, 0.28, 0, 0, 1, -1, 0, 0, 0};
    const Row car{1, reverse ? 4.0 : -4.0, 0, 0, 0, reverse ? -speed : speed, 0, 0, 0, 4, 1.8, 1.5,
        1 / mass, 1 / inertia, 0, -1, 0, 0, 0};
    const double post_y = failed ? 0 : -track / 2;
    junction::GuardrailPostSpec post{50000, 4000,
        junction::GuardrailPostSpec::Geometry{0.2, 0.2, 0.8, post_y - 4, -0.5, stump},
        connector ? std::optional{2000.0} : std::nullopt};
    const double peak = curved ? 0.06 : 0;
    if (curved) {
        post.force_displacement_curve = junction::GuardrailPostCurve{{{0, 0}, {0.02, 1000}, {0.04, 7000}, {0.08, 4000}, {0.16, 0}}};
        post.stiffness = 300000;
        post.failure_force = 7000;
        post.curve_end_fractures = curve_fractures;
    }
    junction::PhysicsWorld world;
    world.set_ids({u"rail", u"car"});
    std::array<double, 2 * junction::physics_body_stride> rows{};
    std::copy(rail.begin(), rail.end(), rows.begin());
    std::copy(car.begin(), car.end(), rows.begin() + rail.size());
    world.sync(rows.data());
    std::array<double, 2 * junction::vehicle_input_stride> vehicles{};
    auto* car_input = vehicles.data() + junction::vehicle_input_stride;
    const std::array<double, 7> spec{1, mass, inertia, 1, 1, 2, track};
    std::copy(spec.begin(), spec.end(), car_input);
    world.sync_vehicles(vehicles.data());
    world.set_guardrail_post(0, post, {0, 4}, 0.5, 0, failed, false, false, peak);
    if (connector) {
        world.set_guardrail_material(0, {18000, 30000, 80000});
        junction::GuardrailDynamicsSpec dynamics{20, 750, 180000};
        dynamics.release_isolated_sections = true;
        world.set_guardrail_dynamics({{0, {0, 4}}}, {0, 1}, dynamics);
    }
    world.set_guardrail_vehicle_geometry(1, {0.6, 0.2, 1.1, 0.25, front_extension, rear_extension});
    std::array<double, 6> config{};
    world.begin_step(0, 0, true, nullptr, 0, config.data());
    const auto& output = world.step_world(0.34, 0.0005, false);
    unsigned contacts = 0;
    for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
        const auto* row = output.data() + i;
        if (row[0] != 0 || row[16] != junction::physics_contact_guardrail_post) continue;
        ++contacts;
        if (!curve_fractures && contacts > 1) continue;
        near("independent post feature", row[17], failed ? 4 : 1, 0);
        const double chassis_time = 0.29 - (reverse ? rear_extension : front_extension) / speed;
        near("post time of impact", row[3], failed ? chassis_time : 0.26, 1e-6);
        near("post anchor offset", row[5], post_y, 1e-6);
        if (failed) {
            near("centered stump stops the chassis", row[10], mass * speed, 1e-6);
            near("stump work matches lost motion", row[13], 0.5 * mass * speed * speed, 1e-6);
        } else {
            const double effective = 1 / (1 / mass + post_y * post_y / inertia);
            const double work = !curve_fractures ? 0.5 * effective * speed * speed :
                curved ? 295 : 160 - 25000 * post_preload * post_preload;
            const double impulse = effective * (speed - std::sqrt(speed * speed - 2 * work / effective));
            near("off-center post fracture impulse", row[10], impulse, 1e-6);
            near("direct post fracture work", row[13], work, 1e-8);
        }
    }
    if (curve_fractures) near("no contact below the chassis", contacts, failed && stump < 0.25 ? 0 : 1, 0);
    else if (contacts == 0) throw std::runtime_error("An intact post must still take a direct strike");
    const auto& failures = world.guardrail_post_failures();
    near("post failure event count", failures.size(), connector ? 2 : failed || !curve_fractures ? 0 : 1, 0);
    if (connector) {
        if (!failures.front().connector || failures.back().connector || world.guardrail_releases().size() != 1) {
            throw std::runtime_error("Rail attachment must release before the wheel fractures the upright post");
        }
        near("detached rail and connector release at the same time", failures.front().time, world.guardrail_releases().front().time, 0);
        near("wheel fractures the post at contact", failures.back().time, 0.26, 1e-6);
    }
    if (curved && !curve_fractures) near("rigid upright contact preserves post loading history", world.guardrail_post_peak_deflection(0), peak, 1e-12);
    if (!failed && curve_fractures) {
        near("post fracture reported at wheel height", failures.back().position[2], 0.3, 1e-6);
        near("direct fracture releases only the preexisting elastic energy", failures.back().stored_energy,
            curved ? 125.0 / 12.0 : 25000 * post_preload * post_preload, 1e-8);
        if (curved) near("direct curved post fracture reaches its terminal history", world.guardrail_post_peak_deflection(0), 0.16, 1e-12);
        world.read(rows.data());
        if (!(rows[rail.size() + 8] < 0)) throw std::runtime_error("Off-center post strike must turn the vehicle");
    }
}

void rail_load_fractures_post_before_connector() {
    using Row = std::array<double, junction::physics_body_stride>;
    constexpr double intact = 50000, residual = 30000;
    constexpr double fracture = 2500, connector = 3000;
    constexpr double mass_per_length = 20;
    Row row{1, 0, 0.04, 0.5, 0, 0, 10, 0, 0, 2, 0.24, 0.28, 0, 0, 1, -1, 0, 0, 0};
    junction::PhysicsWorld world;
    world.set_ids({u"rail"});
    world.sync(row.data());
    world.set_guardrail_post(0, {intact, fracture, std::nullopt, connector, residual}, {0, 0}, 0.5);
    world.set_guardrail_material(0, {18000, 10000, 10000});
    junction::GuardrailDynamicsSpec dynamics{mass_per_length, 0, 180000};
    dynamics.release_isolated_sections = true;
    world.set_guardrail_dynamics({{0, {0, 0}}}, {0, 1}, dynamics);

    std::array<double, 6> config{};
    world.begin_step(0, 0, true, nullptr, 0, config.data());
    world.step_world(0.02, 0.0005, false);
    const auto& failures = world.guardrail_post_failures();
    if (failures.size() != 2 || failures.front().connector || !failures.back().connector ||
        !(failures.front().time < failures.back().time) || world.guardrail_releases().size() != 1) {
        throw std::runtime_error("A fractured post must retain support until its independent connector reaches the force limit");
    }
    const auto& broken = failures.front();
    const auto& detached = failures.back();
    if (broken.force < fracture || detached.force < connector) {
        throw std::runtime_error("Post fracture and connector release require their respective force thresholds");
    }
    near("intact post develops the fracture load", broken.force, intact * broken.deflection, 1e-9);
    near("fracture releases only the removed spring energy", broken.stored_energy,
        0.5 * (intact - residual) * broken.deflection * broken.deflection, 1e-9);
    near("residual timber develops the connector load", detached.force, residual * detached.deflection, 1e-9);
    near("connector releases the residual spring energy", detached.stored_energy,
        0.5 * residual * detached.deflection * detached.deflection, 1e-9);
    near("rigid rail releases when the connector detaches", world.guardrail_releases().front().time, detached.time, 0);
    const double initial_energy = 0.5 * mass_per_length * row[9] * row[6] * row[6] +
        0.5 * (intact + 10000) * row[2] * row[2];
    const auto& released = world.guardrail_releases().front();
    const double final_energy = 0.5 * mass_per_length * row[9] * released.velocity[1] * released.velocity[1] +
        broken.stored_energy + detached.stored_energy + released.support_energy;
    near("fracture, connector and rail release close the energy balance", final_energy, initial_energy, 1e-8);
}

void sprung_post_contact(bool enabled) {
    using Row = std::array<double, junction::physics_body_stride>;
    constexpr Row rail{1, 0, 4, 0.5, 0, 0, 0, 0, 0, 2, 0.24, 0.28, 0, 0, 1, -1, 0, 0, 0};
    constexpr Row car{1, 0, 0, 0, 0, 0, 0, 0, 0, 4, 1.8, 1.5, 1 / 1200.0, 1 / 1600.0, 0, -1, 0, 0, 0};
    constexpr double cg_height = 0.7, clearance = 0.4, stump_height = 0.3, half_width = 0.65;
    constexpr double roll_inertia = 1000, rate = 2;
    const junction::GuardrailPostSpec post{50000, 4000,
        junction::GuardrailPostSpec::Geometry{0.2, 0.2, 0.8, -4.55, -0.5, stump_height}};
    junction::PhysicsWorld world;
    world.set_ids({u"rail", u"car"});
    std::array<double, 2 * junction::physics_body_stride> states{};
    std::copy(rail.begin(), rail.end(), states.begin());
    std::copy(car.begin(), car.end(), states.begin() + rail.size());
    world.sync(states.data());
    std::array<double, 2 * junction::vehicle_input_stride> vehicles{};
    auto* input = vehicles.data() + junction::vehicle_input_stride;
    const std::array<double, 8> spec{1, 1200, 1600, 1, 1, 2, 1.5, cg_height};
    std::copy(spec.begin(), spec.end(), input);
    input[21] = 1000;
    input[24] = roll_inertia;
    input[31] = rate;
    world.sync_vehicles(vehicles.data());
    world.set_guardrail_post(0, post, {0, 4}, 0.5, 0, true);
    world.set_guardrail_vehicle_geometry(1, {0.6, 0.2, 2 * half_width, clearance, 0, 0, enabled});
    std::array<double, 6> config{};
    world.begin_step(0, 0, true, nullptr, 0, config.data());
    const double angle = std::atan2(half_width, cg_height - clearance) -
        std::acos((cg_height - stump_height) / std::hypot(half_width, cg_height - clearance));
    const auto& output = world.step_world(0.10, 0.0005, false);
    for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
        const auto* row = output.data() + i;
        if (row[0] != 0 || row[16] != junction::physics_contact_guardrail_post) continue;
        if (!enabled) throw std::runtime_error("The upright chassis has clearance over the stump");
        near("roll closes the chassis clearance", row[3], angle / rate, 5e-6);
        near("first corner reaches the stump top", row[6], stump_height, 1e-5);
        near("stump applies an upward normal", row[26], 1, 1e-6);
        near("stump absorbs the closing roll energy", row[13], 0.5 * roll_inertia * rate * rate, 1e-5);
        std::array<double, 2 * junction::vehicle_output_stride> solved{};
        world.read_vehicles(solved.data());
        near("spatial stump impulse stops the closing roll", solved[junction::vehicle_output_stride + 7], 0, 1e-6);
        return;
    }
    if (enabled) throw std::runtime_error("A rolling chassis must collide with the stump");
}

void guardrail_wheel_bearing_separation(bool bearing_first) {
    using Row = std::array<double, junction::physics_body_stride>;
    constexpr double mass = 1200, inertia = 1600, wheel_mass = 24, speed = 10, track = 1.5;
    constexpr double post_work = 160, wheel_work = 80;
    constexpr Row rail{1, 0, 4, 0.5, 0, 0, 0, 0, 0, 2, 0.24, 0.28, 0, 0, 1, -1, 0, 0, 0};
    constexpr Row car{1, -4, 0, 0, 0, speed, 0, 0, 0, 4, 1.8, 1.5, 1 / mass, 1 / inertia, 0, -1, 0, 0, 0};
    constexpr double post_y = -track / 2;
    junction::PhysicsWorld world;
    world.set_ids({u"rail", u"car"});
    std::array<double, 3 * junction::physics_body_stride> states{};
    std::copy(rail.begin(), rail.end(), states.begin());
    std::copy(car.begin(), car.end(), states.begin() + rail.size());
    world.sync(states.data());
    std::array<double, 2 * junction::vehicle_input_stride> vehicles{};
    const std::array<double, 7> spec{1, mass, inertia, 1, 1, 2, track};
    std::copy(spec.begin(), spec.end(), vehicles.begin() + junction::vehicle_input_stride);
    world.sync_vehicles(vehicles.data());
    world.set_guardrail_post(0, {50000, 4000,
        junction::GuardrailPostSpec::Geometry{0.2, 0.2, 0.8, post_y - 4, -0.5, 0}}, {0, 4}, 0.5);
    junction::GuardrailVehicleGeometry geometry{0.6, 0.2, 0, 0};
    geometry.wheel_assembly = junction::GuardrailVehicleGeometry::WheelAssembly{
        wheel_mass, bearing_first ? wheel_work : 2 * post_work};
    world.set_guardrail_vehicle_geometry(1, geometry);

    std::array<double, 6> config{};
    world.begin_step(0, 0, true, nullptr, 0, config.data());
    const auto& output = world.step_world(0.260001, 0.0005, false);
    const double* strike = nullptr;
    const double* loose_strike = nullptr;
    double release_time = 0;
    unsigned detachments = 0;
    for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
        const auto* row = output.data() + i;
        if (row[0] == 0 && row[16] == junction::physics_contact_guardrail_post) {
            if (row[17] == 1) strike = row;
            if (row[17] == 5) loose_strike = row;
        }
        if (row[0] == 3) {
            release_time = row[3];
            near("loose component is the front right wheel", row[4], 1, 0);
            near("release carries the configured assembly mass", row[5], wheel_mass, 0);
            ++detachments;
        }
    }
    if (!strike) throw std::runtime_error("Expected a wheel strike before the separation check");
    near("wheel strike time", strike[3], 0.26, 1e-6);
    near("weaker component sets collision work", strike[13], bearing_first ? wheel_work : post_work, 1e-8);
    near("bearing releases at most one assembly", detachments, bearing_first ? 1 : 0, 0);
    near("timber fracture has a single event", world.guardrail_post_failures().size(), 1, 0);
    near("body count includes the new assembly", world.size(), bearing_first ? 3 : 2, 0);
    if (!bearing_first) return;
    if (!loose_strike || !(release_time <= loose_strike[3])) {
        throw std::runtime_error("The released wheel must engage the post as a separate body");
    }
    near("the loose wheel performs the subsequent timber fracture work", loose_strike[13], post_work, 1e-8);

    world.read(states.data());
    const auto* remainder = states.data() + junction::physics_body_stride;
    const auto* wheel = remainder + junction::physics_body_stride;
    const double rem_mass = 1 / remainder[12];
    near("parent and wheel preserve total mass", rem_mass + 1 / wheel[12], mass, 1e-10);
    const double px = remainder[5] * rem_mass + wheel[5] * wheel_mass;
    const double py = remainder[6] * rem_mass + wheel[6] * wheel_mass;
    near("wheel split preserves longitudinal momentum after both external impulses",
        px, mass * speed + strike[10] * strike[7] + loose_strike[10] * loose_strike[7], 1e-8);
    near("wheel split preserves lateral momentum after both external impulses",
        py, strike[10] * strike[8] + loose_strike[10] * loose_strike[8], 1e-8);
    const auto angular = [](const double* b) {
        return b[8] / b[13] + (b[1] * b[6] - b[2] * b[5]) / b[12];
    };
    const auto angular_impulse = [](const double* row) { return (row[4] * row[8] - row[5] * row[7]) * row[10]; };
    near("wheel split preserves angular momentum after both external impulses", angular(remainder) + angular(wheel),
        angular_impulse(strike) + angular_impulse(loose_strike), 1e-8);
    const double weighted_center = (rem_mass * remainder[1] + wheel_mass * wheel[1]) / mass;
    near("wheel split leaves the combined center of mass continuous", weighted_center, -4 + strike[3] * speed, 2e-5);
    near("loose wheel starts at the original axle", wheel[1], -4 + strike[3] * speed + 1, 2e-5);
}

void loose_wheel_impulse_keeps_active_rail_pulse() {
    using Row = std::array<double, junction::physics_body_stride>;
    constexpr Row rail{1, 0, 0, 0.4, 0, 0, 0, 0, 0, 8, 0.2, 0.28, 0, 0, 1, -1, 0, 0, 0};
    constexpr Row car{1, 0, -1.02, 0, 0, 0, 8, 0, 0, 4, 1.8, 1.5, 1 / 1200.0, 1 / 1600.0, 0, -1, 0, 0, 0};
    constexpr Row wheel{1, 3, 0.33, 0, 0, 0, -4, 0, 0, 0.6, 0.2, 0.6, 1 / 24.0, 1 / 0.5, 0, -1, 1, 0, 0};
    junction::PhysicsWorld world;
    world.set_ids({u"rail", u"car", u"wheel"});
    std::array<double, 3 * junction::physics_body_stride> states{};
    std::copy(rail.begin(), rail.end(), states.begin());
    std::copy(car.begin(), car.end(), states.begin() + rail.size());
    std::copy(wheel.begin(), wheel.end(), states.begin() + 2 * rail.size());
    world.sync(states.data());
    world.set_guardrail_material(0, {18000, 30000, 80000});
    world.set_guardrail_dynamics({{0, {0, 0}}}, {0, 1}, {20, 750, 180000});
    world.set_guardrail_loose_wheel(2);
    const std::array<double, junction::physics_damage_input> damage{1, 0, 1200, 1600, 1, 1, 1.5, 0.6};
    world.set_damage(1, damage.data(), damage.size());

    std::array<double, 6> config{};
    world.begin_step(0, 0, true, nullptr, 0, config.data());
    world.step_world(0.005, 0.0005, false);
    near("the car starts a rail pulse before the wheel impact", world.active_campbell_bodies().size(), 2, 0);
    for (int i = 0; i < 45; ++i) {
        const auto& output = world.step_world(0.001, 0.0005, false);
        for (std::size_t offset = 5; offset + junction::physics_contact_stride <= output.size();
            offset += junction::physics_contact_stride) {
            const auto* row = output.data() + offset;
            if (row[0] != 0 || row[16] != junction::physics_contact_wheel_guardrail_beam || row[10] <= 0) continue;
            near("an independent wheel impulse preserves the car's rail pulse", world.active_campbell_bodies().size(), 2, 0);
            return;
        }
    }
    throw std::runtime_error("Expected the loose wheel to apply an impulse to the guided rail");
}

void detached_wheel_flight_and_steel_contact() {
    using namespace junction;
    constexpr double diameter = 0.60, width = 0.20, mass = 24, inertia = 0.62, spin_inertia = 1.2;
    constexpr double speed = 6, angular_rate = 20, vertical = 0.8, gravity = 9.81;
    ReleasedWheel airborne({0, 0, 0.75}, {speed, 0, vertical}, 0, {0.4, angular_rate}, 0,
        diameter, width, mass, inertia, spin_inertia, 0, 0.55, 0.025, 0);
    near("the airborne assembly keeps its launch spin energy", airborne.motion.kinetic_energy(),
        0.5 * (mass * (speed * speed + vertical * vertical) + spin_inertia * angular_rate * angular_rate), 1e-9);
    airborne.motion.advance(0.07);
    near("detached wheel vertical flight follows gravity", airborne.motion.center()[2],
        0.75 + vertical * 0.07 - 0.5 * gravity * 0.07 * 0.07, 1e-11);
    near("gravity does not change the free axle spin", airborne.motion.angular_velocity()[1], angular_rate, 1e-10);
    near("ground impulse is zero while the tyre is airborne", airborne.motion.ground_impulse(), 0, 0);
    airborne.motion.advance(0.53);
    if (!(airborne.motion.ground_impulse() > 0 && airborne.envelope().z >= -0.004)) {
        throw std::runtime_error("Detached cylinder must land on its sampled tread");
    }

    constexpr double quarter_turn = 1.5707963267948966;
    constexpr std::size_t stride = physics_body_stride;
    std::array<double, 2 * stride> rows{
        1, 0, 0, 0, quarter_turn, 0, 0, 0, 0, 8, 0.24, 0.18, 0, 0, 1, -1, 0, 0.22, 0,
        1, -0.63, 0, 0.10, 0, speed, 0, 0, 0, diameter, width, diameter,
        1 / mass, 1 / inertia, 0, -1, 1, 0.22, 0,
    };
    PhysicsWorld world;
    world.set_ids({u"rail", u"wheel"});
    world.sync(rows.data());
    world.set_guardrail_material(0, {18000, 30000, 80000});
    world.set_guardrail_dynamics({{0, {0, 0}}}, {1, 0}, {35, 750, 180000});
    world.restore_released_wheel(1, ReleasedWheel({-0.63, 0, 0.40}, {speed, 0, 0}, 0, {0, angular_rate}, 0,
        diameter, width, mass, inertia, spin_inertia, 0, 0.55, 0.025, 0));
    const double settings[6]{};
    world.begin_step(0, 0.22, true, nullptr, 0, settings);
    const auto& output = world.step_world(0.075, 0.0005, false);
    bool struck = false;
    for (std::size_t i = 5; i + physics_contact_stride <= output.size(); i += physics_contact_stride) {
        const auto* hit = output.data() + i;
        if (hit[0] != 0 || hit[16] != physics_contact_supported_guardrail_beam) continue;
        near("wheel beam event identifies a detached assembly", hit[17], 5, 0);
        near("detached cylinder collision carries a spatial normal", hit[27], 1, 0);
        struck |= hit[26] > 0.1 && hit[10] > 0;
    }
    const auto* wheel = world.released_wheel(1);
    const auto rail = world.guardrail_velocity(0);
    if (!struck || !wheel || !rail || !(rail->x > 0 && wheel->motion.velocity()[2] > 0)) {
        throw std::runtime_error("The supported steel must deflect and push up the detached wheel");
    }

    PhysicsWorld obstacles;
    obstacles.set_ids({u"low", u"tall", u"wheel"});
    const std::array<double, 3 * stride> parts{
        1, 0.48, 0, 0, 0, 0, 0, 0, 0, 0.20, 0.64, 0.14, 0, 0, 1, -1, 0, 0, 0,
        1, 1.30, 0, 0, 0, 0, 0, 0, 0, 0.30, 0.64, 0.66, 0, 0, 1, -1, 0, 0, 0,
        1, 0, 0, 0.40, 0, speed, 0, 0, 0, diameter, width, diameter, 1 / mass, 1 / inertia, 0, -1, 1, 0.22, 0,
    };
    obstacles.sync(parts.data());
    obstacles.restore_released_wheel(2, ReleasedWheel({0, 0, 0.70}, {speed, 0, 0}, 0, {0, angular_rate}, 0,
        diameter, width, mass, inertia, spin_inertia, 0, 0.55, 0.025, 0));
    obstacles.begin_step(0, 0, true, nullptr, 0, settings);
    const auto& contacts = obstacles.step_world(0.22, 0.0005, false);
    bool tall_hit = false;
    for (std::size_t i = 5; i + physics_contact_stride <= contacts.size(); i += physics_contact_stride) {
        const auto* hit = contacts.data() + i;
        if (hit[0] != 0) continue;
        if (hit[1] == 0 || hit[2] == 0) throw std::runtime_error("An airborne wheel must clear the low obstacle");
        tall_hit |= hit[1] == 1 && hit[2] == 2 && hit[16] == physics_contact_spatial_box && hit[10] > 0;
    }
    if (!tall_hit) throw std::runtime_error("The higher obstacle must receive a spatial tyre impulse");
    std::puts("Detached wheel: spin, ballistic flight, tread landing, guided steel and height-selective obstacle impulses verified");
}

void detached_wheel_lane_road() {
    using namespace junction;
    constexpr double diameter = 0.60, width = 0.20, mass = 24, inertia = 0.62, spin_inertia = 1.2;
    constexpr double gravity = 9.81, grade = -0.10;
    ReleasedWheel falling({0, 0, 0.45}, {3, 0, -0.2}, 0, {}, 0,
        diameter, width, mass, inertia, spin_inertia, 0, 0, 0, 0);
    falling.motion.set_road_strip(std::make_shared<const ArticulationRoadStrip>(
        ArticulationRoadStrip{{0, 0}, {1, 0}, 0, false, {{0, 0}, {6, 6 * grade}}}));
    const double initial_gap = 0.45 - diameter / 2, gap_speed = -0.2 - grade * 3;
    const double touchdown = (gap_speed + std::sqrt(gap_speed * gap_speed + 2 * gravity * initial_gap)) / gravity;
    falling.motion.advance(touchdown - 0.001);
    near("the falling tyre receives no impulse above the ramp", falling.motion.ground_impulse(), 0, 0);
    falling.motion.advance(0.002);
    if (!falling.motion.base_ground_contact_s()) throw std::runtime_error("The tyre must land on the downward ramp");
    near("detached ramp landing time comes from the moving tyre and slope", *falling.motion.base_ground_contact_s(), touchdown, 2e-9);
    near("frictionless ramp impulse follows the surface normal", mass * (falling.motion.velocity()[0] - 3),
        -grade * falling.motion.ground_impulse() / std::hypot(grade, 1.0), 1e-8);

    constexpr double bank = 0.08;
    ReleasedWheel banked({0, 0, 0.46}, {0, 0, -0.5}, 0, {}, 0, diameter, width, mass, inertia, spin_inertia, 0, 0, 0, 0);
    banked.motion.set_road_strip(std::make_shared<const ArticulationRoadStrip>(
        ArticulationRoadStrip{{0, 0}, {1, 0}, bank, true, {{0, 0}, {6, 0}}}));
    banked.motion.advance(0.20);
    if (banked.motion.ground_impulse() <= 20) throw std::runtime_error("The falling tyre must land on the bank");
    near("the bank pushes the frictionless tyre laterally downhill", mass * banked.motion.velocity()[1],
        -bank * banked.motion.ground_impulse() / std::hypot(bank, 1.0), 1e-9);

    constexpr double rise = 0.17, speed = 3;
    const auto run = [&](bool descending) {
        const double x = descending ? 0.36 : -0.60;
        const double z = descending ? rise : 0;
        const double vx = descending ? -speed : speed;
        const double yaw = descending ? std::acos(-1.0) : 0;
        const std::array<double, physics_body_stride> row{
            1, x, 0, z, yaw, vx, 0, 0, 0, diameter, width, diameter,
            1 / mass, 1 / inertia, 0, -1, 1, 0, 0,
        };
        PhysicsWorld world;
        world.set_ids({u"wheel"});
        world.sync(row.data());
        ReleasedWheel wheel({x, 0, z + diameter / 2}, {vx, 0, 0}, yaw, {0, speed / (diameter / 2)}, 0,
            diameter, width, mass, inertia, spin_inertia, z, 0, 0, 0);
        wheel.motion.set_road_strip(std::make_shared<const ArticulationRoadStrip>(
            ArticulationRoadStrip{{0, 0}, {1, 0}, 0, false, {{-6, 0}, {0, 0}, {0, rise}, {6, rise}}, 1.8}));
        world.restore_released_wheel(0, wheel);
        const double settings[6]{};
        world.begin_step(0, 0.22, true, nullptr, 0, settings);
        world.step_world(descending ? 0.5 : 0.15, 0.0005, false);
        std::vector<PhysicsWorld::RoadImpact> impacts = world.road_impacts();
        return std::pair{*world.released_wheel(0), std::move(impacts)};
    };
    const auto [climbing, wall] = run(false);
    if (wall.empty() || !wall.front().step_face || wall.front().normal_impulse < 10 || climbing.motion.velocity()[0] >= speed - 0.5) {
        throw std::runtime_error("The detached tyre must strike the riser and lose forward speed");
    }
    if (wall.front().normal[0] > -0.5 || wall.front().normal[2] <= 0) {
        throw std::runtime_error("The exposed upper edge of the riser must resist and lift the rounded tread");
    }
    near("the riser contact lies on the surveyed edge", wall.front().point[0], 0, 1e-12);
    const auto [dropping, downhill_wall] = run(true);
    if (!downhill_wall.empty() || dropping.motion.center()[0] > -0.7 || dropping.motion.center()[2] > 0.315) {
        throw std::runtime_error("The tyre must roll off the upper deck and land without striking the back of the riser");
    }
    std::puts("Detached wheel road: ballistic ramp landing, bank impulse, riser strike and downhill drop verified");
}

void detached_wheel_road_surface() {
    using namespace junction;
    using Cut = WheelRoadSurface::Cut;
    const auto cut = [](double x, double y, double z, double slant = 0) -> Cut {
        return {{x - slant, y + 1.5, z}, {x + slant, y - 1.5, z}};
    };
    const auto road = std::make_shared<const WheelRoadSurface>(std::vector<WheelRoadSurface::Lane>{
        {0, {cut(-5, 0, 0), cut(0, 0, 0)}},
        {1, {cut(0, 0, 0), cut(4, 0, 0.4, 0.75), cut(6, 2, 0.6, 1.2)}},
        {2, {cut(-5, 0, 2), cut(0, 0, 2)}},
        {3, {cut(-5, 20, 0), cut(5, 20, 0)}},
    }, -0.2);
    constexpr double mass = 24, radius = 0.30, speed = 5, gravity = 9.81;
    const auto* corner_before = road->plane_at(4 - 1e-6, 0, 1, 1);
    const auto* corner_after = road->plane_at(4 + 1e-6, 0, 1, 1);
    if (!corner_before || !corner_after) throw std::runtime_error("The two road faces must meet at the miter");
    near("the two bend planes share the miter elevation", corner_before->height(4, 0), corner_after->height(4, 0), 1e-10);
    if (std::abs(corner_after->gradient.y) < 0.01) throw std::runtime_error("The bend must change the local surface normal");
    const auto* lower = road->plane_at(-1, 0, 0.6, 2);
    const auto* upper = road->plane_at(-1, 0, 2.5, 2);
    if (!lower || !upper || road->plane_at(0, 10, 2.5, 2)) throw std::runtime_error("Road coverage and stacked decks must be finite");
    near("a wheel under an overpass sees the lower road", lower->height(-1, 0), 0, 1e-10);
    near("a wheel released on the overpass sees its top surface", upper->height(-1, 0), 2, 1e-10);

    ReleasedWheel flying({-0.5, 0, 0.55}, {speed, 0, 0}, 0, {}, 0,
        2 * radius, 0.20, mass, 0.62, 1.2, 0, 0, 0, 0);
    flying.motion.set_road_surface(road, 0);
    flying.motion.advance(0.3);
    if (!flying.motion.base_ground_contact_s()) throw std::runtime_error("The wheel must land on the next lane");
    if (*flying.motion.base_ground_contact_s() >= std::sqrt(2 * (0.55 - radius) / gravity)) {
        throw std::runtime_error("The uphill successor should meet the falling tread before the flat trajectory");
    }
    if (flying.motion.velocity()[0] >= speed - 0.07) throw std::runtime_error("The successor ramp must push back on the wheel");

    ReleasedWheel falling({0.45, 0, 2 + radius}, {1, 0, 0}, 0, {}, 0,
        2 * radius, 0.20, mass, 0.62, 1.2, 2, 0, 0, 0);
    falling.motion.set_road_surface(road, 2);
    falling.motion.advance(0.3);
    near("the overpass does not support the wheel beyond its edge", falling.motion.velocity()[2], -0.3 * gravity, 1e-10);
    near("the wheel has no deck impulse while falling", falling.motion.ground_impulse(), 0, 0);
    falling.motion.advance(0.4);
    if (!falling.motion.base_ground_contact_s() || falling.motion.center()[2] > 0.8) {
        throw std::runtime_error("The wheel that left the upper deck must land on the lower road");
    }
    ReleasedWheel offroad({0, 10, 2 + radius}, {0, 0, 0}, 0, {}, 0,
        2 * radius, 0.20, mass, 0.62, 1.2, 2, 0, 0, 0);
    offroad.motion.set_road_surface(road, 2);
    offroad.motion.advance(0.7);
    if (!offroad.motion.base_ground_contact_s()) throw std::runtime_error("The wheel outside the road must land on the terrain");
    near("the wheel lands on terrain after leaving the road", *offroad.motion.base_ground_contact_s(), std::sqrt(2 * 2.2 / gravity), 1e-9);

    ReleasedWheel fast_drop({-1, 0, 2.50}, {0, 0, -300}, 0, {}, 0,
        2 * radius, 0.20, mass, 0.62, 1.2, 2, 0, 0, 0);
    fast_drop.motion.set_road_surface(road, 2);
    fast_drop.motion.advance(0.002);
    if (!fast_drop.motion.base_ground_contact_s() || fast_drop.motion.center()[2] < 2 + radius) {
        throw std::runtime_error("A ballistic endpoint below the deck must still register its first strike above the deck");
    }
    std::puts("Wheel road surface: bend seam, adjoining lane, stacked decks and off-road landing verified");
}

void coupled_axle_suspension() {
    junction::VehicleState vehicle;
    vehicle.spec.mass = 4;
    vehicle.spec.pitch_inertia = 8;
    vehicle.spec.a = 1;
    vehicle.spec.b = 2;
    vehicle.axle_suspension = junction::VehicleAxleSuspension{1, 1, 0, 0};
    vehicle.pitch = 1.0 / 10;
    vehicle.kick_axle_suspension(1, 0);
    // The implicit system has matrix [[6, 1], [1, 13]] and right-hand side [-0.1, -0.5].
    near("pitch drives heave through unequal axle lever arms", vehicle.heave.rate, -0.8 / 77, 1e-15);
    near("heave reacts back on the pitch suspension", vehicle.pitch_rate, -2.9 / 77, 1e-15);
}

void corner_suspension_after_detachment(double side) {
    constexpr double mass = 3, pitch_inertia = 4, roll_inertia = 5, g = 9.81, dt = 0.01;
    junction::VehicleState v;
    v.spec.mass = mass;
    v.spec.pitch_inertia = pitch_inertia;
    v.spec.roll_inertia = roll_inertia;
    v.spec.a = v.spec.b = 1;
    v.spec.track = 2;
    v.axle_suspension = junction::VehicleAxleSuspension{20, 20, 10, 10};
    v.wheel_assembly_mass = 0.15;
    const unsigned lost = side > 0 ? 0 : 1;
    v.mass_center_x = -v.wheel_assembly_mass / mass;
    v.mass_center_y = side * v.mass_center_x;
    v.corners[lost].detached = true;
    if (!v.has_corner_suspension()) throw std::runtime_error("Expected corner suspension after release");

    const auto loads = v.kick_corner_suspension(dt, 0, 0);
    const auto balance = [&](const std::array<double, 4>& forces) {
        std::array<double, 3> sum{-mass * g, 0, 0};
        for (unsigned i = 0; i < forces.size(); ++i) {
            const double x_arm = v.mass_center_x - (i < 2 ? 1 : -1);
            const double y_arm = (i % 2 ? -1 : 1) - v.mass_center_y;
            sum[0] += forces[i];
            sum[1] += x_arm * forces[i];
            sum[2] += y_arm * forces[i];
        }
        return sum;
    };
    near("the detached wheel carries no load", loads[lost], 0, 0);
    const auto impulse = balance(loads);
    near("support forces explain the vertical momentum change", mass * v.heave.rate, dt * impulse[0], 1e-13);
    near("support forces explain the pitch impulse", pitch_inertia * v.pitch_rate, dt * impulse[1], 1e-13);
    near("support forces explain the roll impulse", roll_inertia * v.roll_rate, dt * impulse[2], 1e-13);
    if (!(v.heave.rate < 0 && v.pitch_rate > 0 && side * v.roll_rate < 0)) {
        throw std::runtime_error("The body should initially sink at the missing corner");
    }

    std::array<double, 4> settled{};
    for (int i = 0; i < 4000; ++i) {
        v.heave.displacement += dt * v.heave.rate;
        v.pitch += dt * v.pitch_rate;
        v.roll += dt * v.roll_rate;
        settled = v.kick_corner_suspension(dt, 0, 0);
    }
    for (const auto residual : balance(settled)) near("three wheels carry static weight and moments", residual, 0, 1e-5);

    v.heave = {2, 0};
    v.pitch = v.roll = v.pitch_rate = v.roll_rate = 0;
    for (const double load : v.kick_corner_suspension(dt, 0, 0)) near("unloaded springs cannot pull the road", load, 0, 0);
    near("airborne body accelerates under gravity", v.heave.rate, -dt * g, 1e-15);
}

void both_axles_carry_anti_roll_load() {
    using namespace junction;
    constexpr double dt = 0.0005;
    VehicleState v;
    v.spec.mass = 1200;
    v.spec.a = v.spec.b = 1.3;
    v.spec.track = 1.5;
    v.spec.pitch_inertia = 1600;
    v.spec.roll_inertia = 700;
    v.spec.roll_stiffness = 72000;
    v.spec.roll_damping = 7200;
    v.wheel_assembly_mass = 30;
    v.four_corner_road_support = true;
    v.axle_suspension = VehicleAxleSuspension{40000, 40000, 2400, 2400, 0.65};
    v.roll = 0.03;
    const auto load = v.kick_corner_suspension(dt, 0, 0);
    const double angle = v.roll + dt * v.roll_rate;
    const double track = v.spec.track;
    const double bar_k = v.spec.roll_stiffness / (track * track) - 20000;
    const double bar_c = v.spec.roll_damping / (track * track) - 1200;
    for (unsigned axle = 0; axle < 2; ++axle) {
        const double share = axle == 0 ? 0.65 : 0.35;
        const double difference = track * ((20000 + 2 * share * bar_k) * angle +
            (1200 + 2 * share * bar_c) * v.roll_rate);
        near("both mounted axles transfer their own anti-roll load", load[2 * axle + 1] - load[2 * axle], difference, 1e-9);
        near("paired tyres preserve the static load of their axle", load[2 * axle] + load[2 * axle + 1], 1200 * 9.81 / 2, 1e-9);
    }
    v.heave = {0.13, 0.1};
    v.roll = 0.24;
    v.roll_rate = 0.08;
    if (!(v.unloaded_corner_travel(0).displacement > 0 && v.unloaded_corner_travel(2).displacement > 0)) {
        throw std::runtime_error("Both unloaded tyres must rise with the rolled chassis");
    }
    near("loaded front tyre remains on the road", v.unloaded_corner_travel(1).displacement, 0, 0);
    near("loaded rear tyre remains on the road", v.unloaded_corner_travel(3).displacement, 0, 0);
}

void paired_suspension_after_detachment(double side) {
    constexpr double mass = 2320, wheel_mass = 38, dt = 0.0005;
    junction::VehicleState v;
    v.spec.mass = mass;
    v.spec.a = 1.588;
    v.spec.b = 1.981;
    v.spec.track = 1.7195;
    v.spec.pitch_inertia = 2496.46328125;
    v.spec.roll_inertia = 555.43515625;
    v.spec.roll_stiffness = 80750;
    v.spec.roll_damping = 7650;
    v.wheel_assembly_mass = wheel_mass;
    v.axle_suspension = junction::VehicleAxleSuspension{
        18460.76041268332, 18460.76041268332, 1450.4883181394036, 1450.4883181394036, 0.5};
    v.corners[side > 0 ? 1 : 0].detached = true;
    v.mass_center_x = -wheel_mass * v.spec.a / mass;
    v.mass_center_y = side * wheel_mass * v.spec.track / (2 * mass);

    std::array<double, 4> loads{};
    for (int step = 1; step <= 440; ++step) {
        const double roll_before = v.roll_rate;
        loads = v.kick_corner_suspension(dt, 0, 0);
        v.heave.displacement += dt * v.heave.rate;
        v.pitch += dt * v.pitch_rate;
        v.roll += dt * v.roll_rate;
        double moment = 0;
        for (unsigned i = 0; i < loads.size(); ++i) {
            if (!(loads[i] >= 0)) throw std::runtime_error("Coupled tyres cannot pull on the road");
            const double arm = (i % 2 ? -1 : 1) * v.spec.track / 2 - v.mass_center_y;
            moment += arm * loads[i];
        }
        near("coupled corner loads give the full roll impulse", v.spec.roll_inertia * (v.roll_rate - roll_before),
            dt * moment, 1e-11);
        if (step == 277) {
            const double degrees = 180 / std::acos(-1.0);
            near("paired rear roll matches the independent load solver", side * degrees * v.roll, 3.5751019941707676, 1e-9);
            near("paired rear heave matches the independent load solver", v.heave.displacement, -0.026357917200511828, 1e-11);
        }
    }
    near("inside rear wheel lifts with zero road load", loads[side > 0 ? 2 : 3], 0, 1e-9);
    near("outside rear wheel remains supported", loads[side > 0 ? 3 : 2], 8172.005700189975, 1e-6);

    v.heave = {2, 0};
    v.pitch = v.roll = v.pitch_rate = v.roll_rate = 0;
    for (const double load : v.kick_corner_suspension(dt, 0, 0)) near("coupled airborne axle has no road reaction", load, 0, 0);
    near("coupled suspension does not change free fall", v.heave.rate, -9.81 * dt, 1e-15);

    v.heave = {};
    v.roll = side * 0.01;
    v.axle_suspension->anti_roll_front_share.reset();
    const double uncoupled_energy = v.corner_suspension_potential();
    v.axle_suspension->anti_roll_front_share = 0.5;
    const auto& spring = *v.axle_suspension;
    const double quarter_track_squared = v.spec.track * v.spec.track / 4;
    const double rear_roll = 0.5 * (v.spec.roll_stiffness -
        (spring.front_stiffness + spring.rear_stiffness) * quarter_track_squared);
    near("paired axle potential includes the extra roll spring", v.corner_suspension_potential() - uncoupled_energy,
        0.5 * rear_roll * v.roll * v.roll, 1e-10);

    auto uncoupled = v;
    uncoupled.axle_suspension->anti_roll_front_share.reset();
    v.axle_suspension->anti_roll_front_share = 1;
    const auto front_only_loads = v.kick_corner_suspension(dt, 0, 0);
    const auto uncoupled_loads = uncoupled.kick_corner_suspension(dt, 0, 0);
    if (front_only_loads != uncoupled_loads || v.roll_rate != uncoupled.roll_rate) {
        throw std::runtime_error("An axle with a missing wheel must disconnect its anti-roll coupling");
    }
}

void heave_strikes_stump(std::optional<double> stump_failure_work = std::nullopt) {
    using Row = std::array<double, junction::physics_body_stride>;
    constexpr double mass = 1200, axle_rate = 40000, h = 0.0005;
    constexpr double clearance = 0.4, stump = 0.3;
    constexpr Row rail{1, 0, 4, 0.5, 0, 0, 0, 0, 0, 2, 0.24, 0.28, 0, 0, 1, -1, 0, 0, 0};
    constexpr Row car{1, 0, 0, 0, 0, 0, 0, 0, 0, 4, 1.8, 1.5, 1 / mass, 1 / 1600.0, 0, -1, 0, 0, 0};
    junction::PhysicsWorld world;
    world.set_ids({u"rail", u"car"});
    std::array<double, 2 * junction::physics_body_stride> states{};
    std::copy(rail.begin(), rail.end(), states.begin());
    std::copy(car.begin(), car.end(), states.begin() + rail.size());
    world.sync(states.data());
    std::array<double, 2 * junction::vehicle_input_stride> vehicles{};
    auto* input = vehicles.data() + junction::vehicle_input_stride;
    const std::array<double, 8> spec{1, mass, 1600, 1, 1, 2, 1.5, 0.7};
    std::copy(spec.begin(), spec.end(), input);
    input[21] = 1000;
    input[24] = 1000;
    world.sync_vehicles(vehicles.data());
    world.set_guardrail_post(0, {50000, 4000, junction::GuardrailPostSpec::Geometry{0.2, 0.2, 0.8, -4, -0.5, stump, stump_failure_work}},
        {0, 4}, 0.5, 0, true);
    world.set_guardrail_vehicle_geometry(1, {0.6, 0.2, 1.3, clearance, 0, 0, true,
        junction::VehicleAxleSuspension{axle_rate, axle_rate, 0, 0}});
    constexpr junction::VehicleHeave initial{-0.09, -1};
    world.restore_guardrail_heave(1, initial);

    // Symmetry keeps pitch at zero. Solve the remaining scalar backward-Euler sequence up to the contact.
    double time = 0, travel = initial.displacement, rate = initial.rate;
    while (time < 0.02) {
        rate = (mass * rate - 2 * h * axle_rate * travel) / (mass + 2 * h * h * axle_rate);
        if (travel + h * rate <= stump - clearance) break;
        time += h;
        travel += h * rate;
    }
    const double impact_time = time + (stump - clearance - travel) / rate;
    std::array<double, 6> config{};
    world.begin_step(0, 0, true, nullptr, 0, config.data());
    const auto& output = world.step_world(0.02, h, false);
    for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
        const auto* row = output.data() + i;
        if (row[0] != 0 || row[16] != junction::physics_contact_guardrail_post) continue;
        near("vertical chassis contact time", row[3], impact_time, 2e-6);
        near("stump applies upward heave impulse", row[26], 1, 1e-9);
        const double available = 0.5 * mass * rate * rate;
        if (stump_failure_work && *stump_failure_work < available) {
            const double remaining_speed = std::sqrt(2 * (available - *stump_failure_work) / mass);
            near("stump fracture impulse leaves the remaining approach motion", row[10], -mass * (rate + remaining_speed), 1e-7);
            near("stump fracture consumes configured work", row[13], *stump_failure_work, 1e-9);
            near("contact records stump failure", row[18], 1, 0);
            if (!(world.guardrail_heave(1)->rate < 0)) throw std::runtime_error("The chassis must continue through the failed stump");
            const auto& after = world.step_world(0.02, h, false);
            for (std::size_t j = 5; j + junction::physics_contact_stride <= after.size(); j += junction::physics_contact_stride) {
                const auto* contact = after.data() + j;
                if (contact[0] == 0 && contact[16] == junction::physics_contact_guardrail_post) {
                    throw std::runtime_error("The same stump cannot be hit after it fractures");
                }
            }
        } else {
            near("heave impulse stops closing translation", row[10], -mass * rate, 1e-7);
            near("stump dissipates the closing heave energy", row[13], available, 1e-7);
            near("contact retains an unfractured stump", row[18], 0, 0);
            if (!(world.guardrail_heave(1)->rate > 0)) throw std::runtime_error("Suspension must rebound after collision");
        }
        return;
    }
    throw std::runtime_error("Descending chassis must contact the stump");
}

void detached_corner_lowers_chassis_to_stump(bool detached) {
    constexpr auto stride = junction::physics_body_stride;
    constexpr double mass = 1200, axle_stiffness = 40000, wheel_mass = 40;
    constexpr std::array<double, 2 * stride> states{
        1, 0.7, 4, 0.5, 0, 0, 0, 0, 0, 2, 0.24, 0.28, 0, 0, 1, -1, 0, 0, 0,
        1, 0, 0, 0, 0, 0, 0, 0, 0, 4, 1.8, 1.5, 1 / mass, 1 / 1600.0, 0, -1, 0, 0, 0,
    };
    junction::PhysicsWorld world;
    world.set_ids({u"rail", u"car"});
    world.sync(states.data());
    std::array<double, 2 * junction::vehicle_input_stride> vehicles{};
    auto* input = vehicles.data() + junction::vehicle_input_stride;
    const std::array<double, 8> spec{1, mass, 1600, 1, 1, 2, 1.5, 0.7};
    std::copy(spec.begin(), spec.end(), input);
    input[21] = 1000;
    input[24] = 1000;
    world.sync_vehicles(vehicles.data());
    world.set_guardrail_post(0, {50000, 4000, junction::GuardrailPostSpec::Geometry{0.2, 0.2, 0.8, -4.55, -0.5, 0.399}},
        {0.7, 4}, 0.5, 0, true);
    world.set_guardrail_vehicle_geometry(1, {0.6, 0.2, 1.3, 0.4, 0, 0, true,
        junction::VehicleAxleSuspension{axle_stiffness, axle_stiffness, 0, 0},
        junction::GuardrailVehicleGeometry::WheelAssembly{wheel_mass, 80}});
    if (detached) world.restore_guardrail_wheels(1, {{-wheel_mass / mass, 0.75 * wheel_mass / mass}, 1u << 1});

    const std::array<double, 6> config{};
    world.begin_step(0, 0, true, nullptr, 0, config.data());
    const auto& output = world.step_world(0.08, 0.0005, false);
    bool hits_stump = false;
    for (std::size_t i = 5; i + junction::physics_contact_stride <= output.size(); i += junction::physics_contact_stride) {
        const auto* row = output.data() + i;
        if (row[0] == 0 && row[16] == junction::physics_contact_guardrail_post && row[26] > 0.98 && row[10] > 0) hits_stump = true;
    }
    near("only the lowered chassis contacts the stump", hits_stump, detached, 0);
}

void sloped_chassis_uses_same_vertices_on_stump_and_road() {
    constexpr std::array<double, 2> floor{0.2, 0.6};
    const auto hull = junction::make_sprung_chassis_hull(2, 2, 1.2, 1.5, floor);
    junction::SpatialContactShape chassis{{0, 0, 0, 0, 0, 0, -1, 0, 4, 1.2, 1.5, false, nullptr, 0}};
    chassis.sprung_chassis = junction::SprungChassisPose{0, 0, 0, 0, 0.7, floor[0], 0};
    chassis.front_hull = &hull;
    for (const double x : {1.0, -1.0}) {
        const junction::SpatialContactShape stump{{x, 0, 0, 0, 0, 0, 0, 0, 0.2, 0.2, 0.15, false, nullptr, 0}};
        junction::SweepResult hit;
        if (!junction::sweep_spatial_boxes(stump, chassis, 0.40, hit)) {
            throw std::runtime_error("Descending sloped chassis must strike the stump");
        }
        const double first_floor = 0.4 - 0.1 * (x + 0.1);
        near("sweep reaches the stump at the downhill edge", hit.time, first_floor - 0.15, 2e-6);
        near("inclined chassis normal", hit.normal.x, 0.1 / std::hypot(1.0, 0.1), 1e-9);
        near("inclined chassis upward normal", *hit.normal_z, 1.0 / std::hypot(1.0, 0.1), 1e-9);
    }
    chassis.sprung_chassis->heave = -0.2;
    chassis.body.yaw = std::acos(-1.0) / 2;
    std::array<junction::SweepResult, 8> hits;
    near("only the low axle end contacts the road", junction::sprung_chassis_flat_road_contacts(chassis, 0, hits), 2, 0);
    near("low support rotates with chassis yaw", hits[0].y, 2, 1e-12);
    near("paired support stays on the same axle end", hits[1].y, 2, 1e-12);
}

void sprung_chassis_lands_on_flat_road(double friction) {
    constexpr double mass = 1200, inertia = 1000, wheel_mass = 40;
    constexpr double a = 1, half_width = 0.65, cg = 0.7, clearance = 0.4, height = 1.5;
    constexpr double initial_pitch = 0.05, initial_roll = 0.2, dt = 0.0005;
    const junction::PlaneVector offset{-wheel_mass / mass, 0.75 * wheel_mass / mass};
    std::array<double, junction::physics_body_stride> state{
        1, 0, 0, 3, 0, 8, 0, 0, 0, 4, 1.8, height, 1 / mass, 1 / 1600.0, 0, -1, 0, friction, 0};
    junction::PhysicsWorld world;
    world.set_ids({u"pickup"});
    world.sync(state.data());
    std::array<double, junction::vehicle_input_stride> input{};
    const std::array<double, 8> spec{1, mass, 1600, a, 1, 2, 1.5, cg};
    std::copy(spec.begin(), spec.end(), input.begin());
    input[21] = input[24] = inertia;
    input[28] = initial_pitch;
    input[30] = initial_roll;
    world.sync_vehicles(input.data());
    world.set_guardrail_vehicle_geometry(0, {0.6, 0.2, 2 * half_width, clearance, 0, 0, true,
        junction::VehicleAxleSuspension{20000, 20000, 1000, 1000},
        junction::GuardrailVehicleGeometry::WheelAssembly{wheel_mass, 80}});
    world.restore_guardrail_wheels(0, {offset, 1u << 1});
    const auto local_height = [&](double x, double y, double z, double pitch, double roll) {
        return cg - (x - offset.x) * std::sin(pitch) + std::cos(pitch) *
            ((y - offset.y) * std::sin(roll) + (z - cg) * std::cos(roll));
    };
    const double near_ground = 0.0001 - local_height(a, -half_width, clearance, initial_pitch, initial_roll);
    world.restore_guardrail_heave(0, {near_ground, -2});

    const std::array<double, 6> config{};
    world.begin_step(0, 0, true, nullptr, 0, config.data());
    world.step_world(dt, dt, false);
    near("one corner reaches the flat road first", world.road_impacts().size(), 1, 0);
    const auto impact = world.road_impacts().front();
    near("impact is detected within the first substep", impact.time, dt, 1e-12);
    near("flat road height follows the vehicle base datum", impact.point[2], 3, 1e-12);
    near("road contact normal points upward", impact.normal[2], 1, 0);
    world.read(state.data());
    std::array<double, junction::vehicle_output_stride> output{};
    world.read_vehicles(output.data());
    if (friction == 0) {
        const double pitch_arm = impact.point[0] - state[1];
        const double roll_arm = std::cos(output[4]) * (impact.point[1] - state[2]);
        const double inverse_mass = 1 / mass + (pitch_arm * pitch_arm + roll_arm * roll_arm) / inertia;
        near("single-corner impulse includes heave, pitch and roll mobility", impact.normal_impulse,
            impact.closing / inverse_mass, 1e-7);
        near("single-corner inelastic loss", impact.energy, 0.5 * impact.closing * impact.normal_impulse, 1e-7);
        near("combined suspension and road impulse matches the analytic substep", impact.normal_impulse, 902.973201613006, 1e-6);
    } else if (!(impact.tangent_impulse > 0 && impact.tangent_impulse <= friction * impact.normal_impulse + 1e-7 &&
        state[5] < 8)) {
        throw std::runtime_error("Sliding on the chassis should dissipate longitudinal motion within the friction limit");
    }
    for (int step = 0; step < 70; ++step) {
        world.step_world(0.01, dt, false);
        world.read_vehicles(output.data());
        const double heave = world.guardrail_heave(0)->displacement;
        for (const double x : {-1.0, a}) for (const double y : {-half_width, half_width}) {
            for (const double z : {clearance, height}) {
                const double corner = heave + local_height(x, y, z, output[4], output[6]);
                if (corner < -1e-8) throw std::runtime_error("The chassis must stay above the road after repeated contacts");
            }
        }
    }
}

void mounted_wheel_road_support_history(bool compliant) {
    junction::VehicleState v;
    v.spec.mass = 850;
    v.spec.a = 1;
    v.spec.b = 1.4;
    v.spec.track = 1.35;
    v.spec.pitch_inertia = 640;
    v.spec.roll_inertia = 300;
    v.wheel_assembly_mass = 22;
    v.axle_suspension = junction::VehicleAxleSuspension{30000, 30000, 1700, 1700};
    v.unsprung_wheels.emplace();
    v.road_support_history.emplace();
    v.corners[1].detached = true;
    (*v.unsprung_wheels)[1].rate = 2.5;
    if (compliant) v.tyre_compliance = junction::VehicleTyreCompliance{190000, 1500, 0.05};
    const double unloaded = v.static_tyre_compression(0);
    const double below = compliant ? 0.003 : 0.0;
    auto& wheel = (*v.unsprung_wheels)[0];
    wheel = {unloaded - below, 1.5};
    v.advance_unsprung_wheels(0.010, 7.0);
    const auto& history = (*v.road_support_history)[0];
    if (!history.airborne || history.liftoffs != 1 || !history.first_liftoff_s) {
        throw std::runtime_error("One mounted tread leaves the flat road");
    }
    near("liftoff crosses the free-tread plane inside drift", *history.first_liftoff_s, 7.0 + below / 1.5, 1e-12);
    const double landing = 7.010 + (wheel.displacement - unloaded) / 2.5;
    wheel.rate = -2.5;
    v.advance_unsprung_wheels(0.008, 7.010);
    if (history.airborne || history.touchdowns != 1 || !history.first_touchdown_s || (*v.road_support_history)[1].liftoffs != 0) {
        throw std::runtime_error("Only the mounted tread contributes to landing history");
    }
    near("touchdown timestamp retains the exact drift crossing", *history.first_touchdown_s, landing, 1e-12);
    near("latest transition retains the landing timestamp", *history.last_transition_s, landing, 1e-12);
    v.advance_unsprung_wheels(0.0001, 7.018);
    near("resting tread does not repeat its landing", history.touchdowns, 1, 0);
}

void rail_excites_suspension(double rail_height) {
    using Row = std::array<double, junction::physics_body_stride>;
    constexpr double cg_height = 0.7;
    const Row rail{1, 0, 0, 0, 0, 0, 0, 0, 0, 4, 0.2, rail_height, 0, 0, 1, -1, 0, 0, 0};
    constexpr Row car{1, 0, -1.02, 0, 0, 0, 8, 0, 0, 4, 1.8, 1.5, 1 / 1200.0, 1 / 1600.0, 0, -1, 0, 0, 0};
    junction::PhysicsWorld world;
    world.set_ids({u"rail", u"car"});
    std::array<double, 2 * junction::physics_body_stride> states{};
    std::copy(rail.begin(), rail.end(), states.begin());
    std::copy(car.begin(), car.end(), states.begin() + rail.size());
    world.sync(states.data());
    std::array<double, 2 * junction::vehicle_input_stride> vehicles{};
    auto* input = vehicles.data() + junction::vehicle_input_stride;
    const std::array<double, 8> spec{1, 1200, 1600, 1, 1, 2, 1.5, cg_height};
    std::copy(spec.begin(), spec.end(), input);
    input[21] = 1000;
    input[24] = 1000;
    world.sync_vehicles(vehicles.data());
    world.set_guardrail_vehicle_geometry(1, {0.6, 0.2, 1.3, 0.4, 0, 0, true});
    world.set_guardrail_material(0, {18000, 30000, 80000});
    world.set_guardrail_dynamics({{0, {0, 0}}}, {0, 1}, {20, 750, 180000});
    const std::array<double, junction::physics_damage_input> damage{1, 0, 1200, 1600, 1, 1, 1.5, 0.6};
    world.set_damage(1, damage.data(), damage.size());
    std::array<double, 6> config{};
    world.begin_step(0, 0, true, nullptr, 0, config.data());
    world.step_world(0.02, 0.0005, false);
    if (world.active_campbell_bodies().empty()) throw std::runtime_error("Test requires an active rail pulse");
    world.read(states.data());
    std::array<double, 2 * junction::vehicle_output_stride> solved{};
    world.read_vehicles(solved.data());
    const double impulse = 1200 * (8 - states[rail.size() + 6]);
    const auto* output = solved.data() + junction::vehicle_output_stride;
    if (!(impulse > 0)) throw std::runtime_error("Rail pulse did not apply a measurable impulse");
    near("rail impulse and height determine angular momentum", 1000 * output[7],
        (rail_height / 2 - cg_height) * impulse, 1e-7);
    if (rail_height < cg_height && !(output[6] < 0)) throw std::runtime_error("The below-CG pulse must lower the rail side");
}

}  // namespace

int main() {
    direct_post_contact_survives_branch();
    post_rail_height_scales_connector_load();
    post_rail_height_scales_connector_load(0.60);
    tilted_post_velocity_matches_its_rigid_pose();
    strong_wood_crack_matches_bogie();
    post_curve_continues_past_measurement();
    direct_post_contact(false, 0, 0, 0, false, false, 0.05, true, false);
    post_failure_splits_world_drift();
    post_curve_energy(1);
    post_curve_energy(-1);
    free_collision(1, 0.00025);
    free_collision(-1, 0.000125);
    travelling_response(false);
    travelling_response(true);
    contact_substeps();
    contact_edge_release();
    sliding_contact(1);
    sliding_contact(-1);
    slow_slip_and_edge();
    analytic_yield(1, 2);
    analytic_yield(1, 5);
    analytic_yield(-1, 5);
    plastic_run();
    supported_joint_yield();
    supported_joint_tension();
    connected_release();
    released_guardrail_plasticity();
    free_guardrail_bending();
    free_guardrail_bending(true);
    released_guardrail_fracture();
    spatial_released_guardrail();
    released_guardrail_on_mapped_road();
    supported_beam_impulse();
    supported_beam_crossing(true);
    supported_beam_crossing(false);
    fixed_depth_guardrail_panel();
    unsprung_wheel_momentum();
    compliant_tyres_and_travel_stops();
    compliant_tread_impulse();
    rolling_wheel_impulses();
    tyres_cross_released_guardrail(0.18, true);
    tyres_cross_released_guardrail(0.5, true);
    tyres_cross_released_guardrail(0.18, false);
    tyres_cross_released_guardrail(0.18, true, true);
    spatial_connected_guardrail();
    spatial_guardrail_pin();
    spatial_guardrail_plasticity();
    guardrail_local_panel_fold();
    isolated_release_keeps_profile();
    installation_measurements();
    moving_contact_midpoint();
    moving_surface_witness_geometry();
    moving_contact_on_bent_rail();
    moving_contact_load();
    moving_contact_termination();
    moving_contact_after_joint_failure(false);
    moving_contact_after_joint_failure(true);
    direct_post_contact(false, 0);
    direct_post_contact(false, 0, 0, 0, false, false, 0.04);
    direct_post_contact(false, 0, 0, 0, false, false, 0.05, true);
    direct_post_contact(false, 0, 0, 0, false, true);
    direct_post_contact(true, 0.1);
    direct_post_contact(true, 0.4);
    direct_post_contact(true, 0.4, 0.5, 0.1);
    direct_post_contact(true, 0.4, 0.1, 0.5, true);
    rail_load_fractures_post_before_connector();
    sprung_post_contact(false);
    sprung_post_contact(true);
    guardrail_wheel_bearing_separation(false);
    guardrail_wheel_bearing_separation(true);
    loose_wheel_impulse_keeps_active_rail_pulse();
    detached_wheel_flight_and_steel_contact();
    detached_wheel_lane_road();
    detached_wheel_road_surface();
    coupled_axle_suspension();
    corner_suspension_after_detachment(1);
    corner_suspension_after_detachment(-1);
    paired_suspension_after_detachment(1);
    paired_suspension_after_detachment(-1);
    both_axles_carry_anti_roll_load();
    heave_strikes_stump();
    heave_strikes_stump(2000);
    heave_strikes_stump(100);
    detached_corner_lowers_chassis_to_stump(false);
    detached_corner_lowers_chassis_to_stump(true);
    sloped_chassis_uses_same_vertices_on_stump_and_road();
    sprung_chassis_lands_on_flat_road(0);
    sprung_chassis_lands_on_flat_road(0.35);
    mounted_wheel_road_support_history(false);
    mounted_wheel_road_support_history(true);
    rail_excites_suspension(0.6);
    rail_excites_suspension(1.4);
}
