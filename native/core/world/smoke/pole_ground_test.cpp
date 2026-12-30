#include "rollover.h"
#include "wheel_road.h"
#include "world.h"

#include <algorithm>
#include <cmath>
#include <iostream>
#include <stdexcept>

namespace {

constexpr double mass = 180, step = 0.002;
constexpr junction::PoleFall::Vector dimensions{0.4, 0.4, 5};

void require(bool condition, const char* message) {
    if (!condition) throw std::runtime_error(message);
}

void compliant_pole_ground() {
    using namespace junction;
    constexpr double drop = 0.12, k = 200'000, g = 9.81, stroke = 0.14;
    const double touchdown = std::sqrt(2 * drop / g), incoming = g * touchdown;
    const double equilibrium = mass * g / k;
    const double expected_peak = equilibrium + std::hypot(equilibrium, incoming * std::sqrt(mass / k));
    const auto drop_to_surface = [&](double dt, bool mapped) {
        const double surface = mapped ? 0.30 : 0;
        PoleFall pole({0, 0, surface + drop}, 0, dimensions, mass, 0, 0);
        if (mapped) {
            const auto cut = [](double x, double z) -> WheelRoadSurface::Cut { return {{x, 2, z}, {x, -2, z}}; };
            pole.set_mapped_road_surface(std::make_shared<WheelRoadSurface>(std::vector<WheelRoadSurface::Lane>{
                {0, {cut(-5, surface), cut(5, surface)}}, {1, {cut(-5, 0.70), cut(5, 0.70)}}}, 0));
        }
        pole.set_ground_compliance({k, 0, stroke});
        for (int i = 0; i < 2400; ++i) {
            pole.advance(dt);
            const auto& contact = *pole.ground_compression();
            if (contact.peak_compression > 0 && contact.compression == 0 && pole.velocity()[2] > 0) break;
        }
        const auto& contact = *pole.ground_compression();
        require(pole.base_ground_contact_s() && std::abs(*pole.base_ground_contact_s() - touchdown) < 1e-8,
            "compliant support locates its first strike without admitting an overhead deck");
        require(!pole.tip_ground_contact_s() && contact.damping_work == 0, "an elastic upright drop loads only the pole base");
        require(std::abs(contact.peak_compression - expected_peak) < 0.0015, "elastic compression follows the vertical oscillator");
        require(std::abs(pole.velocity()[2] - incoming) < 0.055, "elastic support returns the incoming speed near separation");
        return contact.peak_compression;
    };
    const double peak = drop_to_surface(0.0005, false), fine = drop_to_surface(0.00025, false);
    const double mapped = drop_to_surface(0.0005, true);
    require(std::abs(fine - expected_peak) < std::abs(peak - expected_peak), "ground compression converges as the CPU step is halved");
    require(std::abs(mapped - peak) < 1e-10, "the loaded road face remains eligible throughout its compression");

    PoleFall damped({0, 0, drop}, 0, dimensions, mass, 0, 0);
    damped.set_ground_compliance({k, 3200, stroke});
    for (int i = 0; i < 1400 && damped.moving(); ++i) damped.advance(step);
    const auto& damping = *damped.ground_compression();
    require(damping.peak_compression < peak && damping.damping_work > 100, "compression damping lowers peak travel and dissipates work");
    require(!damped.moving() && std::abs(damping.compression - equilibrium) < 0.0008,
        "a supported compliant pole settles near the weight-over-stiffness compression");

    PoleFall stopped({0, 0, drop}, 0, dimensions, mass, 0, 0);
    stopped.set_ground_compliance({k, 0, 0.015});
    for (int i = 0; i < 160; ++i) {
        stopped.advance(step);
        require(stopped.base()[2] >= -0.01501, "the hard end of the stroke limits geometric travel");
    }
    require(stopped.ground_compression()->peak_compression > 0.0149, "the isolated cap test reaches its travel limit");
    std::cout << "Compliant pole ground: " << 1000 * peak << " mm elastic, " << 1000 * damping.peak_compression
        << " mm damped, " << damping.damping_work << " J damping work\n";
}

void two_axis_pole_bending() {
    constexpr double modal_mass = 96;
    constexpr junction::PoleFall::Vector dims{0.10, 0.10, 4};
    junction::PoleFall pole({0, 0, 5}, 0, dims, modal_mass, 0, 0);
    pole.enable_bending({0.50, 120, 2, 0}, {}, std::nullopt);
    const auto& mode = *pole.bending();
    require(std::abs(mode.inertia - modal_mass * 16 / 192) < 1e-12, "uniform shaft inertia follows the mass-orthogonal hinge shape");
    const auto tip = pole.tip();
    const junction::PoleFall::Vector direction{1, 0, 0};
    const auto mobility = pole.inverse_mass_at(tip, direction, direction);
    pole.apply_impulse(tip, {48, 0, 0});
    require(std::abs(pole.velocity()[0] - 0.5) < 1e-12, "a bending impulse retains the exact linear momentum");
    require(std::abs(mode.state.rate.x - 3) < 1e-12, "tip force excites the expected first bending mode");
    require(std::abs(pole.velocity_at(tip)[0] - mobility * 48) < 1e-11, "point speed and impulse mobility include the same bending contribution");
    pole.set_spatial_motion({}, {});
    pole.advance(0.06);
    require(pole.bend_station()[0] < -0.05, "the released shaft bends between its two caps");
    const auto hinge = pole.bend_station();
    const junction::SpatialContactShape probe{{hinge[0], 0, hinge[2] - 0.04, 0, 0, 0, 0, 0, 0.03, 0.03, 0.02}};
    junction::SweepResult hit;
    require(overlap_spatial_boxes(pole.spatial_shape(), probe, hit), "the bent pole's collision hull follows the hinge");
    auto reference = pole;
    junction::PoleFall straight({0, 0, reference.base()[2]}, 0, dims, modal_mass, 0, 0);
    straight.enable_spatial_contacts();
    require(!overlap_spatial_boxes(straight.spatial_shape(), probe, hit), "a straight shaft does not reach the displaced collision witness");

    junction::PoleFall yielding({0, 0, 10}, 0, dims, modal_mass, 0, 0);
    yielding.enable_bending({0.50, 120, 8, 1.5}, {}, std::nullopt);
    yielding.apply_impulse(yielding.tip(), {0, 48, 0});
    yielding.advance(0.15);
    const auto& permanent = yielding.bending()->state;
    require(std::abs(permanent.permanent.x) < 1e-12 && permanent.permanent.y > 0.1 && permanent.plastic_work > 0,
        "yielding retains bend in the loaded transverse axis");

    junction::PoleFall dropping({0, 0, 0.08}, 0, dims, modal_mass, 0, 0);
    dropping.enable_bending({0.50, 300, 3, 0}, {}, std::nullopt);
    dropping.rotate_about_local_axle(0.4);
    dropping.advance(0.5);
    require(dropping.base_ground_contact_s() && dropping.ground_impulse() > 0 &&
        std::abs(dropping.bending()->state.angle.x) > 0.01, "the ground reaction also excites bending");
}

void elevated_support() {
    constexpr double pedestal = 0.1016;
    junction::PoleFall legacy({0, 0, pedestal}, 0, dimensions, mass, 0);
    junction::PoleFall elevated({0, 0, pedestal}, 0, dimensions, mass, 0, 0);
    legacy.advance(step);
    elevated.advance(step);
    require(legacy.base_ground_contact_s() == step, "legacy ground coincides with the initial base height");
    require(!elevated.base_ground_contact_s() && elevated.ground_impulse() == 0, "elevated pole starts above ground");
    for (int i = 1; i < 100; ++i) elevated.advance(step);
    const double free_fall = std::sqrt(2 * pedestal / 9.81);
    require(elevated.base_ground_contact_s() && std::abs(*elevated.base_ground_contact_s() - free_fall) < 1e-8,
        "base impulse occurs after the pedestal drop");
    require(!elevated.tip_ground_contact_s(), "base contact does not mark the tip");
    require(std::abs(elevated.base()[2]) < 0.002 && elevated.ground_impulse() > 0, "the dropped pole reaches the lower plane");
}

void shallow_drop() {
    constexpr double pedestal = 0.001;
    const double expected = std::sqrt(2 * pedestal / 9.81);
    for (double world_step : {0.0017, 0.013}) {
        junction::PoleFall pole({0, 0, pedestal}, 0, dimensions, mass, 0, 0);
        pole.advance(world_step);
        require(!pole.base_ground_contact_s() && pole.ground_impulse() == 0,
            "an end inside the ground tolerance remains airborne until its geometric strike");
        for (int i = 0; i < 20 && !pole.base_ground_contact_s(); ++i) pole.advance(world_step);
        require(pole.base_ground_contact_s() && std::abs(*pole.base_ground_contact_s() - expected) < 1e-8,
            "shallow drop time agrees with free fall at both world step sizes");
        require(!pole.tip_ground_contact_s(), "shallow drop has no tip impact");
    }
}

void tip_first() {
    constexpr double release_time = 12.5, skipped_time = 1.3;
    junction::PoleFall airborne({0, 0, 3}, 0, dimensions, mass, 0, 0, release_time);
    airborne.apply_impulse({0, 0, 3}, {400, 0, 0});
    const double omega = airborne.angular_velocity()[1];
    const auto free_tip_gap = [&](double time) {
        return 5.5 - 9.81 * time * time / 2 + 2.5 * std::cos(omega * time) - 0.2 * std::abs(std::sin(omega * time));
    };
    double lo = 0.84, hi = 0.92;
    require(free_tip_gap(lo) > 0 && free_tip_gap(hi) < 0, "analytic tip impact is bracketed");
    for (int i = 0; i < 48; ++i) {
        const double trial = (lo + hi) / 2;
        if (free_tip_gap(trial) > 0) lo = trial;
        else hi = trial;
    }
    for (int i = 0; i < 200; ++i) airborne.advance(step);
    require(!airborne.base_ground_contact_s() && !airborne.tip_ground_contact_s(), "pole rotates in free flight");
    auto fork = airborne;
    auto later = airborne;
    for (int i = 0; i < 275; ++i) {
        airborne.advance(step);
        fork.advance(step);
        later.advance(step, release_time + skipped_time + (200 + i) * step);
    }
    const auto tip = airborne.tip_ground_contact_s();
    require(tip && std::abs(*tip - hi) < 8e-6, "tip impact matches the rotating free-flight trajectory");
    require(!airborne.base_ground_contact_s(), "tip impact does not mark the elevated base");
    require(fork.tip_ground_contact_s() == tip && fork.ground_impulse() == airborne.ground_impulse(), "fork preserves elapsed fall time");
    require(later.tip_ground_contact_s() && std::abs(*later.tip_ground_contact_s() - (*tip + skipped_time)) < 1e-10,
        "scene time includes a gap between native physics steps");
}

void tip_strike_with_base_supported() {
    junction::PoleFall pole({0, 0, 0}, 0, dimensions, mass, 0, 0, 0, 0.2);
    pole.apply_impulse({0, 0, 2}, {650, 0, 0});
    constexpr int approach_steps = 824;
    for (int i = 0; i < approach_steps; ++i) pole.advance(step);

    const auto base = pole.base(), tip = pole.tip(), center = pole.center();
    const auto velocity = pole.velocity(), angular = pole.angular_velocity();
    const double pitch = std::atan2(tip[0] - base[0], tip[2] - base[2]);
    require(pole.base_ground_contact_s() && !pole.tip_ground_contact_s() &&
        std::abs(base[2] - 0.2 * std::abs(std::sin(pitch))) < 1e-9,
        "the base bears on the ground as the tip approaches");
    require(std::abs(angular[0]) < 1e-10 && std::abs(angular[2]) < 1e-10,
        "the frictionless symmetric fixture rotates around its transverse axis");

    const auto tip_gap = [&](double time) {
        const double angle = pitch + 2 * std::atan(angular[1] * time / 2);
        return center[2] + velocity[2] * time - 9.81 * time * time / 2
            + (25.0 / 9) * std::cos(angle) - 0.1 * std::abs(std::sin(angle));
    };
    double lower = 0, upper = step;
    require(tip_gap(lower) > 0 && tip_gap(upper) < 0, "the tip falls through the ground within the next substep");
    for (int i = 0; i < 48; ++i) {
        const double middle = (lower + upper) / 2;
        if (tip_gap(middle) > 0) lower = middle;
        else upper = middle;
    }
    const auto base_time = pole.base_ground_contact_s();
    pole.advance(step);
    const auto tip_time = pole.tip_ground_contact_s();
    require(tip_time && std::abs(*tip_time - (approach_steps * step + upper)) < 1e-8,
        "the tip receives its first impulse at the interior strike while the base is supported");
    require(pole.base_ground_contact_s() == base_time, "the tip strike preserves the recorded base contact time");
    std::cout << "Supported base: first tip impulse at " << *tip_time << " s (previous grid end "
        << (approach_steps + 1) * step << " s)\n";
}

void tapered_mast() {
    const junction::PoleFall::Vector base{1, 2, 3};
    junction::PoleFall mast(base, 0, dimensions, mass, 0, 0, 0, 0.2);
    constexpr double center_height = 5 * 4.0 / 9;
    constexpr double transverse_inertia = mass * (25 * 13.0 / 162 + 0.025 / 2);
    require(mast.base() == base && mast.tip() == junction::PoleFall::Vector{1, 2, 8}, "taper preserves the mounted endpoints");
    require(std::abs(mast.center()[2] - base[2] - center_height) < 1e-12, "tapered shell center of mass");
    require(std::abs(mast.angular_inverse_mass_z() - 1 / (mass * 0.025)) < 1e-12, "tapered shell axial inertia");
    const auto lower = mast.footprint(3, 3.5), upper = mast.footprint(7.5, 8);
    require(std::abs(lower.width - 0.4) < 1e-12 && std::abs(upper.width - 0.22) < 1e-12, "upper collision envelope follows the taper");
    mast.apply_impulse(base, {400, 0, 0});
    require(std::abs(mast.angular_velocity()[1] + center_height * 400 / transverse_inertia) < 1e-12,
        "base impulse uses the tapered shell transverse inertia and lever");
    mast.advance(step);
    const auto new_base = mast.base(), new_tip = mast.tip();
    require(std::abs(std::hypot(new_tip[0] - new_base[0], new_tip[1] - new_base[1], new_tip[2] - new_base[2]) - 5) < 1e-12,
        "rotation preserves mast length about the mass center");

    junction::PoleFall upright({0, 0, 0.1016}, 0, dimensions, mass, 0, 0, 0, 0.2);
    for (int i = 0; i < 100; ++i) upright.advance(step);
    const auto contact = upright.base_ground_contact_s();
    require(contact && std::abs(*contact - std::sqrt(2 * 0.1016 / 9.81)) < 1e-8 && !upright.tip_ground_contact_s(),
        "tapered base contacts the ground at the geometric strike");
}

void upright_tapered_contacts() {
    using junction::SweepBody;
    using junction::SweepResult;
    SweepBody pole{5, 0, 0, 0, 0, 0, 0, 0, 0.4, 0.4, 5, false, nullptr, 0};
    pole.upright_pole_tip_diameter = 0.2;
    SweepBody car{0, 0, 1.5, 0, 10, 0, 0, 0, 4, 1.5, 1.2, false, nullptr, 0};
    SweepResult hit{};
    const double radius = (0.4 - (0.4 - 0.2) * car.z / pole.height) / 2;
    require(junction::sweep_convex(car, pole, 0.5, 1e-8, hit), "expected centered contact with a round pole");
    require(std::abs(hit.time - (pole.x - radius - car.length / 2) / car.vx) < 1e-8,
        "contact time uses the shaft diameter at the bottom of the overlap");
    require(std::abs(hit.z - 2.1) < 1e-12 && std::abs(hit.normal.x - 1) < 1e-12,
        "planar impulse uses the shared height midpoint");
    pole.yaw = 0.69;
    SweepResult rotated{};
    require(junction::sweep_convex(car, pole, 0.5, 1e-8, rotated) && rotated.time == hit.time,
        "an axisymmetric anchored pole is independent of its heading");

    car.width = 0.06;
    car.y = 0.22;
    require(!junction::sweep_convex(car, pole, 0.5, 1e-8, hit), "a narrow vehicle passes the tapered shaft without touching");
    pole.upright_pole_tip_diameter = pole.width;
    require(junction::sweep_convex(car, pole, 0.5, 1e-8, hit), "a cylinder of base diameter reaches the passing vehicle");
    require(std::abs(hit.z - 2.1) < 1e-12, "the cylindrical witness remains at the middle of the shared height");

    pole.upright_pole_tip_diameter = 0.2;
    car.x = 2.91;
    car.y = 0;
    car.z = 5.002;
    car.vz = -4;
    car.width = 0.5;
    require(junction::sweep_shape(car, {}, pole, {}, 0.002, hit), "an obstacle can enter the shaft height during a short substep");
    require(std::abs(hit.time - 0.0005) < 1e-8 && std::abs(hit.z - 5) < 1e-8, "shaft witness uses the height entry time");
    std::cout << "Tapered upright pole projects radius " << radius << " m over the vehicle height interval\n";
}

void mapped_crossfall() {
    using namespace junction;
    constexpr double slope = 0.10, level = 0.20, pedestal = 0.60;
    for (const double sign : {1.0, -1.0}) {
        const auto cut = [&](double x) -> WheelRoadSurface::Cut {
            return {{x, 2, level + sign * 2 * slope}, {x, -2, level - sign * 2 * slope}};
        };
        const auto road = std::make_shared<WheelRoadSurface>(std::vector<WheelRoadSurface::Lane>{{0, {cut(-5), cut(5)}}}, 0);
        PoleFall mast({0, 0, pedestal}, 0, dimensions, mass, 0);
        mast.set_mapped_road_surface(road);
        const double expected = std::sqrt(2 * (pedestal - level - dimensions[1] / 2 * slope) / 9.81);
        for (int i = 0; i < 220 && !mast.base_ground_contact_s(); ++i) mast.advance(step);
        require(mast.base_ground_contact_s() && std::abs(*mast.base_ground_contact_s() - expected) < 1e-8,
            "the raised side of the base touches the crossfall at the analytical time");
        require(!mast.tip_ground_contact_s() && !mast.shaft_ground_contact_s(), "a vertical drop initially touches only the base");
        const double expected_y = -sign * slope * mast.ground_impulse() / (mass * std::hypot(slope, 1.0));
        require(std::abs(mast.velocity()[1] - expected_y) < 1e-8, "crossfall normal supplies the lateral impulse on the pole");
    }
    std::cout << "Mapped crossfall: mirrored base strikes and lateral normal impulses\n";
}

void mapped_crest_under_shaft() {
    using namespace junction;
    const auto cut = [](double x, double z) -> WheelRoadSurface::Cut { return {{x, 2, z}, {x, -2, z}}; };
    const auto road = std::make_shared<WheelRoadSurface>(std::vector<WheelRoadSurface::Lane>{
        {0, {cut(-1, 0.55), cut(0, 0.80), cut(1, 0.55)}}, {1, {cut(-2, 1.60), cut(2, 1.60)}},
    }, 0);
    PoleFall mast({0, 0, 10}, 0, dimensions, mass, 0, 0);
    constexpr int steps = 100;
    const double rotation = steps * step;
    const double rate = 2 * std::tan(std::acos(-1.0) / (4 * steps)) / step;
    const double angular_momentum = rate / mast.angular_inverse_mass({0, 1, 0});
    mast.set_spatial_motion({}, {0, angular_momentum, 0});
    for (int i = 0; i < steps; ++i) mast.advance(step);
    require(std::abs(mast.axes_at()[2][0] - 1) < 1e-10, "crest fixture brings the mast to a horizontal pose");
    mast.set_spatial_motion({}, {});
    constexpr double drop_center = 1.20;
    mast.translate_supported({0, 0, drop_center - mast.center()[2]});
    auto flat = mast;
    auto flat_mesh = mast;
    flat_mesh.set_mapped_road_surface(std::make_shared<WheelRoadSurface>(std::vector<WheelRoadSurface::Lane>{
        {0, {cut(-10, 0.80), cut(-1, 0.80), cut(0, 0.80), cut(1, 0.80), cut(10, 0.80)}},
    }, 0));
    mast.set_mapped_road_surface(road);
    // The box runs across both sloped road faces. The low generator is horizontal, and its
    // lowest gap occurs at the triangle boundary on the crest, well inside the shaft.
    const double expected = rotation + std::sqrt(2 * (drop_center - dimensions[0] / 2 - 0.80) / 9.81);
    for (int i = 0; i < 82; ++i) {
        mast.advance(step);
        flat_mesh.advance(step);
    }
    require(!mast.shaft_ground_contact_s() && mast.ground_impulse() == 0, "the upper deck is unreachable from below");
    auto fork = mast;
    for (int i = 82; i < 140 && !mast.shaft_ground_contact_s(); ++i) {
        mast.advance(step);
        fork.advance(step);
        flat.advance(step);
        flat_mesh.advance(step);
    }
    require(mast.shaft_ground_contact_s() && std::abs(*mast.shaft_ground_contact_s() - expected) < 1e-8,
        "the shaft strikes the surveyed crest at the analytical time");
    require(!mast.base_ground_contact_s() && !mast.tip_ground_contact_s(), "the interior strike does not mark either end");
    require(mast.shaft_ground_contact_s() == fork.shaft_ground_contact_s() && mast.ground_impulse() == fork.ground_impulse(),
        "a fork retains the road mesh, the clock and the shaft impact");
    require(flat.ground_impulse() == 0, "the legacy horizontal surface is still below the pole");
    require(flat_mesh.ground_impulse() > 0 && !flat_mesh.shaft_ground_contact_s(),
        "coplanar triangulation seams do not create fictitious shaft contacts");
    std::cout.precision(9);
    std::cout << "Mapped crest strikes the shaft at " << *mast.shaft_ground_contact_s() << " s, before either end\n";
}

void tapered_tip_clearance() {
    using namespace junction;
    constexpr double initial_height = 1.52;
    PoleFall mast({0, 0, 0}, 0, dimensions, mass, 0, 0, 0, 0.10);
    mast.translate_supported({0, 0, initial_height - mast.center()[2]});
    mast.rotate_about_local_axle(std::acos(-1.0) / 2);
    mast.enable_spatial_contacts();
    SpatialContactShape roof{{2.7, -1.2, 0, 0, 0, 30, 0, 0, 0.30, 1.80, 1.43}};
    SweepResult hit;
    require(!sweep_spatial_boxes(mast.spatial_shape(), roof, 0.02, hit), "the low roof passes beneath the narrow tip");
    roof.body.height = 1.49;
    require(sweep_spatial_boxes(mast.spatial_shape(), roof, 0.02, hit), "a taller roof strikes the same tip");
    require(hit.normal_z && *hit.normal_z < -0.3 && hit.x > 2.5 && hit.z > 1.46 && hit.z < 1.491,
        "the witness and downward normal are on the tapered tip above the roof");
}

void spatial_roof_support() {
    using namespace junction;
    constexpr double roof_height = 1.4, drop_height = 0.09, drop_speed = 2.0;
    constexpr double supported_center = roof_height + dimensions[0] / 2;
    const double impact_speed = std::sqrt(drop_speed * drop_speed + 2 * 9.81 * drop_height);
    const double impact_time = (impact_speed - drop_speed) / 9.81;
    for (bool reversed : {false, true}) {
        PhysicsWorld world;
        world.set_ids(reversed ? std::vector<std::u16string>{u"roof", u"pole"} : std::vector<std::u16string>{u"pole", u"roof"});
        constexpr auto stride = physics_body_stride;
        const std::size_t pole = reversed ? 1 : 0, roof = 1 - pole;
        const std::array<double, stride> mast_row{1, 0, 0, supported_center + drop_height, 0, 0, 0, -drop_speed, 0,
            dimensions[0], dimensions[1], dimensions[2], 1 / mass, 1.0 / 500, 0, -1, 0, 0, 0};
        const std::array<double, stride> roof_row{1, 0, 0, 0, 0, 0, 0, 0, 0, 4.5, 1.8, roof_height, 0, 0, 1, -1, 0, 0, 0};
        std::array<double, 2 * stride> states{};
        std::copy(mast_row.begin(), mast_row.end(), states.begin() + pole * stride);
        std::copy(roof_row.begin(), roof_row.end(), states.begin() + roof * stride);
        world.sync(states.data());
        PoleFall mast({0, 0, 0}, 0, dimensions, mass, 0, 0);
        mast.translate_supported({0, 0, supported_center + drop_height - mast.center()[2]});
        mast.rotate_about_local_axle(std::acos(-1.0) / 2);
        mast.set_spatial_motion({0, 0, -drop_speed}, {});
        mast.enable_spatial_contacts();
        world.restore_pole_fall(pole, mast);
        const double config[6]{};
        world.begin_step(0, 0, true, nullptr, 0, config);
        const auto& output = world.step_world(0.15, 0.05, false);
        std::size_t impacts = 0;
        for (std::size_t i = 5; i + physics_contact_stride <= output.size(); i += physics_contact_stride) {
            const auto* impact = output.data() + i;
            if (impact[0] != 0 || impact[16] != physics_contact_fallen_pole) continue;
            ++impacts;
            require(std::abs(impact[3] - impact_time) < 2e-6 && std::abs(impact[6] - roof_height) < 1e-5,
                "the roof collision is located inside the substep at the predicted height");
            require(std::abs(impact[26] - (reversed ? 1.0 : -1.0)) < 1e-10 &&
                std::abs(impact[10] - mass * impact_speed) < 0.01, "the roof supplies the analytical vertical impulse in either order");
        }
        require(impacts == 1, "one roof impact; later support is sustained contact");
        const auto* supported = world.pole_fall(pole);
        require(std::abs(supported->center()[2] - supported_center) < 0.001 && std::abs(supported->velocity()[2]) < 1e-5 &&
            supported->ground_impulse() == 0, "the shaft stays on the roof without a ground reaction");
    }
    std::cout << "Roof supports the shaft after " << impact_time << " s, with " << mass * impact_speed << " N s of vertical impulse\n";
}

void cantilevered_pole_mass() {
    using namespace junction;
    const std::vector<PoleAttachmentMass> attachments{{30, {0.8, 0.45, 4.9}}, {10, {-0.25, 0.15, 3.5}}};
    const PoleFall::Vector base{10, -4, 8};
    PoleFall pole(base, std::acos(-1.0) / 2, dimensions, mass, 0, 0, 0, std::nullopt, attachments);
    // Integrate the 140 kg rectangular shaft separately and shift the three parts to their combined center.
    // The independent tensor inverse gives these local rates for an impulse of 300 N s along the local x axis.
    const PoleFall::Vector expected_center{10 - 15.0 / mass, -4 + 21.5 / mass, 8 + 532.0 / mass};
    const PoleFall::Vector expected_speed{1.534906682495143, -0.115104025985405, -0.835615486485106};
    const auto close = [](auto actual, auto expected, const char* message) {
        for (std::size_t axis = 0; axis < expected.size(); ++axis) require(std::abs(actual[axis] - expected[axis]) < 1e-10, message);
    };
    close(pole.base(), base, "the eccentric center of mass does not move the authored shaft base");
    close(pole.tip(), PoleFall::Vector{10, -4, 13}, "mountings do not change the shaft length");
    close(pole.center(), expected_center, "yaw rotates the mounting and the center of mass together");
    const auto upright = pole.footprint();
    require(std::abs(upright.x - base[0]) < 1e-10 && std::abs(upright.y - base[1]) < 1e-10 &&
        std::abs(upright.z - base[2]) < 1e-10, "the shell's sweep stays at the authored shaft");
    pole.apply_impulse({10, -4, 8.7}, {0, 300, 0});
    close(pole.velocity(), PoleFall::Vector{0, 300 / mass, 0}, "attachment mass is included only once in linear momentum");
    close(pole.angular_velocity(), expected_speed, "products of inertia couple all three axes under a transverse impulse");
    require(std::abs(pole.kinetic_energy() - 758.8649006631263) < 1e-8, "full tensor kinetic energy agrees with independent integration");
    auto fork = pole;
    for (int i = 0; i < 50; ++i) { pole.advance(step); fork.advance(step); }
    require(pole.base() == fork.base() && pole.tip() == fork.tip() && pole.angular_velocity() == fork.angular_velocity(),
        "a copied pole retains the full attachment mass distribution during integration");

    // A payload above the tip can put both geometric ends below the center of mass.
    PoleFall top_heavy({0, 0, 0.08}, 0, dimensions, mass, 0, 0, 0, 0.16, {{100, {0, 0, 9.1}}});
    require(top_heavy.center()[2] > top_heavy.tip()[2], "the fixture places the center above the top ring");
    for (int i = 0; i < 90 && !top_heavy.base_ground_contact_s(); ++i) top_heavy.advance(step);
    require(top_heavy.base_ground_contact_s() && !top_heavy.tip_ground_contact_s() &&
        std::abs(*top_heavy.base_ground_contact_s() - std::sqrt(2 * 0.08 / 9.81)) < 1e-8,
        "first ground contact follows the real base rather than the sign of its center-relative coordinate");

    PoleFall overhang({0, 0, 0}, 0, dimensions, mass, 0.6, 0, 0, std::nullopt, {{20, {2.7, 0, 4.9}}});
    overhang.advance(step);
    require(overhang.ground_impulse() > 0 && std::abs(overhang.angular_velocity()[1]) < 0.01 && overhang.moving(),
        "a projection beyond the loaded base cannot settle the pole at the ordinary speed tolerance");
    for (int i = 0; i < 124; ++i) overhang.advance(step);
    // At small angles the initial torque about the base edge is 176.58 N m and the inertia about that edge is about 1947 kg m².
    const double tilt = overhang.axes_at()[2][0];
    require(tilt > 0.0018 && tilt < 0.0045, "the pole keeps tipping at the rate expected from the cantilever load");
    PoleFall balanced({0, 0, 0}, 0, dimensions, mass, 0.6, 0, 0, std::nullopt, {{20, {0.4, 0, 4.9}}});
    for (int i = 0; i < 50 && balanced.moving(); ++i) balanced.advance(step);
    require(!balanced.moving() && balanced.ground_impulse() > 0, "an eccentric pole can settle with its center inside the base");
    std::cout << "Cantilever attachments: center z " << expected_center[2] - base[2] << " m above the base, coupled yaw rate "
        << expected_speed[2] << " rad/s under a transverse impulse\n";
}

void shaped_pole_housing() {
    using namespace junction;
    const std::vector<PoleAttachmentMass> housing{{12, {1.25, 0, 2.0}, PoleFall::Vector{1.2, 0.6, 0.24}}};
    PoleFall mast({0, 0, 0}, 0, dimensions, mass, 0, 0, 0, 0.16, housing);
    mast.enable_spatial_contacts(housing);
    SpatialContactShape probe{{1.25, -0.6, 1.35, 0, 0, 10, 0, 0, 0.30, 0.40, 0.9}};
    SweepResult hit;
    require(sweep_spatial_boxes(mast.spatial_shape(), probe, 0.02, hit), "a vehicle alongside the shaft can hit the housing");
    require(std::abs(hit.time - 0.010) < 1e-6 && hit.x > 1 && hit.normal.y < -0.99,
        "the contact witness is on the outer flank of the housing at the analytical entry time");
    probe.body.x = 0.5;
    probe.body.length = 0.1;
    require(!sweep_spatial_boxes(mast.spatial_shape(), probe, 0.02, hit), "the gap between the housing and shaft is open");
    probe.body.x = 1.25;
    probe.body.height = 0.45;
    require(!sweep_spatial_boxes(mast.spatial_shape(), probe, 0.02, hit), "a lower vehicle passes beneath the raised housing");
    const auto projection = mast.footprint(1.92, 2.08);
    require(projection.x + projection.length / 2 > 1.849, "the occupied envelope includes the housing extremity");

    const std::vector<PoleAttachmentMass> lamp{{12, {0.6, 0, 4.0}, PoleFall::Vector{0.6, 0.26, 0.16}}};
    PoleFall dropping({0, 0, 0}, 0, dimensions, mass, 0, 0, 0, 0.16, lamp);
    dropping.rotate_about_local_axle(std::acos(-1.0) / 2);
    dropping.translate_supported({0, 0, 1.2 - dropping.base()[2]});
    dropping.enable_spatial_contacts(lamp);
    auto crest = dropping;
    const double station = crest.base()[0] + lamp.front().position_m[2];
    const auto cut = [station](double x, double z) -> WheelRoadSurface::Cut { return {{station + x, 2, z}, {station + x, -2, z}}; };
    crest.set_mapped_road_surface(std::make_shared<WheelRoadSurface>(std::vector<WheelRoadSurface::Lane>{
        {0, {cut(-0.5, 0), cut(0, 0.2), cut(0.5, 0)}}, {1, {cut(-0.8, 1.72), cut(0.8, 1.72)}},
    }, 0));
    const double expected = std::sqrt(2 * (1.2 - 0.6 - 0.30) / 9.81);
    for (int i = 0; i < 140 && !dropping.attachment_ground_contact_s(); ++i) dropping.advance(step);
    require(dropping.attachment_ground_contact_s() && std::abs(*dropping.attachment_ground_contact_s() - expected) < 1e-8,
        "the housing grounds at the analytical time using its own surface");
    require(!dropping.base_ground_contact_s() && !dropping.tip_ground_contact_s() && dropping.ground_impulse() > 0,
        "the housing supports the assembly while its shaft ends remain above the ground");
    const double expected_crest = std::sqrt(2 * (1.2 - 0.6 - 0.30 - 0.20) / 9.81);
    for (int i = 0; i < 90 && !crest.attachment_ground_contact_s(); ++i) crest.advance(step);
    require(crest.attachment_ground_contact_s() && std::abs(*crest.attachment_ground_contact_s() - expected_crest) < 1e-8 &&
        !crest.shaft_ground_contact_s(), "a housing touches the surveyed crest without striking the overpass or logging a shaft contact");
    std::cout << "Ellipsoidal housing: flank impact in 0.010 s, ground strike at " << expected
        << " s on the flat and " << expected_crest << " s on the mapped crest\n";
}

void tubular_pole_arm() {
    using namespace junction;
    constexpr double arm_mass = 40;
    constexpr double radius = 0.20, bore = 0.12;
    const std::vector<PoleAttachmentMass> centered{{arm_mass, {0, 0, dimensions[2] / 2}, std::nullopt,
        PoleAttachmentMass::Tube{{2, 2, 0}, 2 * radius, 2 * bore}}};
    PoleFall inertial({0, 0, 3}, 0, dimensions, mass, 0, 0, 0, std::nullopt, centered);
    const double shaft_inertia = (mass - arm_mass) * (dimensions[1] * dimensions[1] + dimensions[2] * dimensions[2]) / 12;
    const double axial = shaft_inertia + arm_mass * (radius * radius + bore * bore) / 2;
    const double transverse = shaft_inertia + arm_mass * ((radius * radius + bore * bore) / 4 + 8.0 / 12);
    inertial.apply_angular_impulse({200, 0, 0});
    const auto omega = inertial.angular_velocity();
    require(std::abs(omega[0] - 100 * (1 / axial + 1 / transverse)) < 1e-10 &&
        std::abs(omega[1] - 100 * (1 / axial - 1 / transverse)) < 1e-10 && std::abs(omega[2]) < 1e-10,
        "a diagonal annular arm contributes both directional moments and a product of inertia");

    const std::vector<PoleAttachmentMass> arms{{12, {2, 0, -0.3}, std::nullopt,
        PoleAttachmentMass::Tube{{1, 0, 0}, 2 * radius, 0}}};
    PoleFall falling({0, 0, 1.2}, 0, dimensions, mass, 0, 0, 0, 0.16, arms);
    falling.enable_spatial_contacts(arms);
    SpatialContactShape probe{{2.8, 0, 0.79, 0, -10, 0, 0, 0, 0.1, 0.1, 0.22}};
    SweepResult hit;
    require(sweep_spatial_boxes(falling.spatial_shape(), probe, 0.04, hit) && std::abs(hit.time - 0.025) < 1e-6,
        "the capped arm registers the expected end-on collision independently of the shaft");
    probe.body.y = 0.24;
    probe.body.z = 1.052;
    probe.body.height = 0.02;
    require(!sweep_spatial_boxes(falling.spatial_shape(), probe, 0.04, hit),
        "the rounded cross section excludes a probe at the corner of its box");
    const double expected = std::sqrt(2 * (1.2 - 0.3 - radius) / 9.81);
    for (int i = 0; i < 250 && !falling.attachment_ground_contact_s(); ++i) falling.advance(step);
    require(falling.attachment_ground_contact_s() && std::abs(*falling.attachment_ground_contact_s() - expected) < 1e-8 &&
        !falling.base_ground_contact_s() && !falling.tip_ground_contact_s(),
        "the arm's lower cylindrical surface touches first at the analytical time");
    std::cout << "Tubular pole arm: end-cap collision at 0.025 s and ground strike at " << expected << " s\n";
}

void finite_slipbase_support() {
    using junction::PoleFall;
    constexpr double deck = 0.20, speed = 1.5;
    const PoleFall::Vector base{10, -3, deck};
    const double yaw = std::acos(-1.0) / 2;
    PoleFall pole(base, yaw, dimensions, mass, 0, 0, 0, 0.16);
    pole.set_slipbase(base, yaw, {0.12, 0.18});
    pole.translate_supported({0, 0, -0.04});
    require(std::abs(pole.base()[2] - deck) < 1e-10, "position correction respects a plate entirely within the shaft cap");
    auto under = pole;
    under.translate_supported({0, 1, -0.06});
    under.translate_supported({0, -1, 0});
    under.advance(step);
    require(under.base()[2] < deck - 0.05 && !under.first_slipbase_contact_s(),
        "a pole entering below the top face is not lifted onto the plate");

    pole.set_spatial_motion({0, speed, 0}, {});
    for (int i = 0; i < 10; ++i) pole.advance(step);
    const double weight_impulse = mass * 9.81 * 0.02;
    require(pole.first_slipbase_contact_s() && std::abs(*pole.first_slipbase_contact_s() - step) < 1e-12 &&
        std::abs(pole.base()[2] - deck) < 5e-5 && std::abs(pole.slipbase_impulse() - weight_impulse) < 0.005 * weight_impulse &&
        std::abs(pole.slipbase_impulse() - weight_impulse - mass * pole.velocity()[2]) < 1e-10,
        "the plate carries the weight even with every original cap vertex outside its perimeter");
    require(!pole.base_ground_contact_s() && pole.ground_impulse() == 0,
        "plate contact and impulse are separate from road contact");
    auto fork = pole;
    for (int i = 0; i < 350 && !pole.base_ground_contact_s(); ++i) {
        pole.advance(step);
        fork.advance(step);
    }
    const double last = pole.last_slipbase_contact_s().value_or(0);
    require(last > 0.12 && last < 0.19 && pole.base_ground_contact_s() && *pole.base_ground_contact_s() > last + 0.12,
        "the cap leaves the narrow dimension of the rotated plate before striking the road");
    require(pole.center() == fork.center() && pole.slipbase_impulse() == fork.slipbase_impulse() &&
        pole.last_slipbase_contact_s() == fork.last_slipbase_contact_s() && pole.base_ground_contact_s() == fork.base_ground_contact_s(),
        "copying an assembly during slide retains both the fixed footprint and the accumulated plate load");
    require(pole.slipbase()->top_center_m == base, "the lower plate stays at its installation position");
    PoleFall soft(base, yaw, dimensions, mass, 0, 0, 0, 0.16);
    soft.set_slipbase(base, yaw, {0.12, 0.18});
    soft.set_ground_compliance({200'000, 2500, 0.12});
    soft.set_spatial_motion({0, speed, 0}, {});
    for (int i = 0; i < 10; ++i) soft.advance(step);
    require(soft.slipbase_impulse() > 0.995 * weight_impulse && std::abs(soft.base()[2] - deck) < 5e-5,
        "ground compliance does not soften the slipbase support");
    require(soft.ground_impulse() == 0 && soft.ground_compression()->peak_compression == 0,
        "plate loading does not enter the soft terrain spring");
    for (int i = 0; i < 350 && soft.ground_compression()->peak_compression < 0.01; ++i) soft.advance(step);
    require(soft.base_ground_contact_s() && soft.last_slipbase_contact_s() &&
        *soft.base_ground_contact_s() > *soft.last_slipbase_contact_s() + 0.12 &&
        soft.ground_compression()->peak_compression >= 0.01,
        "terrain compression is activated only after slipping from the plate");
    std::cout << "Slipbase last supported at " << last << " s; road contact at " << *pole.base_ground_contact_s() << " s\n";
}

void moving_slipbase_upper_plate() {
    using namespace junction;
    constexpr double deck = 0.20, plate_mass = 20, plate_width = 0.8, thickness = 0.05;
    const PoleFall::Vector base{0, 0, deck};
    const PoleSlipbaseUpper rectangular{{plate_width, plate_width, thickness}, plate_mass};
    PoleFall inertial(base, 0, dimensions, mass, 0, 0, 0, std::nullopt, {}, rectangular);
    const double expected_z = deck + ((mass - plate_mass) * dimensions[2] / 2 + plate_mass * thickness / 2) / mass;
    require(std::abs(inertial.center()[2] - expected_z) < 1e-10, "the upper plate contributes mass at the interface");
    const double expected_axial = ((mass - plate_mass) * (dimensions[0] * dimensions[0] + dimensions[1] * dimensions[1]) +
        2 * plate_mass * plate_width * plate_width) / 12;
    inertial.apply_angular_impulse({0, 0, 10});
    require(std::abs(inertial.angular_velocity()[2] - 10 / expected_axial) < 1e-10,
        "the upper plate contributes its own axial moment without increasing assembly mass");

    const PoleSlipbaseUpper slotted{{plate_width, plate_width, thickness}, plate_mass, 0.06, 0.12, 0.10};
    require(slotted.outline_m().size() == 20, "the chamfered outline includes both sides of every open slot");
    const double radius = plate_width / 2, c = slotted.corner_cut_m, d = slotted.slot_depth_m, w = slotted.slot_width_m;
    const double corner_area = c * c / 2, slot_area = w * d / 2;
    const double corner_polar = 2 * corner_area * (radius * radius - 2 * radius * c / 3 + c * c / 6);
    const double slot_polar = slot_area * (radius * radius - 2 * radius * d / 3 + d * d / 6 + w * w / 24);
    const double square_area = plate_width * plate_width;
    const double slotted_inertia = plate_mass * (square_area * square_area / 6 - 4 * (corner_polar + slot_polar)) /
        (square_area - 4 * (corner_area + slot_area));
    PoleFall slotted_inertial(base, 0, dimensions, mass, 0, 0, 0, std::nullopt, {}, slotted);
    slotted_inertial.apply_angular_impulse({0, 0, 10});
    const double adjusted_axial = expected_axial - plate_mass * square_area / 6 + slotted_inertia;
    require(std::abs(slotted_inertial.angular_velocity()[2] - 10 / adjusted_axial) < 1e-10,
        "the clipped corners and bolt slots remove their area moments from the plate");

    PoleFall pole(base, 0, dimensions, mass, 0, 0, 0, 0.16, {}, slotted);
    pole.set_slipbase(base, 0, {0.12, 0.18});
    const auto shape = pole.spatial_shape();
    SpatialContactShape probe{{0.43, 0, deck + 0.015, 0, -2, 0, 0, 0, 0.02, 0.02, 0.012}};
    SweepResult hit;
    require(!sweep_spatial_boxes(shape, probe, 0.025, hit), "a probe can enter the open bolt slot");
    probe.body.y = 0.17;
    require(sweep_spatial_boxes(shape, probe, 0.025, hit) && std::abs(hit.time - 0.010) < 1e-6,
        "the same sweep hits metal beside the slot at the predicted time");
    probe.body.y = 0.397;
    require(!sweep_spatial_boxes(shape, probe, 0.02, hit), "the same probe clears the chamfered outer corner");

    auto bare = PoleFall(base, 0, dimensions, mass, 0, 0, 0, 0.16);
    bare.set_slipbase(base, 0, {0.12, 0.18});
    bare.translate_supported({0.32, 0, -0.04});
    pole.translate_supported({0.32, 0, -0.04});
    require(std::abs(bare.base()[2] - (deck - 0.04)) < 1e-9 && std::abs(pole.base()[2] - deck) < 1e-9,
        "the flange continues to support the assembly after the shaft itself has cleared the lower plate");
    pole.set_spatial_motion({0.9, 0, 0}, {});
    for (int i = 0; i < 350 && !pole.attachment_ground_contact_s(); ++i) pole.advance(step);
    require(pole.last_slipbase_contact_s() && pole.attachment_ground_contact_s() &&
        *pole.attachment_ground_contact_s() > *pole.last_slipbase_contact_s() && !pole.base_ground_contact_s(),
        "the flange reaches the road on its own edge after leaving the fixed plate");
    std::cout << "Slotted upper plate remains supported at 0.32 m displacement and reaches the road at "
        << *pole.attachment_ground_contact_s() << " s\n";
}

void slipbase_clamp_exit_and_friction() {
    using namespace junction;
    constexpr PoleFall::Vector top{0, 0, 0.20};
    constexpr std::array<double, 2> lower{0.40, 0.40};
    const PoleSlipbaseUpper plate{{0.40, 0.40, 0.03}, 20};
    const auto make = [&] { return PoleFall(top, 0, {0.30, 0.30, 0.18}, mass, 0, 0, 0, std::nullopt, {}, plate); };
    auto yawing = make();
    constexpr double travel = 0.0126, rate = 2.0;
    const PoleSlipbaseClamps yaw_clamps{0, travel, 0.05, {{{0.16, 0}, 1000}, {{0, -0.08}, 1000}}};
    yawing.set_slipbase(top, 0, lower, yaw_clamps);
    yawing.set_planar_velocity(0, 0, rate);
    for (int i = 0; i < 25; ++i) yawing.advance(step);
    auto fork = yawing;
    for (int i = 0; i < 30; ++i) {
        yawing.advance(step);
        fork.advance(step);
    }
    const auto& exits = yawing.slipbase_clamp_history()->exit_s;
    require(exits[0] && exits[1] && *exits[0] < *exits[1] &&
        std::abs(*exits[0] - 2 * std::asin(travel / (2 * 0.16)) / rate) < 3e-4 &&
        std::abs(*exits[1] - 2 * std::asin(travel / (2 * 0.08)) / rate) < 3e-4,
        "each clamp loses its own capture travel inside the substep as the upper plate rotates");
    require(yawing.center() == fork.center() && exits == fork.slipbase_clamp_history()->exit_s,
        "copying a partly disengaged slipbase preserves its independent exits");

    auto lifting = make();
    constexpr double lift_speed = 0.20, preload = 5000, dt = 0.0005;
    lifting.set_slipbase(top, 0, lower, PoleSlipbaseClamps{0, 0.05, 0.01, {{{0, 0}, preload}}});
    lifting.set_spatial_motion({0, 0, lift_speed}, {});
    lifting.advance(dt);
    const auto& lift = *lifting.slipbase_clamp_history();
    require(std::abs(lift.hold_down_impulse_ns - preload * dt) < 1e-12 &&
        std::abs(lifting.velocity()[2] - (lift_speed - 9.81 * dt - preload * dt / mass)) < 1e-12 && !lift.exit_s[0],
        "a captured clamp opposes uplift with an impulse capped by its preload and interval");

    auto sliding = make(), bare = make();
    sliding.set_slipbase(top, 0, lower, PoleSlipbaseClamps{0.1, 0.04, 0.03, {{{0, 0}, 1000}}});
    bare.set_slipbase(top, 0, lower);
    sliding.set_spatial_motion({0.5, 0, 0}, {});
    bare.set_spatial_motion({0.5, 0, 0}, {});
    for (int i = 0; i < 85; ++i) {
        sliding.advance(step);
        bare.advance(step);
    }
    const auto& friction = *sliding.slipbase_clamp_history();
    require(friction.exit_s[0] && friction.friction_work_j > 3.8 && friction.friction_work_j < 4.2 &&
        sliding.velocity()[0] < bare.velocity()[0], "slip friction dissipates the force-times-capture-travel work");
    const double work = friction.friction_work_j;
    sliding.set_spatial_motion({-0.5, 0, 0}, {});
    for (int i = 0; i < 120; ++i) sliding.advance(step);
    require(friction.friction_work_j == work && !friction.engaged(), "an exited clamp stays disengaged if the plates overlap again");
    std::cout << "Slipbase clamps exit during yaw at " << *exits[0] << " and " << *exits[1]
        << " s; 0.04 m slip dissipates " << work << " J\n";
}

void slipbase_plate_friction_override() {
    using namespace junction;
    constexpr PoleFall::Vector top{0, 0, 0.20};
    constexpr std::array<double, 2> lower{0.40, 0.40};
    constexpr double road_mu = 0.8, speed = 1.0;
    const PoleSlipbaseUpper plate{{0.40, 0.40, 0.03}, 20};
    const auto make = [&] { return PoleFall(top, 0, {0.30, 0.30, 0.18}, mass, road_mu, 0, 0, std::nullopt, {}, plate); };
    const auto run = [&](std::optional<double> plate_friction) {
        auto pole = make();
        // The clamps carry no friction of their own here, so only the plate-to-plate contact can slow the slide.
        PoleSlipbaseClamps clamps{0, 0.9, 0.05, {{{0, 0}, 1000}}};
        clamps.plate_friction = plate_friction;
        pole.set_slipbase(top, 0, lower, clamps);
        pole.set_spatial_motion({speed, 0, 0}, {});
        for (int i = 0; i < 40; ++i) pole.advance(step);
        return std::pair{speed - pole.velocity()[0], 40 * step};
    };
    const auto [road_loss, time] = run(std::nullopt);
    const auto [steel_loss, same_time] = run(0.2);
    const auto [free_loss, free_time] = run(0.0);
    require(same_time == time && free_time == time, "the three runs cover the same interval");
    require(std::abs(road_loss - road_mu * 9.81 * time) < 0.05 * road_mu * 9.81 * time,
        "without a plate coefficient the support contact keeps the pole's ground friction");
    require(std::abs(steel_loss - 0.2 * 9.81 * time) < 0.05 * 0.2 * 9.81 * time,
        "a plate friction coefficient replaces the ground friction on the plate contact");
    require(free_loss < 1e-6, "a frictionless plate contact leaves the horizontal speed unchanged");
    // The plates keep sliding on each other after the last bolt has left its slot.
    auto exited = make();
    PoleSlipbaseClamps short_travel{0, 0.01, 0.05, {{{0, 0}, 1000}}};
    short_travel.plate_friction = 0.2;
    exited.set_slipbase(top, 0, lower, short_travel);
    exited.set_spatial_motion({speed, 0, 0}, {});
    for (int i = 0; i < 40; ++i) exited.advance(step);
    require(!exited.slipbase_clamp_history()->engaged(), "the short capture travel releases the bolt early in the run");
    require(std::abs(speed - exited.velocity()[0] - 0.2 * 9.81 * time) < 0.05 * 0.2 * 9.81 * time,
        "the plate friction coefficient still applies after every bolt has exited");

    std::cout << "Plate friction override over " << time << " s: speed loss " << road_loss << " (ground 0.8), "
        << steel_loss << " (plate 0.2), " << free_loss << " m/s (plate 0)\n";
}

}  // namespace

int main() {
    try {
        elevated_support();
        compliant_pole_ground();
        two_axis_pole_bending();
        shallow_drop();
        tip_first();
        tip_strike_with_base_supported();
        tapered_mast();
        upright_tapered_contacts();
        mapped_crossfall();
        mapped_crest_under_shaft();
        tapered_tip_clearance();
        spatial_roof_support();
        cantilevered_pole_mass();
        shaped_pole_housing();
        tubular_pole_arm();
        finite_slipbase_support();
        moving_slipbase_upper_plate();
        slipbase_clamp_exit_and_friction();
        slipbase_plate_friction_override();
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
