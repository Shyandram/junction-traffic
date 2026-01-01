#pragma once

#include <cstddef>

namespace junction {

struct PlaneVector {
    double x;
    double y;
};

struct ContactBody {
    PlaneVector position;
    PlaneVector velocity;
    double yaw_rate;
    double inverse_mass;
    double inverse_inertia;
};

struct ContactResult {
    double normal_impulse;
    double tangent_impulse;
    double closing_speed;
    double dissipated_energy;
    bool applied;
    ContactBody first;
    ContactBody second;
};

ContactResult solve_contact_impulse(ContactBody first, ContactBody second, PlaneVector point,
    PlaneVector normal, double restitution, double friction) noexcept;

struct CompliantContactSample {
    double compression;
    double closing;
    double force;
};

CompliantContactSample sample_compliant_contact(double mass, double speed, double stiffness,
    double restitution, double time) noexcept;

struct GroupContact {
    std::size_t first;
    std::size_t second;
    PlaneVector point;
    PlaneVector normal;
    double restitution;
    double friction;
    bool active = false;
    double normal_impulse = 0.0;
    double tangent_impulse = 0.0;
    double initial_normal_speed = 0.0;
    double initial_tangent_speed = 0.0;
    double dissipated_energy = 0.0;
};

void solve_contact_group(ContactBody* bodies, GroupContact* contacts, std::size_t count, int iterations);

}  // namespace junction
