#pragma once

#include "contact.h"

#include <array>
#include <cstddef>
#include <functional>
#include <optional>
#include <vector>

namespace junction {

enum class GuardrailTermination { unspecified, unloaded, rail_end, support_failure, interrupted };

struct ReleasedGuardrailPlasticState {
    double angle = 0, permanent_angle = 0, moment = 0, dissipated_energy = 0;

    bool operator==(const ReleasedGuardrailPlasticState& other) const noexcept {
        return angle == other.angle && permanent_angle == other.permanent_angle &&
            moment == other.moment && dissipated_energy == other.dissipated_energy;
    }
};

struct SpatialGuardrailPlasticState {
    std::array<double, 3> angle{}, permanent_angle{}, moment{};
    std::array<double, 4> previous_attitude{1, 0, 0, 0};
    double dissipated_energy = 0;

    bool operator==(const SpatialGuardrailPlasticState& other) const noexcept {
        return angle == other.angle && permanent_angle == other.permanent_angle && moment == other.moment &&
            previous_attitude == other.previous_attitude && dissipated_energy == other.dissipated_energy;
    }
};

struct ReleasedGuardrailBending {
    double stiffness, damping;
    struct Plasticity {
        double yield_moment, post_yield_stiffness;
        std::optional<double> fracture_work = std::nullopt;
    };
    std::optional<Plasticity> plasticity = std::nullopt;
    bool spatial = false;

    bool valid() const noexcept;
    void update_plasticity(double angle, ReleasedGuardrailPlasticState& state) const noexcept;
    void update_plasticity(std::array<double, 3> increment, SpatialGuardrailPlasticState& state) const noexcept;
    double stored_energy(const SpatialGuardrailPlasticState& state) const noexcept;
};

struct GuardrailPanelFoldSpec {
    double yield_energy, resistance, half_span, max_depth;
};

struct GuardrailJointPlasticity {
    double yield_force, post_yield_stiffness;
    bool valid(double stiffness) const noexcept;
};

struct GuardrailJointPlasticState {
    double permanent_offset = 0, dissipated_energy = 0;
};

struct GuardrailJointTensionSpec {
    double stiffness, slack;
    std::optional<double> failure_tension = std::nullopt;
    bool valid() const noexcept;
};

struct GuardrailJointTensionState {
    double extension, tension, stored_energy;
};

struct GuardrailTensionLink {
    GuardrailJointTensionSpec law;
    // Installed center-to-center vector in the run's longitudinal and transverse axes.
    PlaneVector chord;
    bool valid() const noexcept;
    GuardrailJointTensionState load(double displacement_difference) const noexcept;
    double average_transverse_force(double displacement_difference, double travel) const noexcept;

private:
    double extension(double difference, double length) const noexcept;
};

struct GuardrailDynamicsSpec {
    double mass_per_length, support_damping, contact_stiffness;
    bool plastic_support = false;
    bool release_isolated_sections = false;
    bool release_connected_spans = false;
    bool follow_contact = false;
    bool follow_vehicle_surface = false;
    double contact_friction = 0;
    bool record_contact_start = false;
    std::optional<ReleasedGuardrailBending> released_bending = std::nullopt;
    bool isolated_section_roll = false;
    bool connected_span_roll = false;
    std::optional<GuardrailPanelFoldSpec> released_panel_fold = std::nullopt;
    bool supported_beam_contacts = false;
    std::optional<double> panel_depth = std::nullopt;
    bool event_timed_support_failure = false;
    std::optional<GuardrailJointPlasticity> supported_joint_plasticity = std::nullopt;
    std::optional<GuardrailJointTensionSpec> supported_joint_tension = std::nullopt;
    bool released_lane_road = false;
};

struct GuardrailSurfaceStation {
    double station, center, half_width;
};

// Coordinates are along the run and positive toward the rail. Stations are ordered along the run.
std::optional<PlaneVector> guardrail_surface_witness(const std::vector<PlaneVector>& outline,
    const std::vector<GuardrailSurfaceStation>& stations, PlaneVector previous);

struct GuardrailPostCurve {
    struct Point { double displacement, force; };
    std::vector<Point> points;
    std::optional<double> first_fracture_displacement = std::nullopt;

