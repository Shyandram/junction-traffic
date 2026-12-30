#include "contact.h"
#include "rollover.h"
#include "spatial_vector.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <vector>

namespace junction {
namespace {

double dot(PlaneVector first, PlaneVector second) noexcept {
    return first.x * second.x + first.y * second.y;
}

double minimum(double first, double second) noexcept {
    if (std::isnan(first) || std::isnan(second)) {
        return std::numeric_limits<double>::quiet_NaN();
    }
    if (first == second) {
        return std::signbit(first) ? first : second;
    }
    return first < second ? first : second;
}

double maximum(double first, double second) noexcept {
    return -minimum(-first, -second);
}

PlaneVector point_velocity(const ContactBody& body, PlaneVector arm, PlaneVector roll_arm = {}) noexcept {
    PlaneVector velocity{body.velocity.x - body.yaw_rate * arm.y, body.velocity.y + body.yaw_rate * arm.x};
    if (body.inverse_roll_inertia) {
        velocity.x += body.roll_rate * roll_arm.x;
        velocity.y += body.roll_rate * roll_arm.y;
    }
    return velocity;
}

double kinetic_energy(const ContactBody& body) noexcept {
    if (body.inverse_mass == 0.0) {
        return 0.0;
    }
    const double mass = 1.0 / body.inverse_mass;
    const double inertia = body.inverse_inertia != 0.0 ? 1.0 / body.inverse_inertia : 0.0;
    const double planar = 0.5 * mass * (body.velocity.x * body.velocity.x + body.velocity.y * body.velocity.y) +
        0.5 * inertia * body.yaw_rate * body.yaw_rate;
    const double tilt = body.inverse_roll_inertia ? 0.5 * body.roll_rate * body.roll_rate / body.inverse_roll_inertia : 0;
    if (!body.inverse_pitch_inertia) return body.inverse_roll_inertia ? planar + tilt : planar;
    return planar + tilt + 0.5 * body.pitch_rate * body.pitch_rate / body.inverse_pitch_inertia;
}

spatial::Vector tilt_arm(const ContactBody& body, PlaneVector point, double height) noexcept {
    const auto planar = contact_roll_arm(body, point, height);
    const PlaneVector shift{point.x - body.tilt_pivot.x, point.y - body.tilt_pivot.y};
    return {planar.x, planar.y, dot(body.roll_left, shift)};
}

spatial::Vector pitch_arm(const ContactBody& body, PlaneVector point, double height) noexcept {
    if (body.guided_pitch_axis[0] == 0 && body.guided_pitch_axis[1] == 0) return {};
    const auto [x, y, z] = body.guided_pitch_pivot;
    return spatial::cross(body.guided_pitch_axis, {point.x - x, point.y - y, height - z});
}

// Columns of point velocity per unit planar translation, yaw and tilt velocity. The existing
// vertical degree of freedom contributes directly along world Z.
struct PointJacobian {
    spatial::Vector along_x, along_y, yaw, tilt, pitch;

    double inverse_mass(const ContactBody& body, spatial::Vector u, spatial::Vector v) const noexcept {
        const auto product = [&](spatial::Vector axis) { return spatial::dot(axis, u) * spatial::dot(axis, v); };
        return body.inverse_mass * (product(along_x) + product(along_y)) + body.inverse_vertical_mass * u[2] * v[2] +
            body.inverse_inertia * product(yaw) + body.inverse_roll_inertia * product(tilt) +
            body.inverse_pitch_inertia * product(pitch);
    }

    void impulse(ContactBody& body, spatial::Vector force) const noexcept {
        body.velocity.x += spatial::dot(along_x, force) * body.inverse_mass;
        body.velocity.y += spatial::dot(along_y, force) * body.inverse_mass;
        body.yaw_rate += spatial::dot(yaw, force) * body.inverse_inertia;
        body.roll_rate += spatial::dot(tilt, force) * body.inverse_roll_inertia;
        body.pitch_rate += spatial::dot(pitch, force) * body.inverse_pitch_inertia;
        body.vertical_velocity += force[2] * body.inverse_vertical_mass;
    }
};

PointJacobian point_jacobian(const ContactBody& body, PlaneVector arm, spatial::Vector tilt, spatial::Vector pitch) noexcept {
    return {spatial::add({1, 0, body.elevation_gradient.x}, spatial::scale(pitch, body.guided_pitch_gradient.x)),
        spatial::add({0, 1, body.elevation_gradient.y}, spatial::scale(pitch, body.guided_pitch_gradient.y)),
        spatial::add({-arm.y, arm.x, body.elevation_yaw_arm}, spatial::scale(pitch, body.guided_pitch_yaw_arm)), tilt, pitch};
}

PointJacobian contact_jacobian(const ContactBody& body, PlaneVector point, double height) noexcept {
    return point_jacobian(body, {point.x - body.position.x, point.y - body.position.y},
        tilt_arm(body, point, height), pitch_arm(body, point, height));
}

struct SpatialConstraint {
    GroupContact& contact;
    ContactBody& first;
    ContactBody& second;
    PointJacobian first_point, second_point;
    spatial::Vector normal, tangent, across;
    spatial::Vector initial_velocity;
    double nn, tt, ta, aa;
    PlaneVector initial_slip{}, friction_impulse{};
    double spring_impulse = 0, velocity_coefficient = 0, stop_target = 0;
    double yield_impulse = 0, yield_velocity_coefficient = 0, compacted_impulse = 0;

