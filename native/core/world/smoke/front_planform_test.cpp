#include "sweep.h"
#include "articulation_contact.h"
#include "spatial_vector.h"
#include "world.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <stdexcept>

namespace {

using junction::FrontPlanform;
using junction::SweepBody;
using junction::SweepResult;

void near(double actual, double expected, double tolerance, const char* context) {
    if (!(std::abs(actual - expected) <= tolerance)) {
        std::cerr.precision(16);
        std::cerr << context << ": got " << actual << ", expected " << expected << '\n';
        throw std::runtime_error(context);
    }
}

SweepResult hit(const SweepBody& a, const SweepBody& b) {
    SweepResult result{};
    if (!junction::sweep_shape(a, {}, b, {}, 1, result)) throw std::runtime_error("expected a native sweep contact");
    return result;
}

void profiled_sprung_shell() {
    using namespace junction;
    using namespace junction::spatial;
    const FrontPlanform corners{0.35, 0.28};
    const auto outline = corners.outline(4, 2, {});
    const std::vector<FrontPlanformBand> loft_rows{{0.60, corners}, {1.50, corners, 1.2}};
    const auto loft_bands = front_sweep_bands(corners, loft_rows, 4, 2, 1.5, {});
    SweepBody body{0, 0, 0, 0, 10, 0, 0, 0, 4, 2, 1.5, false, outline.data(), outline.size() / 2, &loft_bands};
    const auto loft = make_spatial_front(body, loft_rows.size());
    const auto shell = make_profiled_sprung_chassis(body, &loft, nullptr, 0.24, 0.02);
    SpatialContactShape moving{body};
    moving.sprung_chassis = SprungChassisPose{0, 0, 0, 0, 0.58, 0, 0};
    moving.crush_pieces = &shell;
    auto high = SweepBody{5, 0, 1.15, 0, 0, 0, 0, 0, 0.04, 0.06, 0.10, false, nullptr, 0};
    SweepResult hit{};
    if (!sweep_spatial_boxes(moving, {high}, 1, hit)) throw std::runtime_error("the narrow high target must reach the sloped front");
    constexpr double slope = 1.2 / 0.90;
    near(hit.time, (5 - 0.02 - (2 - slope * (1.15 - 0.60))) / 10, 2e-6, "hood setback controls a high contact through the sprung hull");
    near(*hit.normal_z / hit.normal.x, slope, 1e-9, "a high contact follows the authored sloping face");
    high.z = 0.36;
    if (!sweep_spatial_boxes(moving, {high}, 1, hit)) throw std::runtime_error("the low target must reach the bumper");
    near(hit.time, 0.298, 2e-6, "a low contact still sees the bumper");

    const std::vector<FrontPlanformBand> recessed{{0.65, corners, 0, {{0.18, 0.45, 0.22}}}, {1.5, corners, 0.8}};
    const auto recess_bands = front_sweep_bands(corners, recessed, 4, 2, 1.5, {});
    body.front_bands = &recess_bands;
    const auto pieces = make_profiled_sprung_chassis(body, nullptr, nullptr, 0.24, 0.02);
    moving.body = body;
    moving.crush_pieces = &pieces;
    moving.sprung_chassis = SprungChassisPose{0.15, -0.12, 0, 0, 0.58, 0, 0, 0.16, 0, {0.07, -0.03}};
    const auto axes = sprung_chassis_axes(0, 0.15, -0.12);
    const auto probe = [&](Vector point) {
        const auto rotated = add({0.07, -0.03, 0.74}, add(scale(axes[0], point[0] - 0.07),
            add(scale(axes[1], point[1] + 0.03), scale(axes[2], point[2] - 0.58))));
        return SpatialContactShape{{rotated[0], rotated[1], rotated[2] - 0.01, 0,
            0, 0, 0, 0, 0.02, 0.02, 0.02, false, nullptr, 0}};
    };
    if (overlap_spatial_boxes(moving, probe({1.90, 0, 0.44}), hit) ||
        !overlap_spatial_boxes(moving, probe({1.74, 0, 0.44}), hit) ||
        !overlap_spatial_boxes(moving, probe({1.90, 0.51, 0.44}), hit)) {
        throw std::runtime_error("the recess and its shoulders must follow the same pitch, roll and heave");
    }
    if (overlap_spatial_boxes(moving, probe({1.50, 0, 0.22}), hit)) {
        throw std::runtime_error("the inclined underside must leave room below the profiled chassis");
    }

    const std::vector<FrontPlanformBand> offset_rows{{0.65, corners, 0, {{0.10, 0.20, 0.22, 0.36}}}, {1.5, corners, 0.8}};
    const auto offset_bands = front_sweep_bands(corners, offset_rows, 4, 2, 1.5, {});
    body.front_bands = &offset_bands;
    moving.body = body;
    const auto offset_shell = make_profiled_sprung_chassis(body, nullptr, nullptr, 0.24, 0.02);
    moving.crush_pieces = &offset_shell;
    if (overlap_spatial_boxes(moving, probe({1.90, 0.36, 0.44}), hit) ||
        !overlap_spatial_boxes(moving, probe({1.74, 0.36, 0.44}), hit) ||
        !overlap_spatial_boxes(moving, probe({1.90, 0, 0.44}), hit)) {
        throw std::runtime_error("the pitched recess floor must follow the authored lateral offset");
    }
    body.front_bands = &recess_bands;
    moving.body = body;
    moving.sprung_chassis = SprungChassisPose{0, 0, 0, 0, 0.58, 0, 0, -0.24};
    const auto level_shell = make_profiled_sprung_chassis(body, nullptr, nullptr, 0.24, 0);
    moving.crush_pieces = &level_shell;
    std::array<SweepResult, 8> supports;
    const auto count = sprung_chassis_flat_road_contacts(moving, 0, supports);
    const auto [rear, front] = std::minmax_element(supports.begin(), supports.begin() + count,
        [](const auto& a, const auto& b) { return a.x < b.x; });
    if (count < 4 || !(rear->x < -1.9 && front->x > 1.9)) {
        throw std::runtime_error("the compound road manifold must retain support at both ends of the body");
    }
    std::cout << "Sprung front loft: high and low witnesses, pitched recess, inclined underside, and compound ground support verified\n";
}

void offset_recess() {
    using namespace junction;
    const FrontPlanform corners{0.24, 0.30};
    constexpr double offset = 0.38, depth = 0.22, inner = 0.10, mouth = 0.20;
    for (const double side : {-1.0, 1.0}) {
        const std::vector<FrontPlanformBand> rows{{0.60, corners, 0, {{inner, mouth, depth, side * offset}}}};
        const auto bands = front_sweep_bands(corners, rows, 4, 2, 1.4, {});
        SweepBody car{0, 0, 0, 0, 10, 0, 0, 0, 4, 2, 1.4, false, nullptr, 0, &bands};
        SweepBody target{5, 0, 0.2, 0, 0, 0, 0, 0, 0.04, 0.04, 0.12, false, nullptr, 0};
        near(hit(car, target).time, 0.298, 1e-8, "offset recess leaves the vehicle centerline on the bumper");
        target.y = side * offset;
        const auto floor = hit(car, target);
        near(floor.time, 0.320, 1e-8, "offset recess delays contact by 22 ms at 10 m/s");
        near(floor.y, target.y, 1e-12, "offset floor applies the impulse at its own lateral station");
        near(bands.front().front_x_at(target.y), 2 - depth, 1e-12, "section lookup follows the offset floor");
        constexpr double slope = depth / (mouth - inner);
        for (const double ramp_side : {-1.0, 1.0}) {
            target.y = side * offset + ramp_side * 0.14;
            const auto ramp = hit(car, target);
            const double x = 2 - depth + slope * (0.16 - inner);
            near(ramp.time, (5 - 0.02 - x) / 10, 3e-7, "shifted recess wall meets the target at the outer corner");
            near(ramp.normal.y, -ramp_side * slope / std::hypot(1.0, slope), 1e-10, "each wall points toward the shifted floor");
            near(bands.front().front_x_at(side * offset + ramp_side * 0.16), x, 1e-12, "section lookup matches the ramp sweep");
        }
        target.y = side * 0.10;
        target.width = 1.28;
        const auto shoulders = hit(car, target);
        near(shoulders.width, 0.88, 1e-10, "offset opening leaves disjoint shoulder width");
        near(shoulders.y, -side * 0.024 / 0.88, 1e-10, "unequal shoulders shift the resultant moment arm");

        LongitudinalCrush crush;
        crush.localized = true;
        crush.add_shortening(true, 2, LongitudinalCrush::LateralSpan{side * offset - 0.035, side * offset + 0.035}, 0.12, 1);
        const auto shortened = front_sweep_bands(corners, rows, 4, 2, 1.4, crush);
        car.front_bands = &shortened;
        target.width = 0.04;
        target.y = side * offset;
        near(hit(car, target).time, 0.332, 1e-8, "local shortening adds to the offset recess");
        target.y = 0;
        near(hit(car, target).time, 0.298, 1e-8, "local shortening preserves the unhit centerline");
    }
    std::cout << "Offset recess: both mirrors, floor, ramps and unequal shoulder load verified\n";
}

void height_bands() {
    const FrontPlanform base{0.16, 0.20}, upper{0.48, 0.38};
    const std::vector<junction::FrontPlanformBand> spec{{0.6, base, 0}, {1.2, upper, 0.25}};
    const auto bands = junction::front_sweep_bands(base, spec, 4, 2, 1.45, {});
    const auto damaged = junction::front_sweep_bands(base, spec, 4, 2, 1.45, {0.3, 0.1});
    SweepBody car{0, 0, 0, 0, 10, 0, 0, 0, 4, 2, 1.45, false, nullptr, 0, &bands};
    SweepBody target{5, 0, 0.25, 0, 0, 0, 0, 0, 0.04, 0.04, 0.12, false, nullptr, 0};
    const auto low = hit(car, target);
    target.z = 0.88;
    const auto high = hit(car, target);
    near(high.time - low.time, 0.025, 1e-8, "upper nose setback delays central contact");
    near(high.z, target.z + target.height / 2, 1e-12, "upper contact height");
    near(high.normal.x, 1, 1e-12, "upper central normal");
    car.front_bands = &damaged;
    near(hit(car, target).time, high.time + 0.03, 1e-7, "permanent crush updates the upper outline");
    car.front_bands = &bands;

    target.y = 0.94;
    const auto left = hit(car, target);
    target.y = -0.94;
    const auto right = hit(car, target);
    near(right.time, left.time, 1e-9, "elevated mirror time");
    near(right.normal.y, -left.normal.y, 1e-10, "elevated mirror normal");
    if (!(left.time > high.time && left.normal.y > 0.2)) throw std::runtime_error("expected the elevated corner to turn the normal");

    target.z = 0.55;  // Both bands can touch the obstruction; the bumper reaches it first.
    target.y = 0;
    const auto across = hit(car, target);
    near(across.time, low.time, 1e-8, "first band wins");
    near(across.z, 0.575, 1e-12, "witness comes from the winning vertical overlap");
    target.z = 1.31;
    near(hit(car, target).time, low.time, 1e-8, "undeclared roof interval uses the base outline");

    target.x = 2.02;
    target.z = 1.452;
    target.vz = -2;
    SweepResult entry;
    if (!junction::sweep_convex(car, target, 0.002, 1e-6, entry)) throw std::runtime_error("expected height entry during a short substep");
    near(entry.time, 0.001, 1e-8, "continuous vertical slab entry");

    car.x = 3.24;
    target.x = 5;
    target.z = 0.88;
    target.vz = 0;
    SweepResult overlap;
    if (!junction::overlap_shape(car, {}, target, {}, overlap)) throw std::runtime_error("expected an overlap in the upper band");
    junction::shape_contact_point(car, {}, target, {}, overlap);
    near(overlap.depth, 0.01, 1e-10, "overlap uses upper outline rather than the bumper");
    near(overlap.z, target.z + target.height / 2, 1e-12, "overlap witness retains elevation");
    std::cout << "Height bands delay the centered upper contact by " << (high.time - low.time) * 1000
              << " ms and enter a moving vertical slab at " << entry.time * 1000 << " ms\n";
}

void recessed_bumper() {
    const FrontPlanform base{0.24, 0.30};
    const junction::FrontPlanformBand::CenterRecess recess{0.18, 0.45, 0.22};
    const std::vector<junction::FrontPlanformBand> spec{{0.6, base, 0, recess}};
    const auto bands = junction::front_sweep_bands(base, spec, 4, 2, 1.4, {});
    SweepBody car{0, 0, 0, 0, 10, 0, 0, 0, 4, 2, 1.4, false, nullptr, 0, &bands};
    SweepBody target{5, 0, 0.2, 0, 0, 0, 0, 0, 0.04, 0.04, 0.12, false, nullptr, 0};
    const auto inside = hit(car, target);
    near(inside.time, 0.320, 1e-8, "narrow obstacle enters the center recess");
    near(inside.normal.x, 1, 1e-12, "recess floor has a forward normal");
    near(inside.y, 0, 1e-12, "center contact moment arm");
    near(bands[0].front_x_at(0), 1.78, 1e-12, "center contour agrees with the swept geometry");

    target.y = 0.31;
    const auto ramp = hit(car, target);
    const double slope = recess.depth / (recess.mouth_half_width - recess.inner_half_width);
    near(ramp.time, (5 - 0.02 - (1.78 + slope * (0.33 - 0.18))) / 10, 2e-7,
        "the target's outer corner meets the sloped recess wall");
    near(ramp.normal.y, -slope / std::hypot(1.0, slope), 1e-10, "recess wall points toward the center");
    near(bands[0].front_x_at(0.33), 1.78 + slope * (0.33 - 0.18), 1e-12,
        "ramp contour agrees with the swept geometry");
    target.y = -target.y;
    const auto mirror = hit(car, target);
    near(mirror.time, ramp.time, 1e-10, "mirrored recess wall contact time");
    near(mirror.normal.y, -ramp.normal.y, 1e-10, "mirrored recess wall normal");

    target.y = 0;
    target.width = 1.4;
    const auto across = hit(car, target);
    near(across.time, 0.298, 1e-8, "wide obstacle meets both forward shoulders");
    near(across.width, 0.5, 1e-9, "disjoint contact width excludes the open recess");
    near(across.y, 0, 1e-10, "two shoulders have a centered resultant");
    const auto reversed = hit(target, car);
    near(reversed.width, across.width, 1e-10, "body order preserves the disjoint contact width");
    near(reversed.y, across.y, 1e-10, "body order preserves the resultant");
    near(reversed.normal.x, -across.normal.x, 1e-10, "body order reverses the normal");

    car.x = 3.05;
    target.width = 0.04;
    SweepResult overlap{};
    if (junction::overlap_shape(car, {}, target, {}, overlap)) throw std::runtime_error("the open recess must have no overlap");
    car.x = 3.21;
    if (!junction::overlap_shape(car, {}, target, {}, overlap)) throw std::runtime_error("the target penetrates the recess floor");
    near(overlap.depth, 0.01, 1e-12, "overlap is measured at the recess floor");
    junction::shape_contact_point(car, {}, target, {}, overlap);
    near(overlap.y, 0, 1e-12, "overlap witness stays on the recess center");

    car.x = 0;
    target.z = 0.8;
    near(hit(car, target).time, across.time, 1e-10, "unmodified band keeps the original roof outline");
    const auto shortened = junction::front_sweep_bands(base, spec, 4, 2, 1.4, {0.2, 0});
    car.front_bands = &shortened;
    target.z = 0.2;
    near(hit(car, target).time, inside.time + 0.02, 1e-8, "recess remains in the permanently shortened front");
    car.x = 3.21;
    if (junction::overlap_shape(car, {}, target, {}, overlap)) throw std::runtime_error("shortening opens the old overlap");
    car.x += 0.2;
    if (!junction::overlap_shape(car, {}, target, {}, overlap)) throw std::runtime_error("shortened recess can be reached again");
    near(overlap.depth, 0.01, 1e-12, "shortened overlap is still measured at the recess floor");
    std::cout << "Recess delays narrow contact by " << (inside.time - across.time) * 1000
              << " ms, with " << across.width << " m of combined shoulder contact\n";
}

void continuous_front() {
    const FrontPlanform base{0.24, 0.30};
    constexpr double shoulder = 0.6, roof = 1.3, setback = 0.44, speed = 10, z = 0.85;
    const std::vector<junction::FrontPlanformBand> spec{{shoulder, base, 0}, {roof, base, setback}};
    const auto outline = base.outline(4, 2, {});
    const auto bands = junction::front_sweep_bands(base, spec, 4, 2, roof, {});
    SweepBody car{0, 0, 0, 0, speed, 0, 0, 0, 4, 2, roof, false, outline.data(), outline.size() / 2, &bands};
    const auto hull = junction::make_spatial_front(car, spec.size());
    if (hull.points.size() < 8 || hull.face_normals.size() < 4) throw std::runtime_error("expected a convex spatial front");
    junction::SpatialContactShape profiled{car, std::nullopt, std::nullopt, nullptr, std::nullopt, &hull};
    junction::SpatialContactShape obstacle{{5, 0, z, 0, 0, 0, 0, 0, 0.04, 0.08, 0.10, false, nullptr, 0}};
    SweepResult contact;
    if (!junction::sweep_spatial_boxes(profiled, obstacle, 1, contact)) throw std::runtime_error("expected sloped front hit");
    const double slope = setback / (roof - shoulder), scale = std::hypot(1.0, slope);
    const double time = (5 - 0.02 - (2 - slope * (z - shoulder))) / speed;
    near(contact.time, time, 2e-7, "continuous sloped nose contact");
    near(contact.normal.x, 1 / scale, 1e-8, "sloped nose longitudinal normal");
    near(contact.normal_z.value(), slope / scale, 1e-8, "sloped nose vertical normal");
    near(contact.z, z, 1e-6, "contact is at the obstacle lower edge");
    near(contact.y, 0, 1e-8, "contact is centered in the common transverse patch");
    near(contact.width, 0.08, 1e-6, "sloped face clips the obstacle edge");
    profiled.body.x = time * speed + 0.012;
    if (!junction::overlap_spatial_boxes(profiled, obstacle, contact)) throw std::runtime_error("expected intersecting sloped shapes");
    near(contact.depth, 0.012 / scale, 1e-8, "sloped penetration along its face normal");

    profiled.body.x = profiled.body.vx = 0;
    obstacle.body.x = 1.8;
    obstacle.body.z = 1.4;
    obstacle.body.vz = -2;
    const double vertical = (1.4 - (shoulder + (2 - (1.8 - 0.02)) / slope)) / 2;
    if (!junction::sweep_spatial_boxes(obstacle, profiled, 0.5, contact)) throw std::runtime_error("expected descending obstacle to meet the sloped front");
    near(contact.time, vertical, 2e-6, "vertical approach to the sloped face");
    near(contact.normal_z.value(), -slope / scale, 1e-8, "reverse collision normal");
    std::cout << "Spatial nose hits at " << time * 1000 << " ms (analytic); vertical normal "
              << slope / scale << ", descending approach " << contact.time * 1000 << " ms\n";
}

void localized_secondary_impact() {
    constexpr double length = 4, width = 2, height = 1.4, speed = 10;
    junction::LongitudinalCrush crush{0.30, 0.20};
    crush.localized = true;
    crush.contact_spans[0] = junction::LongitudinalCrush::LateralSpan{-0.45, 0.15};
    crush.contact_spans[1] = junction::LongitudinalCrush::LateralSpan{0.20, 0.65};
    const auto bands = junction::localized_box_bands(length, width, height, crush);
    SweepBody car{0, 0, 0, 0, speed, 0, 0, 0, length, width, height, false, nullptr, 0, &bands};
    SweepBody target{5, 0, 0.2, 0, 0, 0, 0, 0, 0.04, 0.04, 0.12, false, nullptr, 0};
    const auto center = hit(car, target);
    near(center.time, 0.328, 1e-8, "secondary hit reaches the locally shortened face");
    target.y = 0.80;
    const auto shoulder = hit(car, target);
    near(shoulder.time, 0.298, 1e-8, "unhit shoulder keeps its original position");
    target.y = 0.30;
    const auto ramp = hit(car, target);
    near(ramp.time, 0.311, 1e-7, "secondary hit reaches the transition first at its outer edge");
    near(ramp.normal.x, 1 / std::sqrt(2.0), 1e-10, "sloped face supplies longitudinal normal");
    near(ramp.normal.y, -1 / std::sqrt(2.0), 1e-10, "sloped face supplies transverse normal");
    const auto reverse = hit(target, car);
    near(reverse.time, ramp.time, 1e-10, "localized contact is independent of body ordering");
    near(reverse.normal.y, -ramp.normal.y, 1e-10, "reverse sweep flips the ramp normal");

    car.x = 3.08;
    target.y = 0;
    SweepResult overlap;
    if (junction::overlap_shape(car, {}, target, {}, overlap)) throw std::runtime_error("the open localized recess must not overlap");
    target.y = 0.8;
    if (!junction::overlap_shape(car, {}, target, {}, overlap)) throw std::runtime_error("the untouched shoulder must still overlap");

    car.x = car.vx = 0;
    target.x = -5;
    target.y = 0.4;
    target.vx = speed;
    near(hit(car, target).time, 0.318, 1e-8, "rear imprint has its own lateral interval");
    target.y = -0.4;
    near(hit(car, target).time, 0.298, 1e-8, "opposite rear shoulder retains its original contact time");
    const FrontPlanform corners{0.24, 0.30};
    const std::vector<junction::FrontPlanformBand> recessed{{0.6, corners, 0, {{0.18, 0.45, 0.22}}}};
    const auto profiled = junction::front_sweep_bands(corners, recessed, length, width, height, crush);
    near(profiled.front().front_x_at(0), 1.48, 1e-12, "localized crush adds to an authored recess");
    near(profiled.front().front_x_at(0.6), 2.0, 1e-12, "rounded but unhit shoulder retains its contour");
    std::cout << "Local crush changes secondary contact by " << (center.time - shoulder.time) * 1000 << " ms" << std::endl;
}

void spatial_local_crush() {
    constexpr double length = 4, width = 2, height = 1.4, speed = 10;
    junction::LongitudinalCrush crush{0.30, 0};
    crush.localized = true;
    crush.contact_spans[0] = junction::LongitudinalCrush::LateralSpan{-0.35, 0.15};
    const SweepBody body{0, 0, 0, 0, 0, 0, 0, 0, length, width, height, false, nullptr, 0};
    const auto pieces = junction::make_spatial_crush(body, crush);
    if (pieces.size() < 2) throw std::runtime_error("expected distinct crush sections");
    junction::SpatialContactShape car{body};
    car.crush_pieces = &pieces;
    junction::SpatialContactShape probe{{1.83, 0, 1.62, 0, 0, 0, -2, 0, 0.04, 0.04, 0.08, false, nullptr, 0}};
    SweepResult hit;
    if (junction::sweep_spatial_boxes(car, probe, 1, hit)) throw std::runtime_error("overhead probe should pass through the local gap");
    probe.body.y = 0.75;
    if (!junction::sweep_spatial_boxes(car, probe, 1, hit)) throw std::runtime_error("untouched roof edge should arrest a descending probe");
    near(hit.time, 0.11, 5e-7, "descending probe reaches the roof height");
    near(hit.normal_z.value(), 1, 1e-12, "roof normal");
    near(hit.z, height, 1e-6, "roof witness height");

    probe.body.x = 1.90;
    probe.body.y = 0;
    probe.body.z = 0.3;
    probe.body.vy = 2;
    probe.body.vz = 0;
    if (!junction::sweep_spatial_boxes(car, probe, 1, hit)) throw std::runtime_error("expected a transverse impact with the exposed wall");
    near(hit.time, 0.155, 8e-7, "transverse probe passes the seam and reaches the actual wall");
    near(hit.normal.y, -1 / std::sqrt(2.0), 1e-10, "wall normal points into the open gap");

    // The roof at mid-length is unbroken. A centered contact spanning a lateral
    // tessellation boundary must keep its full witness in either body order.
    constexpr double yaw = 0.71, lateral = -0.35;
    const double c = std::cos(yaw), s = std::sin(yaw);
    car.body.yaw = yaw;
    probe.body.x = -s * lateral;
    probe.body.y = c * lateral;
    probe.body.yaw = yaw;
    probe.body.width = 0.2;
    probe.body.z = 1.62;
    probe.body.vy = 0;
    probe.body.vz = -2;
    SweepResult reversed;
    if (!junction::sweep_spatial_boxes(car, probe, 1, hit) || !junction::sweep_spatial_boxes(probe, car, 1, reversed)) {
        throw std::runtime_error("roof support is continuous across the piece boundary");
    }
    near(-s * hit.x + c * hit.y, lateral, 1e-10, "roof centroid joins both sides of the seam");
    near(reversed.time, hit.time, 1e-10, "vertical contact time survives pair order");
    near(reversed.x, hit.x, 1e-10, "pair order preserves joined witness x");
    near(reversed.y, hit.y, 1e-10, "pair order preserves joined witness y");
    near(reversed.normal_z.value(), -hit.normal_z.value(), 1e-12, "pair order reverses the vertical normal");
    probe.body.z = height - 0.01;
    if (!junction::overlap_spatial_boxes(car, probe, hit)) throw std::runtime_error("roof overlap must be detected on both sides of the seam");
    near(hit.depth, 0.01, 1e-12, "roof overlap depth");
    near(-s * hit.x + c * hit.y, lateral, 1e-10, "overlap centroid joins both sides of the seam");

    // Clip the original continuous sloped hull. At the upper probe the authored
    // surface was already behind the crush cap, so its oblique normal survives.
    const FrontPlanform corners{0.24, 0.3};
    constexpr double slope = 0.42 / 0.8;
    const std::vector<junction::FrontPlanformBand> bands{{0.6, corners, 0}, {height, corners, 0.42}};
    const auto profiled = junction::make_spatial_crush(body, crush, &corners, &bands);
    car.body = body;
    car.body.vx = speed;
    car.crush_pieces = &profiled;
    probe = {{5, 0, 0.3, 0, 0, 0, 0, 0, 0.04, 0.04, 0.09, false, nullptr, 0}};
    if (!junction::sweep_spatial_boxes(car, probe, 1, hit)) throw std::runtime_error("expected the new crush face to meet the lower probe");
    near(hit.time, 0.328, 1e-7, "lower probe meets the physical crush cap");
    near(hit.normal_z.value(), 0, 1e-12, "crush cap is vertical");
    probe.body.z = 1.25;
    if (!junction::sweep_spatial_boxes(car, probe, 1, hit)) throw std::runtime_error("expected retained slope to meet the upper probe");
    const double upper_face = length / 2 - slope * (1.25 - 0.6);
    near(hit.time, (5 - 0.02 - upper_face) / speed, 1e-7, "upper probe reaches the original continuous slope");
    near(hit.normal_z.value(), slope / std::hypot(1.0, slope), 1e-9, "retained slope has an upward normal component");
    std::cout << "Spatial crush keeps the roof seam continuous and preserves the upper slope normal "
              << hit.normal_z.value() << std::endl;
}

void profiled_pulse_footprint() {
    using namespace junction;
    constexpr double length = 4, width = 2, height = 1.4, shoulder = 0.6, setback = 0.42, z = 0.92;
    constexpr double slope = setback / (height - shoulder), recess = 0.40, side_speed = 1.2;
    const double nx = 1 / std::hypot(1.0, slope);
    const std::array normal{nx, 0.0, nx * slope};
    const double fascia = length / 2 - slope * (z - shoulder);
    const FrontPlanform corners{0.24, 0.30};
    const std::vector<FrontPlanformBand> bands{{shoulder, corners}, {height, corners, setback}};
    LongitudinalCrush damage;
    damage.localized = true;
    damage.add_shortening(true, width, LongitudinalCrush::LateralSpan{0.0, 0.35}, recess, 1);
    SpatialContactShape owner{{0, 0, 0, 0, 0, 0, 0, 0, length, width, height, false, nullptr, 0}};
    const auto pieces = make_spatial_crush(owner.body, damage, &corners, &bands);
    owner.crush_pieces = &pieces;

    SpatialContactShape probe{{fascia + 0.02, -0.46, z, 0, 0, side_speed, 0, 0, 0.04, 0.18, 0.08, false, nullptr, 0}};
    const auto face = spatial_contact_face(owner, probe, normal, {fascia, probe.body.y, z});
    if (!face || face->patches.size() < 2) throw std::runtime_error("retained fascia should be continuous at the lateral seam");
    near(spatial_face_geometry(*face, owner, probe)->gap, 0, 1e-9, "separation uses the locally loaded plane");
    // On the left ramp the cap depth is y + recess. It first clips the original slope
    // where that depth equals the authored setback at the probe's lower edge.
    const double edge = slope * (z - shoulder) - recess;
    const double exit = (edge - probe.body.y - probe.body.width / 2) / side_speed;
    if (!retains_spatial_contact_face(*face, owner, probe, exit - 1e-6) ||
        retains_spatial_contact_face(*face, owner, probe, exit + 1e-6)) {
        throw std::runtime_error("the support must end at the exposed edge of the old damage");
    }
    probe.body.y = -0.2;
    probe.body.width = 0.44;
    if (spatial_contact_face(owner, probe, normal, {fascia, -0.34, z})) {
        throw std::runtime_error("coplanar patches cannot fill the air above the crush profile");
    }
    std::cout << "Inclined contact crosses a tessellation seam and loses support at a real dent edge after "
              << exit * 1000 << " ms of lateral motion" << std::endl;
}

void tapered_cabin() {
    using namespace junction;
    constexpr double length = 4, width = 2, height = 1.5, shoulder = 0.6;
    const FrontPlanform corners{0.24, 0.3};
    const std::vector<FrontPlanformBand> rows{{shoulder, corners}, {height, corners, 0.20, {}, 0.30, 0.60}};
    const auto outline = corners.outline(length, width, {});
    const auto bands = front_sweep_bands(corners, rows, length, width, height, {});
    const SweepBody body{0, 0, 0, 0, 0, 0, 0, 0, length, width, height, false,
        outline.data(), outline.size() / 2, &bands};
    const auto loft = make_spatial_front(body, rows.size());
    const auto shell = make_profiled_sprung_chassis(body, &loft, nullptr, 0.24, 0);
    SpatialContactShape chassis{body};
    chassis.sprung_chassis = SprungChassisPose{0, 0, 0, 0, 0.58, 0, 0};
    chassis.crush_pieces = &shell;
    const auto probe = [](double x, double y, double z, double vx, double vy) {
        return SpatialContactShape{{x, y, z, 0, vx, vy, 0, 0, 0.02, 0.02, 0.02, false, nullptr, 0}};
    };
    SweepResult hit{};
    constexpr double side_slope = 0.30 / (height - shoulder);
    constexpr double rear_slope = 0.60 / (height - shoulder);
    for (double sign : {-1.0, 1.0}) {
        if (!sweep_spatial_boxes(chassis, probe(0, sign * 1.15, 1.2, 0, -sign), 1, hit)) {
            throw std::runtime_error("the high probe must contact the tapered side");
        }
        near(hit.time, 0.34, 2e-6, "upper cabin lateral clearance");
        near(*hit.normal_z / std::abs(hit.normal.y), side_slope, 1e-10, "sloping side normal");
    }
    if (!sweep_spatial_boxes(chassis, probe(-2.15, 0, 1.2, 1, 0), 1, hit)) {
        throw std::runtime_error("the high probe must contact the tapered rear");
    }
    near(hit.time, 0.54, 2e-6, "upper cabin rear clearance");
    near(*hit.normal_z / std::abs(hit.normal.x), rear_slope, 1e-10, "sloping rear normal");
    if (!sweep_spatial_boxes(chassis, probe(-2.15, 0, 0.45, 1, 0), 1, hit)) {
        throw std::runtime_error("the low probe must contact the original rear");
    }
    near(hit.time, 0.14, 2e-6, "lower rear retains its length");

    LongitudinalCrush crush{0, 0.30};
    crush.localized = true;
    crush.contact_spans[1] = LongitudinalCrush::LateralSpan{-0.40, 0.80};
    const auto damaged_bands = front_sweep_bands(corners, rows, length, width, height, crush);
    for (const auto& section : damaged_bands) {
        if (section.lower < shoulder) continue;
        if (section.recessed_boundary.empty()) throw std::runtime_error("expected a localized rear crush boundary");
        for (size_t i = 0; i < section.recessed_boundary.size(); i += 2) {
            if (section.recessed_boundary[i] < -1.4 - 1e-10 || std::abs(section.recessed_boundary[i + 1]) > 0.70 + 1e-10) {
                throw std::runtime_error("localized damage must stay inside the authored cabin section");
            }
        }
    }
    const auto damaged = make_spatial_crush(body, crush, &corners, &rows);
    chassis.sprung_chassis.reset();
    chassis.crush_pieces = &damaged;
    if (!sweep_spatial_boxes(chassis, probe(-2.15, 0, 1.2, 1, 0), 1, hit)) {
        throw std::runtime_error("localized crush must keep the sloping rear surface");
    }
    near(hit.time, 0.54, 2e-6, "localized lower crush preserves the sloping rear");
    std::cout << "Cabin side and rear contacts follow the loft; lower rear and localized damage retain the authored boundary\n";
}

void height_local_crush() {
    using junction::LongitudinalCrush;
    constexpr double height = 1.4, width = 2, length = 4;
    const SweepBody body{0, 0, 0, 0, 0, 0, 0, 0, length, width, height, false, nullptr, 0};
    LongitudinalCrush crush;
    crush.localized = true;
    const LongitudinalCrush::LateralSpan span{-0.4, 0.4};
    const std::array lower{0.20, 0.60}, upper{0.95, 1.25};
    crush.add_height_shortening(true, width, span, lower, 0.30, 0.5);
    near(crush.peak_across_height(true, width, span, lower), 0.30, 1e-12, "the struck level retains the dent");
    near(crush.peak_across_height(true, width, span, upper), 0, 1e-12, "unhit levels keep their original skin");
    const auto planar = junction::localized_box_bands(length, width, height, crush);
    near(planar[1].front_x_at(0), 1.70, 1e-12, "planar slice is compressed in the struck band");
    near(planar[2].front_x_at(0), 2, 1e-12, "planar slice above the strike is intact");
    const auto check_geometry = [&](const FrontPlanform* shape, const std::vector<junction::FrontPlanformBand>* bands) {
        const auto pieces = junction::make_spatial_crush(body, crush, shape, bands);
        junction::SpatialContactShape target{body};
        target.crush_pieces = &pieces;
        junction::SpatialContactShape probe{{2.8, 0, 0.3, 0, -1, 0, 0, 0, 0.06, 0.08, 0.08, false, nullptr, 0}};
        SweepResult hit, reversed;
        if (!junction::sweep_spatial_boxes(target, probe, 2, hit)) throw std::runtime_error("low probe should strike the dent");
        near(hit.time, 1.07, 1e-6, "lowest contact sees the 300 mm recess");
        probe.body.z = 0.96;
        if (!junction::sweep_spatial_boxes(target, probe, 2, hit) || !junction::sweep_spatial_boxes(probe, target, 2, reversed)) {
            throw std::runtime_error("high probe should strike the original front");
        }
        const double setback = shape ? (probe.body.z - 0.65) * 0.30 / (height - 0.65) : 0;
        near(hit.time, 0.77 + setback, 1e-6, "upper collision follows the untouched skin");
        near(hit.time, reversed.time, 1e-6, "height-local contact is independent of pair order");
        if (shape) return;
        probe.body.x = 1.85;
        probe.body.z = 0.30;
        probe.body.vx = 0;
        probe.body.vz = 1;
        if (!junction::sweep_spatial_boxes(target, probe, 1, hit)) throw std::runtime_error("the exposed underside should stop a rising probe");
        near(hit.time, 0.22, 1e-6, "probe can rise inside the gouge before striking its upper edge");
        near(hit.normal_z.value(), -1, 1e-8, "gouge exposes a downward face");
    };
    check_geometry(nullptr, nullptr);
    const FrontPlanform corners{0.24, 0.30};
    const std::vector<junction::FrontPlanformBand> bands{{0.65, corners, 0}, {height, corners, 0.30}};
    check_geometry(&corners, &bands);
    {
        auto both = crush;
        both.add_height_shortening(true, width, span, upper, 0.10, 0.5);
        const auto pieces = junction::make_spatial_crush(body, both, &corners, &bands);
        junction::SpatialContactShape target{body};
        target.crush_pieces = &pieces;
        const junction::SpatialContactShape probe{{2.8, 0, 0.96, 0, -1, 0, 0, 0, 0.06, 0.08, 0.08, false, nullptr, 0}};
        SweepResult hit;
        if (!junction::sweep_spatial_boxes(target, probe, 2, hit)) throw std::runtime_error("expected a hit on the locally shortened upper slope");
        near(hit.time, 0.77 + (0.96 - 0.65) * 0.30 / (height - 0.65) + 0.10, 1e-6,
            "crush depth moves the actual sloped surface behind its original position");
        near(hit.normal_z.value(), 0.4 / std::hypot(1.0, 0.4), 1e-9, "the localized deformation retains the slope of the skin");
        const auto planar_bands = junction::front_sweep_bands(corners, bands, length, width, height, both);
        const auto band = std::find_if(planar_bands.begin(), planar_bands.end(), [](const auto& slice) { return slice.lower == 0.95; });
        if (band == planar_bands.end()) throw std::runtime_error("expected an independent upper planar section");
        near(band->front_x_at(0), 1.60, 1e-12, "planar band shortening is relative to its own setback");
    }

    const std::array overlap{0.45, 0.80};
    crush.add_height_shortening(true, width, span, overlap, 0.25, 0.5);
    if (crush.height_layers.size() != 3) throw std::runtime_error("overlapping impressions must split the previous layer");
    near(crush.height_layers[0].profile.depth_at(true, width, 0), 0.30, 1e-12, "retained bottom");
    near(crush.height_layers[1].profile.depth_at(true, width, 0), 0.50, 1e-12, "overlap accumulates up to the material limit");
    near(crush.height_layers[2].profile.depth_at(true, width, 0), 0.25, 1e-12, "new, previously intact strip");
}

void separate_crush_imprints() {
    using namespace junction;
    constexpr double length = 4, width = 2, height = 1.5, speed = 10, limit = 0.28;
    const LongitudinalCrush::LateralSpan left{-0.78, -0.58}, right{0.54, 0.74};
    LongitudinalCrush crush;
    crush.localized = true;
    for (const bool forward : {true, false}) {
        crush.add_shortening(forward, width, left, 0.18, limit);
        near(crush.peak_in_contact(forward, width, right), 0, 1e-12, "unhit corner retains its full damage capacity");
        crush.add_shortening(forward, width, right, 0.12, limit);
        near(crush.depth_at(forward, width, -0.68), 0.18, 1e-12, "first imprint keeps its depth");
        near(crush.depth_at(forward, width, 0.64), 0.12, 1e-12, "second imprint receives its own depth");
        near(crush.depth_at(forward, width, 0), 0, 1e-12, "the space between distinct impacts remains intact");
    }
    const FrontPlanform corners{0.15, 0.25};
    const std::vector<FrontPlanformBand> spec{{0.6, corners}, {height, corners, 0.45, {}, 0.10, 0.30}};
    const auto outline = corners.outline(length, width, {});
    const auto bands = front_sweep_bands(corners, spec, length, width, height, crush);
    const SweepBody body{0, 0, 0, 0, 0, 0, 0, 0, length, width, height, false,
        outline.data(), outline.size() / 2, &bands};
    const auto pieces = make_spatial_crush(body, crush, &corners, &spec);
    const auto box_bands = localized_box_bands(length, width, height, crush);
    auto box = body;
    box.front_bands = &box_bands;
    const auto box_pieces = make_spatial_crush(box, crush);
    for (const auto* hull : {&pieces, &box_pieces}) {
        if (hull->empty()) throw std::runtime_error("the repeated imprints must form spatial pieces");
        SpatialContactShape car{body};
        car.crush_pieces = hull;
        for (const double side : {-1.0, 1.0}) {
            for (const auto& [y, depth] : std::array<std::array<double, 2>, 3>{{{-0.68, 0.18}, {0, 0}, {0.64, 0.12}}}) {
                const SweepBody probe{side * 5, y, 0.3, 0, -side * speed, 0, 0, 0, 0.04, 0.04, 0.04, false, nullptr, 0};
                SweepResult planar{}, spatial{};
                if (!sweep_shape(body, {}, probe, {}, 1, planar) || !sweep_spatial_boxes(car, {probe}, 1, spatial)) {
                    throw std::runtime_error("probe must see each imprint and the intervening panel");
                }
                near(planar.time, (5 - 0.02 - length / 2 + depth) / speed, 1e-7, "independent planar contact depth");
                near(spatial.time, planar.time, 3e-7, "spatial contact retains both imprints and the center");
            }
        }
    }
    crush.add_shortening(true, width, left, 0.20, limit);
    near(crush.depth_at(true, width, -0.68), limit, 1e-12, "overlapping hits accumulate to the material limit");
    near(crush.depth_at(true, width, 0.64), 0.12, 1e-12, "saturation preserves the other corner");
    crush.add_shortening(true, width, std::nullopt, 0.04, limit);
    near(crush.envelope(width).front, 0.04, 1e-12, "whole-face compression becomes the minimum retained depth");
    near(crush.depth_at(true, width, 0.64), 0.16, 1e-12, "whole-face compression adds to the existing imprint");
    std::cout << "Two offset imprints preserve the intervening panel in planar and spatial front and rear contacts\n";
}

void sprung_chassis_obstacle() {
    using namespace junction;
    constexpr double mass = 1300, speed = 10, length = 4, width = 2, height = 1.5;
    constexpr double lifted = 0.24, high_probe = 1.59, high_x = 1.533, slope = 0.6 / 0.9;
    constexpr double spring = 65000, damping = 3500, step = 0.002;
    constexpr double yaw_inertia = 1600, pitch_inertia = 1000, roll_inertia = 1600;
    const FrontPlanform corners{0.24, 0.3};
    const std::vector<FrontPlanformBand> bands{{0.6, corners}, {height, corners, 0.6}};
    struct Result {
        std::optional<std::array<double, physics_contact_stride>> contact;
        double pitch_rate;
        double roll_rate;
        double heave_rate;
    };
    const auto scenario = [&](double probe_z, double heave, bool sprung, double probe_y = 0) {
        const double obstacle_x = probe_z > height ? high_x : 2.4;
        const std::array<double, 2 * physics_body_stride> rows{
            1, 0, 0, 0, 0, speed, 0, 0, 0, length, width, height, 1 / mass, 1 / yaw_inertia, 0, -1, 0, 0.0, 0,
            1, obstacle_x, probe_y, probe_z, 0, 0, 0, 0, 0, 0.05, 0.06, 0.04, 0, 0, 1, -1, 0, 0.0, 0};
        PhysicsWorld world;
        world.set_ids({u"car", u"obstacle"});
        world.sync(rows.data());
        std::array<double, 2 * vehicle_input_stride> vehicle{};
        const std::array<double, 8> spec{1, mass, yaw_inertia, 1.3, 1.3, width, 1.5, 0.55};
        std::copy(spec.begin(), spec.end(), vehicle.begin());
        vehicle[21] = pitch_inertia;
        vehicle[24] = roll_inertia;
        world.sync_vehicles(vehicle.data());
        const VehicleAxleSuspension suspension{spring, spring, damping, damping};
        GuardrailVehicleGeometry geometry{0.62, 0.205, 1.28, 0.225, 0.6, 0.6, true, suspension};
        geometry.chassis_front_planform = sprung;
        world.set_front_planform(0, corners, bands, true);
        world.set_guardrail_vehicle_geometry(0, geometry);
        world.restore_guardrail_heave(0, {heave, 0});
        const std::array<double, 6> settings{};
        world.begin_step(0.2, 0, true, nullptr, 0, settings.data());
        const auto& events = world.step_world(probe_z > height ? 0.006 : 0.10, step, false);
        std::array<double, 2 * vehicle_output_stride> solved{};
        world.read_vehicles(solved.data());
        Result out{std::nullopt, solved[5], solved[7], world.guardrail_heave(0)->rate};
        for (std::size_t i = 5; i + physics_contact_stride <= events.size(); i += physics_contact_stride) {
            if (events[i + 10] <= 0 || events[i] > 1) continue;
            out.contact.emplace();
            std::copy_n(events.begin() + i, physics_contact_stride, out.contact->begin());
            break;
        }
        return out;
    };
    if (scenario(high_probe, lifted, false).contact) throw std::runtime_error("the upright control must clear the high obstacle");
    const auto upper = scenario(high_probe, lifted, true, 0.18);
    if (!upper.contact || (*upper.contact)[16] != physics_contact_spatial_box) {
        throw std::runtime_error("the raised sprung shell must collide with the high obstacle");
    }
    const auto& impact = *upper.contact;
    const double front = length / 2 - slope * (high_probe - lifted - 0.6);
    const double drop_rate = -step * 2 * spring * lifted / (mass + 2 * step * (damping + step * spring));
    near(impact[3], (high_x - 0.025 - front) / (speed + slope * drop_rate), 4e-7,
        "raised shell reaches the high probe on the authored slope");
    near(impact[26] / impact[7], slope, 1e-9, "spatial obstacle receives the sloped normal");
    const double arm_x = impact[4] - speed * impact[3], arm_y = impact[5];
    const double arm_z = impact[6] - (0.55 + lifted + drop_rate * impact[3]);
    const double yaw_arm = arm_x * impact[8] - arm_y * impact[7];
    const double roll_arm = arm_y * impact[26] - arm_z * impact[8];
    const double pitch_arm = arm_z * impact[7] - arm_x * impact[26];
    const double mobility = 1 / mass + yaw_arm * yaw_arm / yaw_inertia + roll_arm * roll_arm / roll_inertia +
        pitch_arm * pitch_arm / pitch_inertia;
    const double closing = speed * impact[7] + drop_rate * impact[26];
    near(impact[10], 1.2 * closing / mobility, 1e-5, "normal impulse includes the sprung body mobility");
    if (!(upper.pitch_rate > 0 && upper.roll_rate < 0 && upper.heave_rate < 0)) {
        throw std::runtime_error("oblique impact must transfer pitch, roll and heave to the suspension");
    }
    if (!scenario(0.12, 0, false).contact || scenario(0.12, 0, true).contact) {
        throw std::runtime_error("the shallow obstacle must pass under the floor of the sprung chassis");
    }
    const auto mid = scenario(0.42, 0, true);
    if (!mid.contact || std::abs(mid.pitch_rate) < 0.05 || std::abs((*mid.contact)[26]) > 1e-9) {
        throw std::runtime_error("the horizontal bumper impact must use its vertical suspension lever");
    }
    std::cout << "Sprung shell obstacle hit at " << impact[3] << " s, pitch, roll, and heave rates "
              << upper.pitch_rate << ", " << upper.roll_rate << ", " << upper.heave_rate << '\n';
}

void tapered_contact_patch() {
    constexpr double length = 4, width = 2, height = 1.4, shoulder = 0.6, speed = 10;
    const FrontPlanform lower{0.25, 0.24}, upper{0.65, 0.24};
    const std::vector<junction::FrontPlanformBand> spec{{shoulder, lower, 0}, {height, upper, 0}};
    const auto outline = lower.outline(length, width, {});
    const auto bands = junction::front_sweep_bands(lower, spec, length, width, height, {});
    const SweepBody car{0, 0, 0, 0, speed, 0, 0, 0, length, width, height, false, outline.data(), outline.size() / 2, &bands};
    const auto hull = junction::make_spatial_front(car, spec.size());

    // The clipped face spans z=0.7–1.3. Its inner edge is at y=0.2 and its width tapers from 0.5 to 0.2 m.
    constexpr double a = 0.5, b = 0.2, bottom = 0.7, patch_height = 0.6;
    constexpr double expected_lateral = 0.2 + (a * a + a * b + b * b) / (3 * (a + b));
    constexpr double expected_height = bottom + patch_height * (a + 2 * b) / (3 * (a + b));
    constexpr double clipping_tolerance = 5e-8;
    for (double yaw : {0.0, 0.61}) {
        const double c = std::cos(yaw), s = std::sin(yaw);
        for (double side : {-1.0, 1.0}) {
            junction::SpatialContactShape profiled{car, std::nullopt, std::nullopt, nullptr, std::nullopt, &hull};
            profiled.body.yaw = yaw;
            profiled.body.vx = c * speed;
            profiled.body.vy = s * speed;
            const junction::SpatialContactShape target{{5 * c - side * 0.5 * s, 5 * s + side * 0.5 * c, bottom,
                yaw, 0, 0, 0, 0, 0.04, 0.6, patch_height, false, nullptr, 0}};
            SweepResult hit{}, swapped{};
            if (!junction::sweep_spatial_boxes(profiled, target, 1, hit) ||
                !junction::sweep_spatial_boxes(target, profiled, 1, swapped)) {
                throw std::runtime_error("expected the asymmetric front patch to touch in either body order");
            }
            near(hit.time, 0.298, 2e-7, "tapered face contact time");
            near(hit.normal_z.value(), 0, 1e-8, "tapered bumper has a horizontal front normal");
            near(hit.z, expected_height, clipping_tolerance, "area centroid height of the clipped trapezoid");
            near(-s * hit.x + c * hit.y, side * expected_lateral, clipping_tolerance, "area centroid lateral lever arm");
            near(hit.width, a, clipping_tolerance, "width remains the full transverse contact extent");
            near(swapped.x, hit.x, clipping_tolerance, "body order preserves contact centroid x");
            near(swapped.y, hit.y, clipping_tolerance, "body order preserves contact centroid y");
            near(swapped.z, hit.z, clipping_tolerance, "body order preserves contact centroid z");
            near(swapped.normal.x, -hit.normal.x, 1e-8, "body order reverses the longitudinal normal");
            near(swapped.normal.y, -hit.normal.y, 1e-8, "body order reverses the lateral normal");
        }
    }
    std::cout << "Tapered contact patch area centroid: y=" << expected_lateral << " m, z=" << expected_height << " m\n";
}

}  // namespace

