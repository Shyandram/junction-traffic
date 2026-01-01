#include "contact.h"

#include <cmath>
#include <limits>
#include <vector>

namespace junction {
namespace {

double cross(PlaneVector first, PlaneVector second) noexcept {
    return first.x * second.y - first.y * second.x;
}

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

PlaneVector point_velocity(const ContactBody& body, PlaneVector arm) noexcept {
    return {body.velocity.x - body.yaw_rate * arm.y, body.velocity.y + body.yaw_rate * arm.x};
}

double kinetic_energy(const ContactBody& body) noexcept {
    if (body.inverse_mass == 0.0) {
        return 0.0;
    }
    const double mass = 1.0 / body.inverse_mass;
    const double inertia = body.inverse_inertia != 0.0 ? 1.0 / body.inverse_inertia : 0.0;
    return 0.5 * mass * (body.velocity.x * body.velocity.x + body.velocity.y * body.velocity.y) +
        0.5 * inertia * body.yaw_rate * body.yaw_rate;
}

void apply(ContactBody& body, PlaneVector impulse, PlaneVector arm) noexcept {
    if (body.inverse_mass == 0.0 && body.inverse_inertia == 0.0) {
        return;
    }
    body.velocity.x += impulse.x * body.inverse_mass;
    body.velocity.y += impulse.y * body.inverse_mass;
    body.yaw_rate += cross(arm, impulse) * body.inverse_inertia;
}

struct GroupConstraint {
    GroupContact& contact;
    ContactBody& first;
    ContactBody& second;
    PlaneVector first_arm;
    PlaneVector second_arm;
    PlaneVector tangent;
    double inverse_normal_mass;
    double inverse_tangent_mass;

    PlaneVector relative_speed() const noexcept {
        const auto first_velocity = point_velocity(first, first_arm);
        const auto second_velocity = point_velocity(second, second_arm);
        const PlaneVector relative{second_velocity.x - first_velocity.x, second_velocity.y - first_velocity.y};
        return {dot(relative, contact.normal), dot(relative, tangent)};
    }

    void apply_change(double normal_change, double tangent_change) noexcept {
        const PlaneVector impulse{
            normal_change * contact.normal.x + tangent_change * tangent.x,
            normal_change * contact.normal.y + tangent_change * tangent.y,
        };
        const auto update = [&](ContactBody& body, PlaneVector arm, double sign) {
            if (body.inverse_mass == 0.0 && body.inverse_inertia == 0.0) {
                return;
            }
            body.velocity.x += sign * impulse.x * body.inverse_mass;
            body.velocity.y += sign * impulse.y * body.inverse_mass;
            body.yaw_rate += sign * cross(arm, impulse) * body.inverse_inertia;
        };
        update(first, first_arm, -1.0);
        update(second, second_arm, 1.0);
    }
};

double group_inverse_mass(const GroupConstraint& constraint, PlaneVector axis) noexcept {
    const double first_arm = cross(constraint.first_arm, axis);
    const double second_arm = cross(constraint.second_arm, axis);
    return constraint.first.inverse_mass + constraint.second.inverse_mass +
        constraint.first.inverse_inertia * (first_arm * first_arm) +
        constraint.second.inverse_inertia * (second_arm * second_arm);
}

}  // namespace

ContactResult solve_contact_impulse(ContactBody first, ContactBody second, PlaneVector point,
    PlaneVector normal, double restitution, double friction) noexcept {
    const PlaneVector tangent{-normal.y, normal.x};
    const PlaneVector first_arm{point.x - first.position.x, point.y - first.position.y};
    const PlaneVector second_arm{point.x - second.position.x, point.y - second.position.y};
    const double first_normal_arm = cross(first_arm, normal);
    const double second_normal_arm = cross(second_arm, normal);
    const auto first_velocity = point_velocity(first, first_arm);
    const auto second_velocity = point_velocity(second, second_arm);
    const PlaneVector relative{second_velocity.x - first_velocity.x, second_velocity.y - first_velocity.y};
    const double normal_speed = dot(relative, normal);
    const double inverse_normal_mass = first.inverse_mass + second.inverse_mass +
        first.inverse_inertia * first_normal_arm * first_normal_arm +
        second.inverse_inertia * second_normal_arm * second_normal_arm;
    if (normal_speed >= 0.0 || inverse_normal_mass <= 0.0) {
        return {0.0, 0.0, maximum(0.0, -normal_speed), 0.0, false, first, second};
    }

    const double before = kinetic_energy(first) + kinetic_energy(second);
    const double normal_impulse = -(1.0 + restitution) * normal_speed / inverse_normal_mass;
    double tangent_impulse = 0.0;
    if (friction > 0.0) {
        const double first_tangent_arm = cross(first_arm, tangent);
        const double second_tangent_arm = cross(second_arm, tangent);
        const double inverse_tangent_mass = first.inverse_mass + second.inverse_mass +
            first.inverse_inertia * first_tangent_arm * first_tangent_arm +
            second.inverse_inertia * second_tangent_arm * second_tangent_arm;
        const double coupling = first.inverse_inertia * first_normal_arm * first_tangent_arm +
            second.inverse_inertia * second_normal_arm * second_tangent_arm;
        const double slip = dot(relative, tangent) + coupling * normal_impulse;
        if (inverse_tangent_mass > 0.0) {
            tangent_impulse = maximum(-friction * normal_impulse,
                minimum(friction * normal_impulse, -slip / inverse_tangent_mass));
        }
    }
    const PlaneVector impulse{
        normal_impulse * normal.x + tangent_impulse * tangent.x,
        normal_impulse * normal.y + tangent_impulse * tangent.y,
    };
    apply(first, {-impulse.x, -impulse.y}, first_arm);
    apply(second, impulse, second_arm);
    const double after = kinetic_energy(first) + kinetic_energy(second);
    return {normal_impulse, tangent_impulse, -normal_speed, maximum(0.0, before - after), true, first, second};
}

void solve_contact_group(ContactBody* bodies, GroupContact* contacts, std::size_t count, int iterations) {
    std::vector<GroupConstraint> active;
    active.reserve(count);
    for (std::size_t index = 0; index < count; ++index) {
        auto& contact = contacts[index];
        auto& first = bodies[contact.first];
        auto& second = bodies[contact.second];
        GroupConstraint constraint{
            contact, first, second,
            {contact.point.x - first.position.x, contact.point.y - first.position.y},
            {contact.point.x - second.position.x, contact.point.y - second.position.y},
            {-contact.normal.y, contact.normal.x}, 0.0, 0.0,
        };
        const auto speed = constraint.relative_speed();
        contact.initial_normal_speed = speed.x;
        contact.initial_tangent_speed = speed.y;
        constraint.inverse_normal_mass = group_inverse_mass(constraint, contact.normal);
        constraint.inverse_tangent_mass = group_inverse_mass(constraint, constraint.tangent);
        contact.active = speed.x < 0.0 && constraint.inverse_normal_mass > 0.0;
        if (contact.active) {
            active.push_back(constraint);
        }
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
        if (change <= 1e-9 * scale) {
            break;
        }
    }

    for (const auto& constraint : active) {
        auto& contact = constraint.contact;
        const auto after = constraint.relative_speed();
        contact.dissipated_energy = -0.5 * (contact.normal_impulse * (contact.initial_normal_speed + after.x) +
            contact.tangent_impulse * (contact.initial_tangent_speed + after.y));
    }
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

}  // namespace junction