    SpatialConstraint(GroupContact& c, ContactBody& a, ContactBody& b) noexcept
        : contact(c), first(a), second(b), first_point(contact_jacobian(a, c.point, c.height)),
          second_point(contact_jacobian(c.second_wheel ? wheel_body() : b, c.point, c.height)),
          normal{c.normal.x, c.normal.y, *c.normal_z} {
        tangent = spatial::cross(std::abs(normal[2]) < 0.9 ? spatial::Vector{0, 0, 1} : spatial::Vector{1, 0, 0}, normal);
        tangent = spatial::scale(tangent, 1 / spatial::norm(tangent));
        across = spatial::cross(normal, tangent);
        nn = inverse_mass(normal, normal);
        tt = inverse_mass(tangent, tangent);
        ta = inverse_mass(tangent, across);
        aa = inverse_mass(across, across);
        initial_velocity = relative();
        c.initial_normal_speed = spatial::dot(initial_velocity, normal);
        initial_slip = {spatial::dot(initial_velocity, tangent), spatial::dot(initial_velocity, across)};
        c.initial_tangent_speed = std::hypot(initial_slip.x, initial_slip.y);
        if (const auto& soft = contact.normal_compliance) {
            const double compression = std::min(soft->compression, soft->limit);
            spring_impulse = soft->interval * soft->stiffness * compression;
            velocity_coefficient = soft->interval * (soft->damping + soft->interval * soft->stiffness);
            stop_target = std::min(0.0, (soft->compression - soft->limit) / soft->interval);
            if (const auto& plastic = soft->plasticity) {
                spring_impulse = soft->interval * soft->stiffness * (compression - plastic->permanent_compression);
                compacted_impulse = soft->interval * soft->stiffness * (compression - plastic->permanent_limit);
                yield_impulse = soft->interval * (plastic->yield_force +
                    plastic->loading_stiffness * (compression - plastic->yield_force / soft->stiffness));
                yield_velocity_coefficient = soft->interval * (soft->damping + soft->interval * plastic->loading_stiffness);
            }
        }
    }

    ContactBody wheel_body() const noexcept {
        const auto& wheel = *contact.second_wheel;
        ContactBody result{second.position, second.velocity, second.yaw_rate, second.inverse_mass, second.inverse_inertia};
        result.vertical_velocity = *wheel.vertical_rate + wheel.road_rate;
        result.inverse_vertical_mass = wheel.inverse_mass;
        return result;
    }

    double inverse_mass(spatial::Vector u, spatial::Vector v) const noexcept {
        const spatial::Vector point{contact.point.x, contact.point.y, contact.height};
        const auto side = [&](const ContactBody& body, const PointJacobian& jacobian, const PoleFall* rigid) {
            return rigid ? rigid->inverse_mass_at(point, u, v) : jacobian.inverse_mass(body, u, v);
        };
        const double rail = contact.first_rail
            ? contact.first_rail->inverse_mass({u[0], u[1]}, {v[0], v[1]}) : side(first, first_point, contact.first_pole);
        double result = rail + side(contact.second_wheel ? wheel_body() : second, second_point, contact.second_pole);
        if (contact.second_wheel && contact.second_wheel->spin) {
            const auto& spin = *contact.second_wheel->spin;
            result += spin.inverse_inertia * spatial::dot(u, spin.jacobian) * spatial::dot(v, spin.jacobian);
        }
        return result;
    }

    spatial::Vector relative() const noexcept {
        const spatial::Vector point{contact.point.x, contact.point.y, contact.height};
        const auto speed = [&](const ContactBody& body, const PoleFall* rigid) {
            return rigid ? rigid->velocity_at(point) : spatial_contact_velocity(body, contact.point, contact.height);
        };
        auto first_speed = speed(first, contact.first_pole);
        if (contact.first_rail) {
            const auto planar = contact.first_rail->velocity();
            first_speed = {planar.x, planar.y, 0};
        }
        auto relative = spatial::sub(speed(contact.second_wheel ? wheel_body() : second, contact.second_pole), first_speed);
        if (contact.second_wheel && contact.second_wheel->spin) {
            const auto& spin = *contact.second_wheel->spin;
            relative = spatial::add(relative, spatial::scale(spin.jacobian, *spin.rate));
        }
        return relative;
    }

    void impulse(spatial::Vector value) noexcept {
        const spatial::Vector point{contact.point.x, contact.point.y, contact.height};
        const auto apply = [&](ContactBody& body, const PointJacobian& jacobian, PoleFall* rigid, spatial::Vector impulse) {
            if (!rigid) {
                jacobian.impulse(body, impulse);
                return;
            }
            rigid->apply_impulse(point, impulse);
            const auto speed = rigid->velocity();
            body.velocity = {speed[0], speed[1]};
            body.vertical_velocity = speed[2];
            body.yaw_rate = rigid->angular_velocity()[2];
        };
        if (contact.first_rail) contact.first_rail->impulse({-value[0], -value[1]});
        else apply(first, first_point, contact.first_pole, spatial::scale(value, -1));
        if (contact.second_wheel) {
            auto wheel = wheel_body();
            second_point.impulse(wheel, value);
            second.velocity = wheel.velocity;
            second.yaw_rate = wheel.yaw_rate;
            *contact.second_wheel->vertical_rate = wheel.vertical_velocity - contact.second_wheel->road_rate;
            if (const auto& spin = contact.second_wheel->spin) {
                *spin->rate += spin->inverse_inertia * spatial::dot(spin->jacobian, value);
            }
        } else {
            apply(second, second_point, contact.second_pole, value);
        }
    }

    double solve() noexcept {
        const double speed = spatial::dot(relative(), normal);
        const double old = contact.normal_impulse;
        double total;
        if (contact.normal_compliance) {
            // Backward Euler for a unilateral spring and damper. The same
            // normal impulse also enforces the hard compression bound.
            const double free_speed = speed - nn * old;
            const auto branch = [&](double elastic, double rate) { return (elastic - rate * free_speed) / (1 + rate * nn); };
            double rubber = branch(spring_impulse, velocity_coefficient);
            if (contact.normal_compliance->plasticity) {
                rubber = std::clamp(branch(yield_impulse, yield_velocity_coefficient), branch(compacted_impulse, velocity_coefficient), rubber);
            }
            const double stop = old + (stop_target - speed) / nn;
            total = std::max({0.0, rubber, stop});
        } else {
            total = maximum(0.0, old + (-contact.restitution * contact.initial_normal_speed - speed) / nn);
        }
        const double change = total - contact.normal_impulse;
        contact.normal_impulse = total;
        impulse(spatial::scale(normal, change));
        if (!(contact.friction > 0)) return std::abs(change);
        return std::max(std::abs(change), solve_friction(contact.friction * total));
    }