void tilted_piece_is_measured_at_each_height() {
    const junction::SpatialContactShape car{{0, 0, 0, 0, 0, 0, 0, 0, 4, 1.6, 1.4, false, nullptr, 0}};
    junction::SpatialContactShape post{{3, 0, 0, 0, 0, 0, 0, 0, 0.1, 0.1, 2, false, nullptr, 0}};
    post.tilt_pivot = junction::SpatialTiltPivot{{3, 0, 0}, {0.3, 0}, {0, 0}};
    const auto low = junction::spatial_piece_bounds(car, post, {0.2, 0.4});
    const auto high = junction::spatial_piece_bounds(car, post, {1.0, 1.2});
    const auto above = junction::spatial_piece_bounds(car, post, {3.0, 3.5});
    const auto axes = post.tilt_pivot->axes(0);
    const double slope = axes[2][0] / axes[2][2];
    if (low.size() != 1 || high.size() != 1 || !above.empty() || !(std::abs(slope) > 0.1) ||
        std::abs((high[0][0][0] - low[0][0][0]) - 0.8 * slope) > 1e-9 ||
        std::abs((low[0][0][1] - low[0][0][0]) - (high[0][0][1] - high[0][0][0])) > 1e-9 ||
        !junction::spatial_piece_bounds(car, post, {0.2, 0.4}, 1).empty()) {
        std::fprintf(stderr, "tilted piece slab bounds: low %zu high %zu above %zu\n", low.size(), high.size(), above.size());
        std::exit(1);
    }
    std::printf("Tilted piece: nose moves %.4f m between 0.3 and 1.1 m height\n", high[0][0][0] - low[0][0][0]);
}

