#include "rollover.h"

#include <algorithm>
#include <array>
#include <cmath>

namespace junction {
namespace {

using Vector = std::array<double, 3>;
using Quaternion = std::array<double, 4>;
constexpr Vector up{0, 0, 1};
constexpr double gravity = 9.81;
constexpr double ground_slop = 0.002;
constexpr int contact_iterations = 8;

Vector add(Vector a, Vector b) noexcept {
    return {a[0] + b[0], a[1] + b[1], a[2] + b[2]};
}

Vector scale(Vector v, double k) noexcept {
    return {v[0] * k, v[1] * k, v[2] * k};
}

double dot(Vector a, Vector b) noexcept {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

Vector cross(Vector a, Vector b) noexcept {
    return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]};
}

Vector rotate(Quaternion q, Vector v) noexcept {
    const Vector axis{q[1], q[2], q[3]};
    const auto twice = scale(cross(axis, v), 2);
    return add(add(v, scale(twice, q[0])), cross(axis, twice));
}

Vector inverse_world_inertia(Quaternion q, Vector diagonal, Vector v) noexcept {
    auto local = rotate({q[0], -q[1], -q[2], -q[3]}, v);
    for (std::size_t axis = 0; axis < local.size(); ++axis) local[axis] *= diagonal[axis];
    return rotate(q, local);
}

Quaternion advance_orientation(Quaternion q, Vector omega, double dt) noexcept {
    const Vector axis{q[1], q[2], q[3]};
    const auto rotated = add(axis, scale(add(scale(omega, q[0]), cross(omega, axis)), dt / 2));
    Quaternion next{q[0] - dot(omega, axis) * dt / 2, rotated[0], rotated[1], rotated[2]};
    double square = 0;
    for (const double component : next) square += component * component;
    const double length = std::sqrt(square);
    for (double& component : next) component /= length;
    return next;
}

struct Contact {
    Vector arm, tangent;
    double normal, rebound;
};

Vector load_vector(const double* values) noexcept {
    return {values[0], values[1], values[2]};
}

}  // namespace

void advance_rollover_body(double* state, const double* settings, std::size_t substeps, double dt, double* report) noexcept {
    auto center = load_vector(state), velocity = load_vector(state + 7), momentum = load_vector(state + 10);
    Quaternion orientation{state[3], state[4], state[5], state[6]};
    const double inverse_mass = settings[0], plane = settings[7], friction = settings[8], restitution = settings[9];
    const auto diagonal = load_vector(settings + 1), half = load_vector(settings + 4);
    std::fill(report, report + rollover_result_size, 0.0);
    for (std::size_t step = 0; step < substeps; ++step) {
        velocity[2] -= gravity * dt;
        orientation = advance_orientation(orientation, inverse_world_inertia(orientation, diagonal, momentum), dt);
        center = add(center, scale(velocity, dt));
        std::array<Contact, 8> contacts{};
        std::size_t count = 0;
        double penetration = 0;
        const auto point_speed = [&](Vector arm) {
            return add(velocity, cross(inverse_world_inertia(orientation, diagonal, momentum), arm));
        };
        for (const double x : {-half[0], half[0]}) {
            for (const double y : {-half[1], half[1]}) {
                for (const double z : {-half[2], half[2]}) {
                    const auto arm = rotate(orientation, {x, y, z});
                    const double gap = center[2] + arm[2] - plane;
                    if (gap > ground_slop) continue;
                    penetration = std::max(penetration, -gap);
                    const double normal_speed = point_speed(arm)[2];
                    contacts[count++] = {arm, {0, 0, 0}, 0, normal_speed < -0.8 ? -normal_speed * restitution : 0};
                }
            }
        }
        const auto effective = [&](Vector arm, Vector direction) {
            const auto torque = cross(arm, direction);
            return inverse_mass + dot(torque, inverse_world_inertia(orientation, diagonal, torque));
        };
        const auto apply = [&](Vector arm, Vector impulse) {
            velocity = add(velocity, scale(impulse, inverse_mass));
            momentum = add(momentum, cross(arm, impulse));
        };
        for (int pass = 0; pass < contact_iterations; ++pass) {
            for (std::size_t i = 0; i < count; ++i) {
                auto& contact = contacts[i];
                const auto arm = contact.arm;
                const double previous_normal = contact.normal;
                contact.normal = std::max(0.0, previous_normal + (contact.rebound - point_speed(arm)[2]) / effective(arm, up));
                apply(arm, scale(up, contact.normal - previous_normal));
                auto slide = point_speed(arm);
                slide[2] = 0;
                const double speed = std::sqrt(dot(slide, slide));
                auto desired = contact.tangent;
                if (speed > 1e-10) {
                    const auto direction = scale(slide, 1 / speed);
                    desired = add(contact.tangent, scale(direction, -speed / effective(arm, direction)));
                }
                const double required = std::sqrt(dot(desired, desired)), limit = friction * contact.normal;
                const auto tangent = required > limit ? scale(desired, limit / required) : desired;
                apply(arm, add(tangent, scale(contact.tangent, -1)));
                contact.tangent = tangent;
            }
        }
        center[2] += penetration;
        double total = 0;
        for (std::size_t i = 0; i < count; ++i) total += contacts[i].normal;
        report[0] += total;
        report[1] = std::max(report[1], penetration);
        report[2] = static_cast<double>(count);
    }
    std::copy(center.begin(), center.end(), state);
    std::copy(orientation.begin(), orientation.end(), state + 3);
    std::copy(velocity.begin(), velocity.end(), state + 7);
    std::copy(momentum.begin(), momentum.end(), state + 10);
}

}  // namespace junction