    double solve_friction(double limit) noexcept {
        const auto velocity = relative();
        const double u = spatial::dot(velocity, tangent), v = spatial::dot(velocity, across);
        const double determinant = tt * aa - ta * ta;
        auto next = friction_impulse;
        const bool invertible = determinant > 1e-12 * tt * aa;
        if (invertible) {
            next.x -= (aa * u - ta * v) / determinant;
            next.y -= (tt * v - ta * u) / determinant;
        }
        if (!invertible || std::hypot(next.x, next.y) > limit) {
            // Outside the sticking region, project a scalar gradient step onto the friction disk.
            // A matrix-scaled step would bias sliding friction away from the slip direction.
            const double largest = (tt + aa + std::hypot(tt - aa, 2 * ta)) / 2;
            next = largest > 0 ? PlaneVector{friction_impulse.x - u / largest, friction_impulse.y - v / largest} : PlaneVector{};
            const double norm = std::hypot(next.x, next.y);
            if (norm > limit) next = {next.x * limit / norm, next.y * limit / norm};
        }
        const double dx = next.x - friction_impulse.x, dy = next.y - friction_impulse.y;
        friction_impulse = next;
        impulse(spatial::add(spatial::scale(tangent, dx), spatial::scale(across, dy)));
        contact.tangent_impulse = std::hypot(next.x, next.y);
        return std::hypot(dx, dy);
    }

    void account() noexcept {
        const auto after = relative();
        const double speed = spatial::dot(after, normal);
        const double normal_work_per_impulse = -0.5 * (contact.initial_normal_speed + speed);
        contact.dissipated_normal_energy = contact.normal_compliance ? contact.normal_impulse * normal_work_per_impulse :
            -0.5 * contact.normal_impulse * (contact.initial_normal_speed + speed);
        if (auto& soft = contact.normal_compliance) {
            double start = std::min(soft->compression, soft->limit);
            soft->predicted_compression = std::clamp(soft->compression - soft->interval * speed, 0.0, soft->limit);
            double end = soft->predicted_compression;
            double rubber = spring_impulse - velocity_coefficient * speed;
            if (auto& plastic = soft->plasticity) {
                const double plastic_fraction = 1 - plastic->loading_stiffness / soft->stiffness;
                const double residual = plastic_fraction * (end - plastic->yield_force / soft->stiffness);
                plastic->predicted_permanent_compression = std::clamp(residual, plastic->permanent_compression, plastic->permanent_limit);
                const double change = plastic->predicted_permanent_compression - plastic->permanent_compression;
                if (change > 0) {
                    const double midpoint = plastic->permanent_compression + change / 2;
                    const double yield = plastic->yield_force + plastic->loading_stiffness * (midpoint / plastic_fraction);
                    plastic->plastic_work = change * yield;
                }
                start = std::max(0.0, start - plastic->permanent_compression);
                end = std::max(0.0, end - plastic->predicted_permanent_compression);
                rubber = std::clamp(yield_impulse - yield_velocity_coefficient * speed, compacted_impulse - velocity_coefficient * speed, rubber);
            }
            soft->elastic_energy_change = 0.5 * soft->stiffness * (end * end - start * start);
            const bool on_stop = soft->predicted_compression >= soft->limit - 1e-10 && speed <= stop_target + 1e-8;
            soft->bottoming_impulse = on_stop ? std::max(0.0, contact.normal_impulse - std::max(0.0, rubber)) : 0;
            soft->bottoming_work = soft->bottoming_impulse * std::max(0.0, normal_work_per_impulse);
            contact.dissipated_normal_energy -= soft->elastic_energy_change;
            soft->bottoming_work = std::min(soft->bottoming_work, std::max(0.0, contact.dissipated_normal_energy));
        }
        contact.dissipated_energy = contact.dissipated_normal_energy - 0.5 * (
            friction_impulse.x * (initial_slip.x + spatial::dot(after, tangent)) +
            friction_impulse.y * (initial_slip.y + spatial::dot(after, across)));
        const auto impulse = spatial::add(spatial::scale(normal, contact.normal_impulse),
            spatial::add(spatial::scale(tangent, friction_impulse.x), spatial::scale(across, friction_impulse.y)));
        contact.spatial_horizontal_impulse = {impulse[0], impulse[1]};
        const double energy = -0.5 * (impulse[0] * (initial_velocity[0] + after[0]) + impulse[1] * (initial_velocity[1] + after[1]));
        contact.horizontal_work = HorizontalContactWork{std::clamp(energy, 0.0, std::max(0.0, contact.dissipated_energy)),
            std::hypot(impulse[0], impulse[1])};
    }
};

struct GroupConstraint {
    GroupContact& contact;
    ContactBody& first;
    ContactBody& second;
    PlaneVector tangent;
    double inverse_normal_mass;
    double inverse_tangent_mass;
    PointJacobian first_point, second_point;

    PoleFall::Vector spatial_point() const noexcept {
        return {contact.point.x, contact.point.y, contact.height};
    }

    PlaneVector relative_speed() const noexcept {
        const auto velocity = [&](const ContactBody& body, const PoleFall* pole) {
            if (!pole) return contact_point_velocity(body, contact.point, contact.height);
            const auto value = pole->velocity_at(spatial_point());
            return PlaneVector{value[0], value[1]};
        };
        const auto first_velocity = velocity(first, contact.first_pole);
        const auto second_velocity = velocity(second, contact.second_pole);
        const PlaneVector relative{second_velocity.x - first_velocity.x, second_velocity.y - first_velocity.y};
        return {dot(relative, contact.normal), dot(relative, tangent)};
    }