// The inset moves the whole front shell back without moving the box or its tail.
void inset_front_keeps_the_box() {
    const double length = 3.8608, width = 1.524, inset = 0.474;
    const FrontPlanform plain{0.15, 0.06};
    FrontPlanform moved = plain;
    moved.front_inset = inset;
    // A setback beyond the unshifted limit keeps the same relative face once inset.
    for (const double setback : {0.0, 0.0762, 1.8542}) {
        for (const double depth : {0.0, 0.3}) {
            const junction::LongitudinalCrush crush{depth, 0};
            const auto before = plain.outline(length, width, crush, setback);
            const auto after = moved.outline(length, width, crush, setback);
            near(FrontPlanform::front_x_at(after, 0), FrontPlanform::front_x_at(before, 0) - inset, 1e-12,
                "inset face moves back by the inset");
            near(after[after.size() - 2], -length / 2, 1e-12, "inset leaves the tail at the box end");
        }
    }
}

// A rear outset moves only the tail of the collision shell, past the end of the box. The front face, mass and inertia stay.
void rear_outset_moves_only_the_tail() {
    using namespace junction;
    constexpr double length = 4, width = 1.6, height = 1.4, inset = 0.474, outset = 0.474, mass = 800, inertia = 1100;
    constexpr double front = length / 2 - inset, tail = -length / 2 - outset, gap = 0.01, speed = 1, depth = 0.3;
    FrontPlanform corners{0.15, 0.06, inset};
    corners.rear_outset = outset;
    const std::vector<FrontPlanformBand> bands{{0.6, corners}, {height, corners}};
    // Time until a small probe starting at (x, y) and moving at (vx, vy) first touches the parked car, or -1.
    const auto touch = [&](bool sprung, double x, double y, double vx, double vy, const LongitudinalCrush& crush) {
        const std::array<double, 2 * physics_body_stride> rows{
            1, 0, 0, 0, 0, 0, 0, 0, 0, length, width, height, 1 / mass, 1 / inertia, 0, -1, 0, 0.0, 0,
            1, x, y, 0.42, 0, vx, vy, 0, 0, 0.05, 0.06, 0.04, 1, 1, 0, -1, 0, 0.0, 0};
        PhysicsWorld world;
        world.set_ids({u"car", u"probe"});
        world.sync(rows.data());
        std::array<double, 2 * vehicle_input_stride> vehicle{};
        const std::array<double, 8> spec{1, mass, inertia, 0.7, 1.6, 1.4, 1.5, 0.55};
        std::copy(spec.begin(), spec.end(), vehicle.begin());
        vehicle[21] = 1000;
        vehicle[24] = 1600;
        world.sync_vehicles(vehicle.data());
        world.set_front_planform(0, corners, bands, sprung);
        if (sprung) {
            const VehicleAxleSuspension suspension{65000, 65000, 3500, 3500};
            GuardrailVehicleGeometry geometry{0.62, 0.205, 1.28, 0.225, 0.6, 0.6, true, suspension};
            geometry.chassis_front_planform = true;
            world.set_guardrail_vehicle_geometry(0, geometry);
        }
        if (crush.applied()) world.set_permanent_crush(0, crush);
        std::array<double, 2 * physics_body_stride> read{};
        world.read(read.data());
        for (const std::size_t field : {9U, 10U, 11U, 12U, 13U}) near(read[field], rows[field], 0, "box, mass and inertia");
        const std::array<double, 6> settings{};
        world.begin_step(0.2, 0, true, nullptr, 0, settings.data());
        const auto& events = world.step_world(0.02, 0.002, false);
        for (std::size_t i = 5; i + physics_contact_stride <= events.size(); i += physics_contact_stride) {
            if (events[i] <= 1 && events[i + 10] > 0) return events[i + 3];
        }
        return -1.0;
    };
    const LongitudinalCrush intact{};
    const LongitudinalCrush shortened{0, depth};
    LongitudinalCrush imprint{0, depth};
    imprint.localized = true;
    imprint.contact_spans[1] = LongitudinalCrush::LateralSpan{-0.3, 0.3};
    // Shallower than the shell's front inset, so a cut measured from the box end would miss it.
    LongitudinalCrush dent{depth, 0};
    dent.localized = true;
    dent.contact_spans[0] = LongitudinalCrush::LateralSpan{-0.3, 0.3};
    for (const bool sprung : {false, true}) {
        const double expected = gap / speed;
        near(touch(sprung, front + 0.025 + gap, 0, -speed, 0, intact), expected, 1e-6, "front face stays at the inset");
        near(touch(sprung, tail - 0.025 - gap, 0, speed, 0, intact), expected, 1e-6, "tail sits behind the box");
        // Beyond the box's own corner radius: only a widened broad phase can offer this pair.
        near(touch(sprung, tail + 0.1, width / 2 + 0.03 + gap, 0, -speed, intact), expected, 1e-6, "side of the added tail");
        near(touch(sprung, tail + depth - 0.025 - gap, 0, speed, 0, shortened), expected, 1e-6,
            "rear shortening starts at the extended tail");
        near(touch(sprung, tail + depth - 0.025 - gap, 0, speed, 0, imprint), expected, 1e-6,
            "rear imprint is cut from the extended tail");
        near(touch(sprung, front - depth + 0.025 + gap, 0, -speed, 0, dent), expected, 1e-6,
            "front imprint is cut from the inset face");
    }
    std::cout << "Rear outset: tail at " << tail << " m, front at " << front << " m" << std::endl;
}

