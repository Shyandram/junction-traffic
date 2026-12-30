#include "trailer_roll.h"
#include "contact.h"

#include <algorithm>
#include <cmath>

namespace junction {
namespace {

using Section = std::array<std::array<double, 2>, 4>;

std::array<double, 2> rotate_section(std::array<double, 2> point, double angle) noexcept {
    if (angle == 0) return point;
    const double c = std::cos(angle), s = std::sin(angle);
    return {point[0] * c - point[1] * s, point[0] * s + point[1] * c};
}

std::array<double, 2> roll_pivot(TrailerRollPhase phase, double angle, double track, double axis, double bank) noexcept {
    const std::array<double, 2> pivot = phase == TrailerRollPhase::suspension
        ? std::array{0.0, axis} : std::array{-std::copysign(track / 2, angle), 0.0};
    return rotate_section(pivot, bank);
}

Section rolled_section(const SweepBody& body, const TrailerRollState& roll) noexcept {
    const double sine = std::sin(roll.angle), cosine = std::cos(roll.angle);
    const double half = body.width / 2;
    Section section{{{-half, *roll.collision_floor}, {half, *roll.collision_floor},
        {half, body.height}, {-half, body.height}}};
    for (auto& [lateral, height] : section) {
        const double above_axis = height - roll.axis_height;
        height = roll.axis_height + roll.axis_offset[1] + lateral * sine + above_axis * cosine;
        lateral = roll.axis_offset[0] + lateral * cosine - above_axis * sine;
    }
    return section;
}

std::optional<Section> pitched_section(const SweepBody& body, const TractorSuspensionState& pitch, const ArticulationCab* cab) noexcept {
    double rear = -body.length / 2, front = body.length / 2;
    if (body.vertex_count) {
        rear = front = body.outline[0];
        for (std::size_t i = 1; i < body.vertex_count; ++i) {
            rear = std::min(rear, body.outline[2 * i]);
            front = std::max(front, body.outline[2 * i]);
        }
    }
    if (cab) rear = std::max(rear, cab->rear);
    if (!(front > rear)) return std::nullopt;
    const double sine = std::sin(pitch.pitch), cosine = std::cos(pitch.pitch);
    Section section{{{rear, *pitch.collision_floor}, {front, *pitch.collision_floor},
        {front, body.height}, {rear, body.height}}};
    for (auto& [forward, height] : section) {
        const double lever = height - pitch.pitch_axis_height;
        height = pitch.pitch_axis_height + pitch.heave + forward * sine + lever * cosine;
        forward = forward * cosine - lever * sine;
    }
    return section;
}

std::optional<std::array<double, 2>> clipped_section(const Section& section, std::size_t axis, double low, double high) noexcept {
    constexpr double inf = std::numeric_limits<double>::infinity();
    std::array<double, 2> span{inf, -inf};
    const auto include = [&](double value) {
        span[0] = std::min(span[0], value);
        span[1] = std::max(span[1], value);
    };
    const auto other = 1 - axis;
    for (std::size_t i = 0; i < section.size(); ++i) {
        const auto& a = section[i];
        const auto& b = section[(i + 1) % section.size()];
        if (a[axis] >= low && a[axis] <= high) include(a[other]);
        // Endpoints on either slab boundary are already included above.
        for (const double bound : {low, high}) {
            if (bound <= std::min(a[axis], b[axis]) || bound >= std::max(a[axis], b[axis])) continue;
            const double fraction = (bound - a[axis]) / (b[axis] - a[axis]);
            include(a[other] + fraction * (b[other] - a[other]));
        }
    }
    if (span[0] > span[1]) return std::nullopt;
    return span;
}

std::array<double, 2> section_heights(const Section& section) noexcept {
    const auto [minimum, maximum] = std::minmax_element(section.begin(), section.end(),
        [](const auto& a, const auto& b) { return a[1] < b[1]; });
    return {(*minimum)[1], (*maximum)[1]};
}

}  // namespace

std::array<double, 2> TrailerRollState::contact_pivot() const noexcept {
    return roll_pivot(phase, angle - road_bank, axle_track, axis_height, road_bank);
}

std::array<double, 3> TrailerRoadPitch::pivot(const TrailerRollState& roll) const noexcept {
    if (inverse_inertia) return {axle, 0, axis_height};
    if (roll.phase == TrailerRollPhase::suspension) return {axle, 0, 0};
    const auto [y, z] = roll.contact_pivot();
    return {axle, y, z};
}

std::array<double, 3> TrailerRoadPitch::direction(std::array<double, 3> local) const noexcept {
    const auto [x, z] = rotate_section({local[0], local[2]}, angle);
    return {x, local[1], z};
}

std::array<double, 3> TrailerRoadPitch::point(const TrailerRollState& roll, std::array<double, 3> local) const noexcept {
    const auto center = pivot(roll);
    const auto lever = direction({local[0] - center[0], local[1] - center[1], local[2] - center[2]});
    return {center[0] + lever[0], center[1] + lever[1], center[2] + lever[2]};
}

SweepBody trailer_roll_footprint(SweepBody body, const TrailerRollState& roll, double lower, double upper) noexcept {
    if (!roll.collision_floor) return body;
    const auto section = rolled_section(body, roll);
    const auto sides = clipped_section(section, 1, lower - body.z, upper - body.z);
    if (!sides) {
        body.width = body.height = 0;
        return body;
    }
    const auto [bottom, top] = section_heights(section);
    const double center = ((*sides)[0] + (*sides)[1]) / 2;
    const double dx = -center * std::sin(body.yaw), dy = center * std::cos(body.yaw);
    body.x += dx;
    body.y += dy;
    body.vx -= body.yaw_rate * dy;
    body.vy += body.yaw_rate * dx;
    body.width = (*sides)[1] - (*sides)[0];
    body.z += bottom;
    body.height = top - bottom;
    return body;
}

std::optional<std::array<double, 2>> trailer_roll_contact_heights(
    const SweepBody& body, const TrailerRollState& roll, double x, double y, double time, double lower, double upper) noexcept {
    const double z = body.z + body.vz * time;
    if (!roll.collision_floor) return std::array{z, z + body.height};
    const double yaw = body.yaw + body.yaw_rate * time;
    const double lateral = -(x - body.x - body.vx * time) * std::sin(yaw) +
        (y - body.y - body.vy * time) * std::cos(yaw);
    const auto section = rolled_section(body, roll);
    // The planar witness lies halfway through the contact gap or penetration.
    const auto sides = clipped_section(section, 1, lower - z, upper - z);
    if (!sides) return std::nullopt;
    const double on_body = std::clamp(lateral, (*sides)[0], (*sides)[1]);
    auto heights = clipped_section(section, 0, on_body, on_body);
    if (heights) {
        (*heights)[0] = std::clamp((*heights)[0] + z, lower, upper);
        (*heights)[1] = std::clamp((*heights)[1] + z, lower, upper);
    }
    return heights;
}

SweepBody tractor_pitch_footprint(SweepBody body, const TractorSuspensionState& pitch, double lower, double upper,
    const ArticulationCab* cab) noexcept {
    if (!pitch.collision_floor) return body;
    const auto section = pitched_section(body, pitch, cab);
    const auto ends = section ? clipped_section(*section, 1, lower - body.z, upper - body.z) : std::nullopt;
    if (!ends) {
        body.length = body.height = 0;
        return body;
    }
    const auto [bottom, top] = section_heights(*section);
    const double center = ((*ends)[0] + (*ends)[1]) / 2;
    const double dx = center * std::cos(body.yaw), dy = center * std::sin(body.yaw);
    body.x += dx;
    body.y += dy;
    body.vx -= body.yaw_rate * dy;
    body.vy += body.yaw_rate * dx;
    body.vz += pitch.heave_rate;
    body.length = (*ends)[1] - (*ends)[0];
    if (cab && cab->width) body.width = *cab->width;
    body.outline = nullptr;
    body.vertex_count = 0;
    body.use_outline_centroid = false;
    body.z += bottom;
    body.height = top - bottom;
    return body;
}

std::optional<std::array<double, 2>> tractor_pitch_contact_heights(
    const SweepBody& body, const TractorSuspensionState& pitch, double x, double y, double time, double lower, double upper,
    const ArticulationCab* cab) noexcept {
    const double z = body.z + body.vz * time;
    if (!pitch.collision_floor) return std::array{z, z + body.height};
    const double yaw = body.yaw + body.yaw_rate * time;
    const double forward = (x - body.x - body.vx * time) * std::cos(yaw) + (y - body.y - body.vy * time) * std::sin(yaw);
    auto predicted = pitch;
    predicted.heave += pitch.heave_rate * time;
    predicted.pitch += pitch.pitch_rate * time;
    const auto section = pitched_section(body, predicted, cab);
    const auto ends = section ? clipped_section(*section, 1, lower - z, upper - z) : std::nullopt;
    if (!ends) return std::nullopt;
    const double on_body = std::clamp(forward, (*ends)[0], (*ends)[1]);
    auto heights = clipped_section(*section, 0, on_body, on_body);
    if (heights) {
        (*heights)[0] = std::clamp((*heights)[0] + z, lower, upper);
        (*heights)[1] = std::clamp((*heights)[1] + z, lower, upper);
    }
    return heights;
}

TrailerRoll::TrailerRoll(const TrailerRollSpec& config, double axle_load, const TrailerRollState& previous, double width,
    double height, bool road_contacts)
    : angle(previous.angle - previous.road_bank), rate(previous.rate), spec_(config), axle_load_(axle_load),
      moment_limit_(axle_load * spec_.track / 2), phase_(previous.phase), road_contacts_(road_contacts), road_bank_(previous.road_bank) {
    if (!spec_.center_of_mass_height) return;
    if (!spec_.collision_floor) spec_.collision_floor = 0;
    const double half_track = spec_.track / 2;
    const double centered_height = *spec_.center_of_mass_height - spec_.axis_height;
    lift_angle_ = moment_limit_ / spec_.stiffness;
    const double lateral = -centered_height * std::sin(lift_angle_), vertical = centered_height * std::cos(lift_angle_);
    center_lateral_ = half_track + lateral;
    center_height_ = spec_.axis_height + vertical;
    const double supported_mass = axle_load_ / 9.81;
    const double center_inertia = spec_.inertia - supported_mass * centered_height * centered_height;
    pivot_inertia_ = center_inertia + supported_mass * (center_lateral_ * center_lateral_ + center_height_ * center_height_);
    transition_inertia_ = center_inertia + supported_mass * (lateral * center_lateral_ + vertical * center_height_);
    const SweepBody body{0, 0, 0, 0, 0, 0, 0, 0, 0, width, height, false, nullptr, 0};
    const TrailerRollState lifted{lift_angle_, 0, spec_.axis_height, {}, spec_.collision_floor};
    lifted_corners_ = rolled_section(body, lifted);
    double flat = std::acos(-1.0);
    for (const auto& [y, z] : lifted_corners_) {
        flat = std::min(flat, std::atan2(std::max(0.0, z), -y - half_track));
    }
    ground_travel_.fill(flat);
}

void TrailerRoll::set_road_slopes(double longitudinal, double lateral, double length) noexcept {
    if (!spec_.center_of_mass_height) return;
    const double rise = std::abs(longitudinal) * length / 2;
    for (const auto side : {-1, 1}) {
        double limit = std::acos(-1.0);
        const double slope = side * lateral;
        for (const auto& [y, z] : lifted_corners_) {
            const auto [arm, height] = rotate_section({y + spec_.track / 2, z}, side * road_bank_);
            // Signed vertical gap to the plane during rotation about the outside tyre.
            const double a = height - slope * arm;
            const double b = arm + slope * height;
            const double travel = a <= rise ? 0 : std::atan2(b, a) + std::acos(rise / std::hypot(a, b));
            limit = std::min(limit, travel);
        }
        ground_travel_[side > 0] = limit;
    }
    if (phase_ == TrailerRollPhase::suspension) return;
    const double side = std::copysign(1.0, angle);
    const double stop = lift_angle_ + ground_travel_[side > 0];
    if (std::abs(angle) >= stop) {
        angle = side * stop;
        phase_ = TrailerRollPhase::grounded;
    } else if (grounded() && std::abs(angle) < stop - 1e-8) {
        phase_ = TrailerRollPhase::rocking;
    }
}

void TrailerRoll::project_road_profile(const std::function<double(const TrailerRollState&)>& depth) {
    if (phase_ == TrailerRollPhase::suspension) return;
    const double penetration = depth(state());
    if (penetration < -1e-8) {
        phase_ = TrailerRollPhase::rocking;
        return;
    }
    phase_ = TrailerRollPhase::grounded;
    if (penetration <= 0) return;
    const double side = std::copysign(1.0, angle);
    double lower = lift_angle_, upper = std::abs(angle);
    // Preserve the impending impact's angular rate. Only the geometric overlap is projected.
    for (int i = 0; i < 40 && upper - lower > 1e-10; ++i) {
        const double mid = (lower + upper) / 2;
        angle = side * mid;
        if (depth(state()) >= 0) upper = mid;
        else lower = mid;
    }
    ground_travel_[side > 0] = upper - lift_angle_;
    angle = side * upper;
}

std::array<double, 2> TrailerRoll::rocking_lever(double travel, double side) const noexcept {
    const double sine = std::sin(travel), cosine = std::cos(travel);
    return rotate_section({center_lateral_ * cosine - center_height_ * sine, center_lateral_ * sine + center_height_ * cosine},
        side * road_bank_);
}

TrailerRollState TrailerRoll::state() const noexcept {
    if (phase_ != TrailerRollPhase::suspension) {
        const double travel = std::max(0.0, std::abs(angle) - lift_angle_);
        const double side = std::copysign(1.0, angle), b = spec_.track / 2;
        const double sine = std::sin(travel), cosine = std::cos(travel);
        const std::array<double, 2> flat_axle{side * b * (cosine - 1), b * sine};
        auto axis = std::array{flat_axle[0] - side * spec_.axis_height * sine, flat_axle[1] + spec_.axis_height * (cosine - 1)};
        if (road_bank_ != 0) {
            axis = rotate_section({axis[0], axis[1] + spec_.axis_height}, road_bank_);
            axis[1] -= spec_.axis_height;
        }
        std::array<double, 2> loads{};
        if (!grounded()) loads[side > 0 ? 1 : 0] = axle_load_;
        return {angle + road_bank_, rate, spec_.axis_height, loads, spec_.collision_floor, phase_, axis,
            rotate_section(flat_axle, road_bank_), side * travel + road_bank_, true,
            rocking_lever(travel, side)[0] <= 0, spec_.track, road_bank_};
    }
    const double shift = std::clamp((spec_.stiffness * angle + spec_.damping * rate) / spec_.track, -axle_load_ / 2, axle_load_ / 2);
    const double left = axle_load_ / 2 - shift;
    const auto axis = rotate_section({0, spec_.axis_height}, road_bank_);
    return {angle + road_bank_, rate, spec_.axis_height, {left, axle_load_ - left}, spec_.collision_floor, phase_,
        {axis[0], axis[1] - spec_.axis_height}, {}, road_bank_, spec_.center_of_mass_height.has_value(), false, spec_.track, road_bank_};
}

double TrailerRoll::tyre_force(double slip, double axle_stiffness, double friction, double load) const noexcept {
    if (!(load > 0)) return 0;
    const double relative_load = load / (axle_load_ / 2);
    const double capacity = std::pow(relative_load, 1 - spec_.load_sensitivity);
    const double limit = std::min(std::abs(slip) * axle_stiffness / 2, friction * axle_load_ / 2) * capacity;
    return std::copysign(limit, -slip);
}

void TrailerRoll::advance(double dt, double support_ratio, std::optional<std::array<double, 2>> independent_support) noexcept {
    if (phase_ != TrailerRollPhase::suspension) {
        advance_rocking(dt, support_ratio);
        return;
    }
    advance_suspension(dt, support_ratio, true, independent_support);
}

void TrailerRoll::project_angle(double change) noexcept {
    if (grounded()) return;
    if (phase_ == TrailerRollPhase::rocking) {
        const double side = std::copysign(1.0, angle);
        angle = side * std::clamp(side * (angle + change), lift_angle_, lift_angle_ + ground_travel_[side > 0]);
    } else {
        const double bound = spec_.center_of_mass_height && ground_travel_[angle + change > 0] > 0
            ? std::min(lift_angle_, spec_.maximum_angle) : spec_.maximum_angle;
        angle = std::clamp(angle + change, -bound, bound);
    }
}

void TrailerRoll::advance_suspension(double dt, double support_ratio, bool allow_lift,
    std::optional<std::array<double, 2>> independent_support) noexcept {
    // Implicit midpoint for the damped suspension. Clamp the available restoring
    // moment at the point where one side of the axle carries all the weight.
    const double half_step = dt / 2;
    const double restoring = spec_.stiffness * angle;
    const double slope = spec_.damping + half_step * spec_.stiffness;
    const double midpoint_rate = (rate - half_step / spec_.inertia * restoring) / (1 + half_step / spec_.inertia * slope);
    const double limit = moment_limit_ * support_ratio;
    const double moment = independent_support ? 0 : std::clamp(restoring + slope * midpoint_rate, -limit, limit);
    const double rate_after = rate - dt / spec_.inertia * moment;
    const double angle_after = angle + half_step * (rate + rate_after);
    const bool inner_unloaded = !independent_support || (*independent_support)[angle_after > 0 ? 0 : 1] == 0;
    if (allow_lift && inner_unloaded && support_ratio > 0 && spec_.center_of_mass_height && lift_angle_ <= spec_.maximum_angle &&
        (road_contacts_ || ground_travel_[angle_after > 0] > 0) &&
        std::abs(angle_after) > lift_angle_ && angle_after * rate_after > 0) {
        const double side = std::copysign(1.0, angle_after);
        const double fraction = std::clamp((side * lift_angle_ - angle) / (angle_after - angle), 0.0, 1.0);
        const double rate_at_lift = rate + fraction * (rate_after - rate);
        // Project the sprung roll momentum onto the fixed outside tyre line.
        if (!independent_support || std::abs(angle) < lift_angle_) angle = side * lift_angle_;
        rate = transition_inertia_ / pivot_inertia_ * rate_at_lift;
        phase_ = TrailerRollPhase::rocking;
        if (fraction < 1) advance_rocking(dt * (1 - fraction), support_ratio);
        return;
    }
    angle = std::clamp(angle_after, -spec_.maximum_angle, spec_.maximum_angle);
    rate = angle != angle_after && angle * rate_after > 0 ? 0 : rate_after;
}

void TrailerRoll::advance_rocking(double dt, double support_ratio) noexcept {
    const double side = std::copysign(1.0, angle);
    const double stop = ground_travel_[side > 0];
    const double travel = std::max(0.0, std::abs(angle) - lift_angle_);
    if (grounded() && !road_contacts_) {
        if (side * rate >= 0 && rocking_lever(travel, side)[0] <= 0) {
            rate = 0;
            return;
        }
        phase_ = TrailerRollPhase::rocking;
    }
    const double speed = side * rate;
    double midpoint = speed;
    for (int i = 0; i < 8; ++i) {
        const double half_travel = dt * midpoint / 2;
        const double sinc = std::abs(half_travel) > 1e-8 ? std::sin(half_travel) / half_travel : 1;
        midpoint = (speed - dt / (2 * pivot_inertia_) * (axle_load_ * support_ratio) * rocking_lever(travel + half_travel, side)[0] * sinc) /
            (1 + dt / (2 * pivot_inertia_) * (spec_.damping * support_ratio));
    }
    const double next = travel + dt * midpoint;
    const double next_speed = 2 * midpoint - speed;
    if (next <= 0) {
        const double fraction = travel > 0 ? travel / (travel - next) : 0;
        angle = side * lift_angle_;
        rate = side * (speed + fraction * (next_speed - speed)) * transition_inertia_ / spec_.inertia;
        phase_ = TrailerRollPhase::suspension;
        if (fraction < 1) advance_suspension(dt * (1 - fraction), support_ratio, false);
    } else if (next >= stop) {
        // A mapped plane is re-evaluated after the horizontal hitch projection.
        // Keep the proposed angle until that pose determines the actual stop.
        angle = side * (lift_angle_ + (defer_ground_projection_ ? next : stop));
        rate = road_contacts_ ? side * next_speed : 0;
        phase_ = defer_ground_projection_ ? TrailerRollPhase::rocking : TrailerRollPhase::grounded;
    } else {
        angle = side * (lift_angle_ + next);
        rate = side * next_speed;
        phase_ = TrailerRollPhase::rocking;
    }
}

double TrailerRoll::inertia() const noexcept {
    return phase_ == TrailerRollPhase::suspension ? spec_.inertia : pivot_inertia_;
}

double TrailerRoll::minimum_inertia() const noexcept {
    return spec_.center_of_mass_height ? std::min(spec_.inertia, pivot_inertia_) : spec_.inertia;
}

double TrailerRoll::contact_axis_height() const noexcept {
    return roll_pivot(phase_, angle, spec_.track, spec_.axis_height, road_bank_)[1];
}

double TrailerRoll::contact_axis_lateral() const noexcept {
    return roll_pivot(phase_, angle, spec_.track, spec_.axis_height, road_bank_)[0];
}

double TrailerRoll::tyre_lever() const noexcept {
    return phase_ == TrailerRollPhase::suspension ? contact_axis_height() :
        rocking_lever(std::abs(angle) - lift_angle_, std::copysign(1.0, angle))[1];
}

std::array<double, 2> TrailerRoll::axis_motion(bool supported_roll) const noexcept {
    if (phase_ != TrailerRollPhase::rocking && !((supported_roll || road_bank_ != 0) && road_contacts_ && grounded())) return {};
    const double travel = std::abs(angle) - lift_angle_;
    const double side = std::copysign(1.0, angle), b = spec_.track / 2;
    const double sine = std::sin(travel), cosine = std::cos(travel);
    return rotate_section({-b * sine - spec_.axis_height * cosine, side * (b * cosine - spec_.axis_height * sine)}, road_bank_);
}

double TrailerRoll::maximum_axis_vertical_inverse_mass() const noexcept {
    if (!spec_.center_of_mass_height) return 0;
    return (spec_.track * spec_.track / 4 + spec_.axis_height * spec_.axis_height) / pivot_inertia_;
}

double TrailerRoll::energy(bool include_suspension) const noexcept {
    if (phase_ != TrailerRollPhase::suspension) {
        const double side = std::copysign(1.0, angle);
        return 0.5 * pivot_inertia_ * rate * rate + 0.5 * spec_.stiffness * lift_angle_ * lift_angle_ +
            axle_load_ * (rocking_lever(std::abs(angle) - lift_angle_, side)[1] - rocking_lever(0, side)[1]);
    }
    if (!include_suspension) return 0.5 * spec_.inertia * rate * rate;
    const double travel = std::abs(angle);
    const double elastic = std::min(travel, moment_limit_ / spec_.stiffness);
    return 0.5 * spec_.inertia * rate * rate + 0.5 * spec_.stiffness * elastic * elastic + (travel - elastic) * moment_limit_;
}

VerticalHitch::VerticalHitch(const VerticalHitchSpec& spec, double tractor_mass, double pitch_arm,
    const TractorSuspensionState& previous)
    : state(previous), spec_(spec), inverse_mass_(1 / tractor_mass), inverse_pitch_(1 / spec.pitch_inertia),
      pitch_arm_(pitch_arm) {}

void VerticalHitch::set_road_reference(double pitch, double pin_height_offset, double pin_speed_offset,
    double trailer_roll_scale, bool supported_roll) noexcept {
    road_pitch_ = pitch;
    pin_height_offset_ = pin_height_offset;
    pin_speed_offset_ = pin_speed_offset;
    trailer_roll_scale_ = trailer_roll_scale;
    supported_roll_ = supported_roll;
}

double VerticalHitch::displacement() const noexcept {
    return state.heave + pitch_arm_ * (spec_.collision_floor ? std::sin(state.pitch) : state.pitch);
}

double VerticalHitch::speed() const noexcept {
    return state.heave_rate + horizontal_offset() * state.pitch_rate;
}

double VerticalHitch::horizontal_offset() const noexcept {
    return spec_.collision_floor ? pitch_arm_ * std::cos(state.pitch) : pitch_arm_;
}

double VerticalHitch::horizontal_derivative() const noexcept {
    return spec_.collision_floor ? -pitch_arm_ * std::sin(state.pitch) : 0;
}

double VerticalHitch::force(const TrailerRoll& roll) const noexcept {
    const double extension = pin_height_offset_ + trailer_roll_scale_ * roll.state().axis_offset[1] - displacement();
    const double relative_speed = pin_speed_offset_ + trailer_roll_scale_ * roll.axis_motion(supported_roll_)[1] * roll.rate - speed();
    return spec_.stiffness * extension + spec_.damping * relative_speed;
}

std::optional<VehicleSuspensionReaction> VerticalHitch::axle_load_reaction() const noexcept {
    if (!spec_.tractor_suspension_axle_loads) return std::nullopt;
    return VehicleSuspensionReaction{
        -spec_.heave_stiffness * state.heave - spec_.heave_damping * state.heave_rate,
        -spec_.pitch_stiffness * (state.pitch - road_pitch_) - spec_.pitch_damping * state.pitch_rate,
    };
}

double VerticalHitch::tractor_energy() const noexcept {
    const double deflection = state.pitch - road_pitch_;
    return 0.5 * (state.heave_rate * state.heave_rate / inverse_mass_ + state.pitch_rate * state.pitch_rate / inverse_pitch_ +
        spec_.heave_stiffness * state.heave * state.heave + spec_.pitch_stiffness * deflection * deflection);
}

double VerticalHitch::coupling_energy(const TrailerRoll& roll) const noexcept {
    const double extension = pin_height_offset_ + trailer_roll_scale_ * roll.state().axis_offset[1] - displacement();
    return 0.5 * spec_.stiffness * extension * extension;
}

namespace {

double damped_span(double dt, double damping, double inverse_mass) noexcept {
    const double scaled = dt * damping * inverse_mass;
    return scaled > 1e-8 ? dt * (-std::expm1(-scaled) / scaled) : dt * (1 - scaled / 2);
}

}  // namespace

bool RollHitchSpec::valid() const noexcept {
    return stiffness >= 0 && damping >= 0 && (stiffness > 0 || damping > 0) && tractor_axis_height >= 0 &&
        std::isfinite(stiffness) && std::isfinite(damping) && std::isfinite(tractor_axis_height) &&
        free_angle >= 0 && free_angle < std::acos(0.0);
}

double RollHitchSpec::compression(double relative_angle) const noexcept {
    return std::max(0.0, std::abs(relative_angle) - free_angle);
}

double RollHitchSpec::energy(double relative_angle) const noexcept {
    const double twist = free_angle > 0 ? compression(relative_angle) : relative_angle;
    return 0.5 * stiffness * twist * twist;
}

double RollHitchSpec::torque(double relative_angle, double relative_rate) const noexcept {
    if (free_angle == 0) return stiffness * relative_angle + damping * relative_rate;
    const double travel = compression(relative_angle);
    if (travel == 0) return 0;
    const double side = std::copysign(1.0, relative_angle);
    return side * (stiffness * travel + damping * std::max(0.0, side * relative_rate));
}

double RollHitchSpec::step_limit(const TrailerRoll& trailer, double tractor_inertia) const noexcept {
    const double inverse_inertia = 1 / tractor_inertia + 1 / trailer.minimum_inertia();
    return 1 / std::max(500.0, 4 * std::sqrt(stiffness * inverse_inertia));
}

void RollHitchSpec::kick(double tractor_angle, double& tractor_rate, double tractor_inertia, TrailerRoll& trailer, double dt) const noexcept {
    const double inverse_tractor = 1 / tractor_inertia;
    const double relative_angle = trailer.state().angle - tractor_angle;
    const double relative_rate = trailer.rate - tractor_rate;
    const double moment = torque(relative_angle, relative_rate);
    // When the grounded flank resists further roll, the reaction is carried by the road.
    const double inverse_trailer = trailer.grounded() && moment * trailer.angle < 0 ? 0 : 1 / trailer.inertia();
    double impulse;
    if (free_angle > 0) {
        const double travel = compression(relative_angle);
        if (travel == 0) return;
        const double side = std::copysign(1.0, relative_angle);
        impulse = side * compression_cushion_impulse(dt * stiffness * travel, dt * damping,
            side * relative_rate, inverse_tractor + inverse_trailer).impulse;
    } else {
        impulse = moment * damped_span(dt, damping, inverse_tractor + inverse_trailer);
    }
    tractor_rate += impulse * inverse_tractor;
    trailer.rate -= impulse * inverse_trailer;
}

void VerticalHitch::kick(TrailerRoll& roll, double dt, const TrailerResponse* trailer) noexcept {
    const double arm = trailer_roll_scale_ * roll.axis_motion(supported_roll_)[1];
    const double inverse_roll = 1 / roll.inertia();
    const double tractor_arm = horizontal_offset();
    double effective = inverse_mass_ + tractor_arm * tractor_arm * inverse_pitch_ + arm * arm * inverse_roll;
    if (trailer) effective += trailer->inverse_mass + trailer->pitch_arm * trailer->pitch_arm * trailer->inverse_pitch;
    // At fixed pose, solve the dashpot and constant spring force in relative velocity exactly.
    const double impulse = force(roll) * damped_span(dt, spec_.damping, effective);
    state.heave_rate += inverse_mass_ * impulse;
    state.pitch_rate += inverse_pitch_ * tractor_arm * impulse;
    roll.rate -= inverse_roll * arm * impulse;
    if (trailer) {
        trailer->vertical_rate -= trailer->inverse_mass * impulse;
        trailer->pitch_rate -= trailer->inverse_pitch * trailer->pitch_arm * impulse;
    }
}

double VerticalHitch::step_limit(const TrailerRoll& roll, double trailer_inverse_mass) const noexcept {
    const double effective = inverse_mass_ + pitch_arm_ * pitch_arm_ * inverse_pitch_ + roll.maximum_axis_vertical_inverse_mass();
    const double frequency = std::sqrt(spec_.stiffness * (effective + trailer_inverse_mass));
    return 1 / std::max(500.0, 4 * frequency);
}

void VerticalHitch::suspend(double dt) noexcept {
    const auto solve = [](double& displacement, double& speed, double spring, double damping, double span) {
        const double half = span / 2;
        const double midpoint = (speed - half * spring * displacement) / (1 + half * (damping + half * spring));
        displacement += span * midpoint;
        speed = 2 * midpoint - speed;
    };
    solve(state.heave, state.heave_rate, spec_.heave_stiffness * inverse_mass_, spec_.heave_damping * inverse_mass_, dt);
    double pitch_deflection = state.pitch - road_pitch_;
    solve(pitch_deflection, state.pitch_rate, spec_.pitch_stiffness * inverse_pitch_, spec_.pitch_damping * inverse_pitch_, dt);
    state.pitch = road_pitch_ + pitch_deflection;
}

void VerticalHitch::advance(TrailerRoll& roll, double dt) noexcept {
    // Split fifth-wheel force from ground suspension and gravity. Keep the spring kick below its stability limit.
    const double steps = std::ceil(dt / step_limit(roll));
    const double span = dt / steps;
    for (double step = 0; step < steps; ++step) {
        kick(roll, span / 2);
        suspend(span);
        roll.advance(span);
        kick(roll, span / 2);
    }
}

}  // namespace junction