    void apply_change(double normal_change, double tangent_change) noexcept {
        const PlaneVector impulse{
            normal_change * contact.normal.x + tangent_change * tangent.x,
            normal_change * contact.normal.y + tangent_change * tangent.y,
        };
        const auto update = [&](ContactBody& body, const PointJacobian& point, double sign, PoleFall* pole) {
            if (pole) {
                pole->apply_impulse(spatial_point(), {sign * impulse.x, sign * impulse.y, 0});
                const auto velocity = pole->velocity();
                body.velocity = {velocity[0], velocity[1]};
                body.yaw_rate = pole->angular_velocity()[2];
                return;
            }
            if (body.inverse_mass || body.inverse_inertia) point.impulse(body, {sign * impulse.x, sign * impulse.y, 0});
        };
        update(first, first_point, -1.0, contact.first_pole);
        update(second, second_point, 1.0, contact.second_pole);
    }
};

double group_inverse_mass(const GroupConstraint& constraint, PlaneVector axis) noexcept {
    const spatial::Vector direction{axis.x, axis.y, 0};
    const auto side = [&](const ContactBody& body, const PointJacobian& point, const PoleFall* pole) {
        return pole ? pole->inverse_mass_at(constraint.spatial_point(), direction, direction) : point.inverse_mass(body, direction, direction);
    };
    return side(constraint.first, constraint.first_point, constraint.contact.first_pole) +
        side(constraint.second, constraint.second_point, constraint.contact.second_pole);
}

struct PinStopResponse {
    PlaneVector angular_coupling, pin_per_angular;
    double inverse_angular_mass;
};

PointJacobian pin_jacobian(const ContactBody& body, PlaneVector arm, PlaneVector roll, PlaneVector pitch = {}) noexcept {
    return point_jacobian(body, arm, {roll.x, roll.y, 0}, {pitch.x, pitch.y, 0});
}

PlaneVector pin_relative_velocity(const ContactBody& first, const ContactBody& second, const PinJoint& joint) noexcept {
    const auto a = point_velocity(first, joint.first_arm, joint.first_roll_arm);
    const auto b = point_velocity(second, joint.second_arm, joint.second_roll_arm);
    const double rate = second.guided_pitch_rate() + second.pitch_rate;
    return {b.x - a.x + joint.second_pitch_arm.x * rate, b.y - a.y + joint.second_pitch_arm.y * rate};
}

void apply_pin_impulse(ContactBody& first, ContactBody& second, const PinJoint& joint, PlaneVector impulse) noexcept {
    if (first.inverse_mass || first.inverse_inertia) {
        pin_jacobian(first, joint.first_arm, joint.first_roll_arm).impulse(first, {-impulse.x, -impulse.y, 0});
    }
    if (second.inverse_mass || second.inverse_inertia) {
        pin_jacobian(second, joint.second_arm, joint.second_roll_arm, joint.second_pitch_arm).impulse(second, {impulse.x, impulse.y, 0});
    }
}

PlaneVector pin_response(const ContactBody& first, const ContactBody& second, PlaneVector a, PlaneVector b,
    PlaneVector error, PlaneVector first_roll = {}, PlaneVector second_roll = {}, PlaneVector second_pitch = {}) noexcept {
    const auto first_pin = pin_jacobian(first, a, first_roll), second_pin = pin_jacobian(second, b, second_roll, second_pitch);
    const auto response = [&](spatial::Vector u, spatial::Vector v) {
        return first_pin.inverse_mass(first, u, v) + second_pin.inverse_mass(second, u, v);
    };
    constexpr spatial::Vector x{1, 0, 0}, y{0, 1, 0};
    const double xx = response(x, x), yy = response(y, y), xy = response(x, y);
    const double determinant = xx * yy - xy * xy;
    if (!(determinant > 0.0)) return {};
    return {(xy * error.y - yy * error.x) / determinant, (xy * error.x - xx * error.y) / determinant};
}

PinStopResponse pin_stop_response(const ContactBody& first, const ContactBody& second, const PinJoint& joint, bool velocity) noexcept {
    const auto a = joint.first_arm, b = joint.second_arm;
    const auto pitch = velocity ? joint.second_pitch_arm : PlaneVector{};
    const auto second_yaw = pin_jacobian(second, b, {}, pitch).yaw;
    const PlaneVector coupling{-first.inverse_inertia * a.y + second.inverse_inertia * second_yaw[0],
        first.inverse_inertia * a.x + second.inverse_inertia * second_yaw[1]};
    const auto correction = velocity ? pin_response(first, second, a, b, coupling, joint.first_roll_arm, joint.second_roll_arm, pitch) :
        pin_response(first, second, a, b, coupling);
    return {coupling, correction, first.inverse_inertia + second.inverse_inertia + dot(coupling, correction)};
}

}  // namespace

PlaneVector GuidedRailContact::velocity() const noexcept {
    double value = 0;
    for (const auto& node : nodes) if (node.rate) value += node.weight * *node.rate;
    return {value * axis.x, value * axis.y};
}

double GuidedRailContact::inverse_mass(PlaneVector first, PlaneVector second) const noexcept {
    double mobility = 0;
    for (const auto& node : nodes) mobility += node.weight * node.weight * node.inverse_mass;
    return mobility * dot(axis, first) * dot(axis, second);
}

void GuidedRailContact::impulse(PlaneVector value) const noexcept {
    const double transverse = dot(axis, value);
    for (const auto& node : nodes) if (node.rate) *node.rate += transverse * node.weight * node.inverse_mass;
}

PlaneVector contact_roll_arm(const ContactBody& body, PlaneVector point, double height) noexcept {
    if (!body.inverse_roll_inertia) return {};
    const double lever = body.roll_axis_z - height;
    return {lever * body.roll_left.x - body.roll_axis_vertical * (point.y - body.tilt_pivot.y),
        lever * body.roll_left.y + body.roll_axis_vertical * (point.x - body.tilt_pivot.x)};
}

PlaneVector contact_point_velocity(const ContactBody& body, PlaneVector point, double height) noexcept {
    const auto v = point_velocity(body, {point.x - body.position.x, point.y - body.position.y}, contact_roll_arm(body, point, height));
    const auto arm = pitch_arm(body, point, height);
    const double rate = body.guided_pitch_rate() + body.pitch_rate;
    return {v.x + rate * arm[0], v.y + rate * arm[1]};
}

std::array<double, 3> spatial_contact_velocity(const ContactBody& body, PlaneVector point, double height) noexcept {
    const auto velocity = contact_point_velocity(body, point, height);
    return {velocity.x, velocity.y, body.vertical_velocity + dot(body.elevation_gradient, body.velocity) +
        body.elevation_yaw_arm * body.yaw_rate + body.roll_rate * tilt_arm(body, point, height)[2] +
        (body.guided_pitch_rate() + body.pitch_rate) * pitch_arm(body, point, height)[2]};
}

double contact_point_inverse_mass(const ContactBody& body, PlaneVector point, double height,
    spatial::Vector direction, spatial::Vector impulse_direction) noexcept {
    return contact_jacobian(body, point, height).inverse_mass(body, direction, impulse_direction);
}

std::array<double, 6> contact_normal_jacobian(const ContactBody& body, PlaneVector point, double height,
    spatial::Vector normal) noexcept {
    const auto j = contact_jacobian(body, point, height);
    return {spatial::dot(j.along_x, normal), spatial::dot(j.along_y, normal), spatial::dot(j.yaw, normal),
        normal[2], spatial::dot(j.tilt, normal), spatial::dot(j.pitch, normal)};
}

void apply_contact_point_impulse(ContactBody& body, PlaneVector point, double height, spatial::Vector impulse) noexcept {
    contact_jacobian(body, point, height).impulse(body, impulse);
}

ContactResult solve_contact_impulse(ContactBody first, ContactBody second, PlaneVector point,
    PlaneVector normal, double restitution, double friction, double height) noexcept {
    const PlaneVector tangent{-normal.y, normal.x};
    const auto first_point = contact_jacobian(first, point, height), second_point = contact_jacobian(second, point, height);
    const spatial::Vector n{normal.x, normal.y, 0}, t{tangent.x, tangent.y, 0};
    const auto inverse_mass = [&](spatial::Vector u, spatial::Vector v) {
        return first_point.inverse_mass(first, u, v) + second_point.inverse_mass(second, u, v);
    };
    const auto first_velocity = contact_point_velocity(first, point, height);
    const auto second_velocity = contact_point_velocity(second, point, height);
    const PlaneVector relative{second_velocity.x - first_velocity.x, second_velocity.y - first_velocity.y};
    const double normal_speed = dot(relative, normal);
    const double inverse_normal_mass = inverse_mass(n, n);
    if (normal_speed >= 0.0 || inverse_normal_mass <= 0.0) {
        return {0.0, 0.0, maximum(0.0, -normal_speed), 0.0, false, first, second};
    }

    const double before = kinetic_energy(first) + kinetic_energy(second);
    const double normal_impulse = -(1.0 + restitution) * normal_speed / inverse_normal_mass;
    double tangent_impulse = 0.0;
    if (friction > 0.0) {
        const double inverse_tangent_mass = inverse_mass(t, t);
        const double coupling = inverse_mass(n, t);
        const double slip = dot(relative, tangent) + coupling * normal_impulse;
        if (inverse_tangent_mass > 0.0) {
            tangent_impulse = maximum(-friction * normal_impulse,
                minimum(friction * normal_impulse, -slip / inverse_tangent_mass));
        }
    }
    const spatial::Vector impulse{
        normal_impulse * normal.x + tangent_impulse * tangent.x,
        normal_impulse * normal.y + tangent_impulse * tangent.y, 0,
    };
    if (first.inverse_mass || first.inverse_inertia) first_point.impulse(first, spatial::scale(impulse, -1));
    if (second.inverse_mass || second.inverse_inertia) second_point.impulse(second, impulse);
    const double after = kinetic_energy(first) + kinetic_energy(second);
    return {normal_impulse, tangent_impulse, -normal_speed, maximum(0.0, before - after), true, first, second};
}

PlaneVector pin_impulse(const ContactBody& first, const ContactBody& second,
    PlaneVector a, PlaneVector b, PlaneVector error) noexcept {
    return pin_response(first, second, a, b, error);
}

PinCorrection limited_pin_position(const ContactBody& first, const ContactBody& second,
    const PinJoint& joint, PlaneVector error, double angle, double limit) noexcept {
    const auto pin = pin_impulse(first, second, joint.first_arm, joint.second_arm, error);
    const auto response = pin_stop_response(first, second, joint, false);
    const double trial = angle + dot(response.angular_coupling, pin);
    const double violation = trial - std::clamp(trial, -limit, limit);
    if (violation == 0 || response.inverse_angular_mass <= 0) return {pin, 0};
    const double angular = -violation / response.inverse_angular_mass;
    return {{pin.x + angular * response.pin_per_angular.x, pin.y + angular * response.pin_per_angular.y}, angular};
}

double solve_pin_velocity(ContactBody* bodies, const PinJoint& joint) noexcept {
    auto& first = bodies[joint.first];
    auto& second = bodies[joint.second];
    const auto impulse = pin_response(first, second, joint.first_arm, joint.second_arm, pin_relative_velocity(first, second, joint),
        joint.first_roll_arm, joint.second_roll_arm, joint.second_pitch_arm);
    apply_pin_impulse(first, second, joint, impulse);
    return std::hypot(impulse.x, impulse.y);
}

double solve_pin_stop_velocity(ContactBody* bodies, const PinJoint& joint, double& stop_impulse) noexcept {
    if (!joint.stop_side) return solve_pin_velocity(bodies, joint);
    auto& first = bodies[joint.first];
    auto& second = bodies[joint.second];
    auto pin = pin_response(first, second, joint.first_arm, joint.second_arm, pin_relative_velocity(first, second, joint),
        joint.first_roll_arm, joint.second_roll_arm, joint.second_pitch_arm);
    const auto response = pin_stop_response(first, second, joint, true);
    double angular = 0;
    if (response.inverse_angular_mass > 0) {
        const double trial_rate = second.yaw_rate - first.yaw_rate + dot(response.angular_coupling, pin);
        const double next = maximum(0.0, stop_impulse + joint.stop_side * trial_rate / response.inverse_angular_mass);
        angular = -joint.stop_side * (next - stop_impulse);
        stop_impulse = next;
        pin.x += angular * response.pin_per_angular.x;
        pin.y += angular * response.pin_per_angular.y;
    }
    apply_pin_impulse(first, second, joint, pin);
    first.yaw_rate -= angular * first.inverse_inertia;
    second.yaw_rate += angular * second.inverse_inertia;
    return maximum(std::hypot(pin.x, pin.y), std::abs(angular));
}

double HitchYawCushion::step_limit(double inverse_yaw_mass) const noexcept {
    return 0.25 / std::sqrt(stiffness * inverse_yaw_mass);
}

bool HitchYawCushion::valid(double stop_angle, double inverse_yaw_mass) const noexcept {
    return engagement_angle > 0 && engagement_angle < stop_angle && std::isfinite(stiffness) && stiffness > 0 &&
        std::isfinite(stiffness * stop_angle) && std::isfinite(damping) && damping >= 0 &&
        inverse_yaw_mass > 0 && std::isfinite(damping * inverse_yaw_mass) && step_limit(inverse_yaw_mass) >= 1e-5;
}

CompressionCushionImpulse compression_cushion_impulse(double spring_impulse, double damping_times_step,
    double loading_rate, double inverse_mass) noexcept {
    const double spring_rate = loading_rate - spring_impulse * inverse_mass;
    // The dashpot resists closing travel. Its implicit update cannot reverse that travel.
    const double damping_impulse = std::max(0.0, spring_rate) *
        (damping_times_step / (1 + damping_times_step * inverse_mass));
    const double dissipated = damping_impulse * (spring_rate - 0.5 * damping_impulse * inverse_mass);
    return {spring_impulse + damping_impulse, dissipated};
}

CompressionCushionImpulse apply_hitch_yaw_cushion(ContactBody* bodies, const PinJoint& joint,
    const HitchYawCushion& cushion, double angle, double dt) noexcept {
    const double compression = std::abs(angle) - cushion.engagement_angle;
    if (!(compression > 0 && dt > 0)) return {};
    auto& first = bodies[joint.first];
    auto& second = bodies[joint.second];
    const auto response = pin_stop_response(first, second, joint, true);
    if (!(response.inverse_angular_mass > 0)) return {};
    auto pin = pin_response(first, second, joint.first_arm, joint.second_arm, pin_relative_velocity(first, second, joint),
        joint.first_roll_arm, joint.second_roll_arm, joint.second_pitch_arm);
    const double side = std::copysign(1.0, angle);
    const double outward_rate = side * (second.yaw_rate - first.yaw_rate + dot(response.angular_coupling, pin));
    const double spring = dt * cushion.stiffness * compression;
    const auto applied = compression_cushion_impulse(spring, dt * cushion.damping, outward_rate, response.inverse_angular_mass);
    const double angular = -side * applied.impulse;
    pin.x += angular * response.pin_per_angular.x;
    pin.y += angular * response.pin_per_angular.y;
    apply_pin_impulse(first, second, joint, pin);
    first.yaw_rate -= angular * first.inverse_inertia;
    second.yaw_rate += angular * second.inverse_inertia;
    return applied;
}

std::array<ContactBody, 2> spatial_pin_position(ContactBody first, ContactBody second, PinJoint joint,
    const GroupContact& contact, double depth) noexcept {
    std::array<ContactBody, 2> bodies{first, second};
    joint.first = 0;
    joint.second = 1;
    spatial_contact_position(bodies.data(), bodies.size(), &joint, 1, contact, depth);
    return bodies;
}

void spatial_contact_position(ContactBody* bodies, std::size_t count, const PinJoint* pins, std::size_t pin_count,
    const GroupContact& contact, double depth) noexcept {
    for (std::size_t i = 0; i < count; ++i) {
        auto& b = bodies[i];
        b.velocity = {};
        b.yaw_rate = b.roll_rate = b.pitch_rate = b.vertical_velocity = 0;
    }
    auto geometry = contact;
    SpatialConstraint constraint(geometry, bodies[contact.first], bodies[contact.second]);
    constraint.impulse(constraint.normal);
    for (std::size_t i = 0; i < pin_count; ++i) {
        double impulse = 0;
        solve_pin_stop_velocity(bodies, pins[i], impulse);
    }
    const double response = spatial::dot(constraint.relative(), constraint.normal);
    const double scale = response > 1e-12 ? depth / response : 0;
    for (std::size_t i = 0; i < count; ++i) {
        auto& b = bodies[i];
        b.velocity.x *= scale;
        b.velocity.y *= scale;
        b.yaw_rate *= scale;
        b.roll_rate *= scale;
        b.pitch_rate *= scale;
        b.vertical_velocity *= scale;
    }
}

SpatialPinJoint::SpatialPinJoint(PoleFall& first, PoleFall& second, Vector first_anchor, Vector second_anchor) noexcept
    : first_(&first), second_(&second), first_anchor_(first_anchor), second_anchor_(second_anchor) {
    using namespace spatial;
    constexpr std::array<Vector, 3> axes{{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}}};
    std::array<Vector, 3> response{};
    for (std::size_t i = 0; i < axes.size(); ++i) for (std::size_t j = 0; j < axes.size(); ++j) {
        response[i][j] = first.inverse_mass_at(first_anchor, axes[i], axes[j]) +
            second.inverse_mass_at(second_anchor, axes[i], axes[j]);
    }
    const auto cofactor = cross(response[1], response[2]);
    const double determinant = dot(response[0], cofactor);
    if (determinant > 0 && std::isfinite(determinant)) {
        inverse_response_ = {scale(cofactor, 1 / determinant), scale(cross(response[2], response[0]), 1 / determinant),
            scale(cross(response[0], response[1]), 1 / determinant)};
    }
}