int main() {
    tilted_piece_is_measured_at_each_height();
    try {
        const FrontPlanform geometry{0.36, 0.48};
        const auto outline = geometry.outline(4, 2, {});
        const auto shortened = geometry.outline(4, 2, {0.3, 0.1});
        const SweepBody rectangle{0, 0, 0, 0, 10, 0, 0, 0, 4, 2, 1.4, false, nullptr, 0};
        auto car = rectangle;
        car.outline = outline.data();
        car.vertex_count = outline.size() / 2;
        SweepBody target{5, 0, 0, 0, 0, 0, 0, 0, 0.04, 0.04, 1, false, nullptr, 0};
        const auto centered = hit(car, target);
        near(centered.time, hit(rectangle, target).time, 1e-8, "flat center time");
        near(centered.normal.x, 1, 1e-12, "center normal");

        target.y = 0.90;
        const auto offset = hit(car, target);
        const double local_y = target.y - target.width / 2;
        const double phase = (local_y - (1 - geometry.corner_width)) / geometry.corner_width;
        const double ideal_setback = geometry.corner_setback * (1 - std::sqrt(1 - phase * phase));
        near(offset.time, centered.time + ideal_setback / car.vx, 0.0005, "ellipse contact time");
        near(offset.time, centered.time + (2 - FrontPlanform::front_x_at(outline, local_y)) / car.vx,
            1e-6, "profile lookup uses the collision chords");
        if (!(offset.normal.x > 0.5 && offset.normal.y > 0.2)) throw std::runtime_error("expected an oblique corner normal");

        target.y = -target.y;
        const auto mirror = hit(car, target);
        near(mirror.time, offset.time, 1e-8, "mirror time");
        near(mirror.normal.x, offset.normal.x, 1e-10, "mirror longitudinal normal");
        near(mirror.normal.y, -offset.normal.y, 1e-10, "mirror lateral normal");
        car.outline = shortened.data();
        near(hit(car, target).time, mirror.time + 0.3 / car.vx, 1e-7, "curve remains after shortening");

        car.vx = 0;
        target.x = 0;
        target.y = 4;
        target.vy = -10;
        near(hit(car, target).time, (4 - 1 - target.width / 2) / 10, 1e-8, "side remains at nominal width");
        target.x = -5;
        target.y = target.vy = 0;
        target.vx = 10;
        near(hit(car, target).time, (5 - 1.9 - target.length / 2) / 10, 1e-8, "rear stays flat after shortening");
        height_bands();
        profiled_sprung_shell();
        recessed_bumper();
        offset_recess();
        continuous_front();
        localized_secondary_impact();
        spatial_local_crush();
        profiled_pulse_footprint();
        tapered_cabin();
        separate_crush_imprints();
        height_local_crush();
        sprung_chassis_obstacle();
        tapered_contact_patch();
        inset_front_keeps_the_box();
        rear_outset_moves_only_the_tail();
    } catch (const std::exception& failure) {
        std::cerr << failure.what() << '\n';
        return 1;
    }
}