    bool valid() const noexcept;
    double force(double displacement) const noexcept;
    double work(double from, double to) const noexcept;
    double unloading_stiffness() const noexcept;
    double elastic_displacement(double displacement, double peak, double stiffness) const noexcept;
    double slope_bound() const noexcept;
    std::optional<double> first_displacement_at_force(double load) const noexcept;
};

struct GuardrailDynamicSection {
    struct PlasticSupport {
        double yield_force, post_yield_stiffness, offset;
    };
    double mass, stiffness, damping;
    double displacement = 0, velocity = 0;
    double post_stiffness = 0;
    std::optional<PlasticSupport> plastic = std::nullopt;
    struct PostLoading { const GuardrailPostCurve* curve; double peak; };
    std::optional<PostLoading> post_loading = std::nullopt;
    struct JointPlastic {
        GuardrailJointPlasticity law;
        GuardrailJointPlasticState state;
    };
    // Relative transverse displacement of this section minus the next section.
    std::optional<JointPlastic> next_joint_plastic = std::nullopt;
    std::optional<GuardrailTensionLink> next_joint_tension = std::nullopt;
};

struct GuardrailDynamicContact {
    struct LoadPoint {
        std::size_t section = 0;
        double projection = 0;
    };
    std::array<LoadPoint, 2> load;
    double effective_mass, stiffness;
    double approach_velocity, compression = 0;
    struct Friction {
        double force_ratio;  // Coefficient times the length of the normal gradient.
        double velocity, inverse_mass, cross_inverse_mass;
        double rail_projection_ratio;  // Tangent projection divided by the normal projection.
    };
    std::optional<Friction> friction = std::nullopt;
    bool orthogonal_load = false;
    double load_scale = 1;

    double spring_energy() const noexcept { return 0.5 * stiffness * compression * compression; }
};

struct GuardrailDynamicStep {
    struct PostCrack { std::size_t section; double time, deflection, force; };
    double impulse = 0, vehicle_travel = 0, support_dissipation = 0, contact_dissipation = 0;
    double tangent_impulse = 0, tangent_travel = 0;
    double plastic_work_j = 0, contact_plastic_work_j = 0;
    double edge_spring_loss = 0;
    double peak_compression = 0;
    std::optional<double> release_time;
    std::optional<double> edge_time;
    bool support_limit_reached = false;
    std::vector<PostCrack> post_cracks;
};

// Observe each committed midpoint interval, including the free motion after unloading or leaving the rail.
using GuardrailSupportLimit = std::function<bool(const std::vector<GuardrailDynamicSection>&,
    const std::vector<GuardrailDynamicSection>&, double)>;

// Section displacements are measured from their installation centers along the same transverse axis.
// The joint at i connects sections i and i + 1. A zero joint stiffness represents a disconnected span.
// Load projections map a section displacement to displacement along the vehicle's contact normal.
// approach_velocity is the vehicle point velocity along that normal, before subtracting rail motion.
// release_time is relative to the start of the step. The caller retires the contact after release.
GuardrailDynamicStep advance_guardrail_dynamics(std::vector<GuardrailDynamicSection>& sections,
    const std::vector<double>& joints, double dt, GuardrailDynamicContact* contact = nullptr,
    const GuardrailSupportLimit& support_limit = {});

// The edge predicate receives elapsed time and the vehicle's normal and tangential travel. Edge exit retires the
// load for the remainder of the step and dissipates any energy still stored in the contact spring.
GuardrailDynamicStep advance_guardrail_contact_to_edge(std::vector<GuardrailDynamicSection>& sections,
    const std::vector<double>& joints, double dt, GuardrailDynamicContact& contact,
    const std::function<bool(double, double, double)>& beyond_edge, const GuardrailSupportLimit& support_limit = {});

}  // namespace junction