double SpatialPinJoint::solve() const noexcept {
    using namespace spatial;
    const auto difference = sub(first_->velocity_at(first_anchor_), second_->velocity_at(second_anchor_));
    const Vector impulse{dot(inverse_response_[0], difference), dot(inverse_response_[1], difference), dot(inverse_response_[2], difference)};
    if (dot(impulse, impulse) <= 1e-24) return 0;
    first_->apply_impulse(first_anchor_, scale(impulse, -1));
    second_->apply_impulse(second_anchor_, impulse);
    return norm(impulse);
}

void solve_spatial_contact_friction(ContactBody* bodies, GroupContact& contact, double normal_impulse, int iterations,
    const PinJoint* pin, double* stop_impulse) {
    SpatialConstraint constraint(contact, bodies[contact.first], bodies[contact.second]);
    const double limit = contact.friction * normal_impulse;
    double stop = 0;
    for (int i = 0; i < iterations; ++i) {
        const double friction = constraint.solve_friction(limit);
        const double pin_impulse = pin ? solve_pin_stop_velocity(bodies, *pin, stop) : 0;
        if (std::max(friction, pin_impulse) <= 1e-9 * std::max(1.0, contact.tangent_impulse)) break;
    }
    if (stop_impulse) *stop_impulse = stop;
    constraint.account();
}

void solve_contact_group(ContactBody* bodies, GroupContact* contacts, std::size_t count, int iterations,
    const PinJoint* pins, std::size_t pin_count, double* stop_impulses,
    const SpatialPinJoint* spatial_pins, std::size_t spatial_pin_count) {
    std::vector<GroupConstraint> active;
    std::vector<SpatialConstraint> spatial_active;
    active.reserve(count);
    for (std::size_t index = 0; index < count; ++index) {
        auto& contact = contacts[index];
        auto& first = bodies[contact.first];
        auto& second = bodies[contact.second];
        if (contact.normal_z) {
            SpatialConstraint constraint(contact, first, second);
            contact.active = (contact.initial_normal_speed < 0.0 || contact.persistent) && constraint.nn > 0.0;
            if (contact.active) spatial_active.push_back(constraint);
            continue;
        }
        GroupConstraint constraint{
            contact, first, second,
            {-contact.normal.y, contact.normal.x}, 0.0, 0.0,
            contact_jacobian(first, contact.point, contact.height), contact_jacobian(second, contact.point, contact.height),
        };
        const auto speed = constraint.relative_speed();
        contact.initial_normal_speed = speed.x;
        contact.initial_tangent_speed = speed.y;
        constraint.inverse_normal_mass = group_inverse_mass(constraint, contact.normal);
        constraint.inverse_tangent_mass = group_inverse_mass(constraint, constraint.tangent);
        contact.active = (speed.x < 0.0 || contact.persistent) && constraint.inverse_normal_mass > 0.0;
        if (contact.active) {
            active.push_back(constraint);
        }
    }

    std::vector<double> stop_storage;
    if (stop_impulses) {
        std::fill_n(stop_impulses, pin_count, 0.0);
    } else if (pins && std::any_of(pins, pins + pin_count, [](const auto& pin) { return pin.stop_side != 0; })) {
        stop_storage.resize(pin_count);
        stop_impulses = stop_storage.data();
    }
    for (int iteration = 0; iteration < iterations; ++iteration) {
        double change = 0.0;
        double scale = 1.0;
        for (auto& constraint : active) {
            auto& contact = constraint.contact;
            const double normal_speed = constraint.relative_speed().x;
            const double normal_impulse = maximum(0.0, contact.normal_impulse +
                (-contact.restitution * contact.initial_normal_speed - normal_speed) / constraint.inverse_normal_mass);
            const double normal_change = normal_impulse - contact.normal_impulse;
            contact.normal_impulse = normal_impulse;
            constraint.apply_change(normal_change, 0.0);

            double tangent_change = 0.0;
            if (contact.friction > 0.0 && constraint.inverse_tangent_mass > 0.0) {
                const double tangent_speed = constraint.relative_speed().y;
                const double limit = contact.friction * contact.normal_impulse;
                const double tangent_impulse = maximum(-limit,
                    minimum(limit, contact.tangent_impulse - tangent_speed / constraint.inverse_tangent_mass));
                tangent_change = tangent_impulse - contact.tangent_impulse;
                contact.tangent_impulse = tangent_impulse;
                constraint.apply_change(0.0, tangent_change);
            }
            change = maximum(change, maximum(std::abs(normal_change), std::abs(tangent_change)));
            scale = maximum(scale, contact.normal_impulse);
        }
        for (auto& constraint : spatial_active) {
            change = maximum(change, constraint.solve());
            scale = maximum(scale, constraint.contact.normal_impulse);
        }
        for (std::size_t i = 0; i < pin_count; ++i) {
            const double impulse = pins[i].stop_side ? solve_pin_stop_velocity(bodies, pins[i], stop_impulses[i]) :
                solve_pin_velocity(bodies, pins[i]);
            change = maximum(change, impulse);
        }
        for (std::size_t i = 0; i < spatial_pin_count; ++i) change = maximum(change, spatial_pins[i].solve());
        if (change <= 1e-9 * scale) {
            break;
        }
    }

    for (const auto& constraint : active) {
        auto& contact = constraint.contact;
        const auto after = constraint.relative_speed();
        contact.dissipated_normal_energy = -0.5 * contact.normal_impulse * (contact.initial_normal_speed + after.x);
        contact.dissipated_energy = -0.5 * (contact.normal_impulse * (contact.initial_normal_speed + after.x) +
            contact.tangent_impulse * (contact.initial_tangent_speed + after.y));
    }
    for (auto& constraint : spatial_active) constraint.account();
}

CompliantContactSample sample_compliant_contact(double mass, double speed, double stiffness,
    double restitution, double time) noexcept {
    const double omega = std::sqrt(stiffness / mass);
    const double loading = 1.57079632679489661923 / omega;
    const double release = loading * (1 + restitution);
    const double peak = speed / omega;
    const double permanent = peak * (1 - restitution * restitution);
    if (time >= release) {
        return {permanent - restitution * speed * (time - release), -restitution * speed, 0};
    }
    if (time <= loading) {
        const double compression = peak * std::sin(omega * time);
        return {compression, speed * std::cos(omega * time), stiffness * compression};
    }
    const double phase = omega * (time - loading) / restitution;
    const double cosine = std::cos(phase);
    return {permanent + peak * (restitution * restitution) * cosine,
        -speed * restitution * std::sin(phase), stiffness * peak * cosine};
}

double CampbellMaterial::lost_loading_force() const noexcept {
    if (!load_drop) return 0;
    const double post_yield = load_drop->compression - yield_force / unloading_stiffness;
    return (1 - load_drop->retained_force_fraction) * (yield_force + crush_stiffness * post_yield);
}

double CampbellMaterial::residual_at_peak(double peak) const noexcept {
    double residual = maximum(0.0, peak - yield_force / unloading_stiffness) *
        (1 - crush_stiffness / unloading_stiffness);
    if (load_drop && peak >= load_drop->compression) residual += lost_loading_force() / unloading_stiffness;
    return residual;
}

CampbellContact::CampbellContact(double mass, double speed, double yield_force, double crush_stiffness,
    double unloading_stiffness) : CampbellContact(mass, speed, {yield_force, crush_stiffness, unloading_stiffness}) {}

CampbellContact::CampbellContact(double mass, double speed, const CampbellMaterial& material)
    : speed_(speed), yield_force_(material.yield_force) {
    const auto& [yield_force, crush_stiffness, unloading_stiffness, drop] = material;
    if (!std::isfinite(mass) || !(mass > 0) || !std::isfinite(speed) || !(speed > 0) ||
        !std::isfinite(yield_force) || yield_force < 0 ||
        !std::isfinite(crush_stiffness) || !(crush_stiffness > 0) ||
        !std::isfinite(unloading_stiffness) || unloading_stiffness < crush_stiffness) {
        throw std::invalid_argument("Expected positive mass, speed and crush stiffness, nonnegative yield force, and unloading stiffness at least crush stiffness");
    }
    if (drop && (!std::isfinite(drop->compression) || !(drop->compression > yield_force / unloading_stiffness) ||
        !(drop->retained_force_fraction > 0 && drop->retained_force_fraction < 1) ||
        !std::isfinite(material.lost_loading_force()))) {
        throw std::invalid_argument("Load drop must follow yield and retain a force fraction strictly between zero and one");
    }
    constexpr double half_pi = 1.57079632679489661923;
    const double root_mass = std::sqrt(mass);
    const double elastic_root = std::sqrt(unloading_stiffness);
    const double crush_root = std::sqrt(crush_stiffness);
    elastic_frequency_ = elastic_root / root_mass;
    elastic_impedance_ = elastic_root * root_mass;
    crush_frequency_ = crush_root / root_mass;
    crush_impedance_ = crush_root * root_mass;
    const double elastic_peak_force = elastic_impedance_ * speed;
    if (!std::isfinite(elastic_peak_force) || !(elastic_peak_force > 0) ||
        !std::isfinite(elastic_frequency_) || !(elastic_frequency_ > 0) ||
        !std::isfinite(crush_frequency_) || !(crush_frequency_ > 0) ||
        !std::isfinite(crush_impedance_) || !(crush_impedance_ > 0)) {
        throw std::invalid_argument("Campbell contact force scale is outside the supported numeric range");
    }

    if (yield_force >= elastic_peak_force) {
        yield_time_ = peak_time_ = half_pi / elastic_frequency_;
        peak_force_ = elastic_peak_force;
        peak_compression_ = speed / elastic_frequency_;
        rebound_speed_ = speed;
    } else {
        // The elastic branch meets the Campbell force offset at yield. The loading stiffness
        // then drops to the crush stiffness, while unloading follows the elastic slope.
        const double fraction = yield_force / elastic_peak_force;
        yield_time_ = std::asin(fraction) / elastic_frequency_;
        yield_compression_ = yield_force / unloading_stiffness;
        speed_at_yield_ = speed * std::sqrt((1 - fraction) * (1 + fraction));
        const double drive_force = crush_impedance_ * speed_at_yield_;
        peak_force_ = std::hypot(yield_force, drive_force);
        peak_time_ = yield_time_ + std::atan2(drive_force, yield_force) / crush_frequency_;
        const double post_yield_compression = (speed_at_yield_ / crush_frequency_) *
            ((drive_force / peak_force_) / (1 + yield_force / peak_force_));
        peak_compression_ = yield_compression_ + post_yield_compression;
        residual_compression_ = post_yield_compression * (1 - crush_stiffness / unloading_stiffness);
        rebound_speed_ = minimum(speed, peak_force_ / elastic_impedance_);
    }
    if (drop && drop->compression <= peak_compression_) {
        const double force_before = yield_force + crush_stiffness * (drop->compression - yield_compression_);
        const double fraction = minimum(1.0, force_before / peak_force_);
        const double drive = peak_force_ * std::sqrt((1 - fraction) * (1 + fraction));
        const double start = peak_time_ - std::atan2(drive, force_before) / crush_frequency_;
        const double force_after = drop->retained_force_fraction * force_before;
        const double closing = drive / crush_impedance_;
        after_drop_ = LoadingBranch{start, drop->compression, closing, force_after};
        peak_force_ = std::hypot(force_after, drive);
        peak_time_ = start + std::atan2(drive, force_after) / crush_frequency_;
        peak_compression_ = drop->compression + (closing / crush_frequency_) *
            ((drive / peak_force_) / (1 + force_after / peak_force_));
        residual_compression_ = material.residual_at_peak(peak_compression_);
        rebound_speed_ = minimum(speed, peak_force_ / elastic_impedance_);
    }
    release_time_ = peak_time_ + half_pi / elastic_frequency_;
    if (!std::isfinite(release_time_) || !(release_time_ > peak_time_) || !(peak_time_ > 0) ||
        !std::isfinite(peak_compression_) || !(peak_compression_ > 0) || !std::isfinite(residual_compression_) ||
        !std::isfinite(rebound_speed_) || !(rebound_speed_ > 0)) {
        throw std::invalid_argument("Campbell contact pulse is outside the supported numeric range");
    }
}

CompliantContactSample CampbellContact::at(double time) const noexcept {
    if (time >= release_time_) {
        return {residual_compression_ - rebound_speed_ * (time - release_time_), -rebound_speed_, 0};
    }
    if (time < yield_time_) {
        const double phase = elastic_frequency_ * time;
        const double sine = std::sin(phase);
        return {speed_ / elastic_frequency_ * sine, speed_ * std::cos(phase), elastic_impedance_ * speed_ * sine};
    }
    if (time < peak_time_) {
        const auto branch = after_drop_ && time >= after_drop_->time ? *after_drop_ :
            LoadingBranch{yield_time_, yield_compression_, speed_at_yield_, yield_force_};
        const double phase = crush_frequency_ * (time - branch.time);
        const double sine = std::sin(phase), cosine = std::cos(phase);
        const double force_speed_sine = branch.force * sine / crush_impedance_;
        const double compression = branch.compression +
            (branch.closing * sine - force_speed_sine * std::tan(phase / 2)) / crush_frequency_;
        const double closing = branch.closing * cosine - force_speed_sine;
        return {compression, closing, branch.force * cosine + crush_impedance_ * branch.closing * sine};
    }
    const double phase = elastic_frequency_ * (time - peak_time_);
    const double cosine = maximum(0, std::cos(phase));
    return {residual_compression_ + rebound_speed_ / elastic_frequency_ * cosine,
        -rebound_speed_ * std::sin(phase), peak_force_ * cosine};
}

}  // namespace junction
