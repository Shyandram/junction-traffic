#pragma once

#include <array>
#include <optional>
#include <vector>

namespace junction {

using RagdollPoint = std::array<double, 3>;
using RagdollPoints = std::array<RagdollPoint, 5>;
using FrontProfile = std::vector<std::array<double, 2>>;

struct FrontLandmarks {
    struct Longitudinal {
        double bonnet_leading_edge_setback_m, windscreen_base_height_m, windscreen_wad_m;
        double windscreen_top_setback_m, windscreen_top_height_m;
    };
    double bumper_bottom_m, bumper_top_m, bonnet_leading_edge_m, roof_height_m;
    std::optional<Longitudinal> longitudinal;
};

struct RagdollSpec {
    RagdollPoint origin{}, walk{};
    std::array<double, 2> front{};
    double heading = 0, speed = 0, brake = 7, brake_delay = 0;
    double width = 1.8, ground_mu = 0.6, vehicle_mu = 0.3, ground_z = 0;
    double height = 1.75, mass = 75;
    bool side_on = true, skip_approach = true;
    FrontProfile profile;
    bool has_longitudinal_front = false;
};

const FrontProfile& ragdoll_front(unsigned kind);
double front_windscreen_base_setback(const FrontLandmarks& landmarks);
FrontProfile ragdoll_front(unsigned kind, const FrontLandmarks& landmarks, double vehicle_length);
// Read-only: the joint-point radii (foot to head, m) at the reference height 1.75 m; a body of height h scales them by h / 1.75.
std::array<double, 5> ragdoll_radii();

enum class RagdollSurface { Bumper, BonnetLeadingEdge, Bonnet, Windscreen, Roof, Front, Side, Ground };

struct RagdollContact {
    int part;
    RagdollSurface surface;
    double time;
    RagdollPoint point;
    double closing, wrap;
};

class PedestrianImpact {
public:
    static constexpr double substep = 0.0005;
    static constexpr int state_size = 37;
    static constexpr int contact_size = 8;

    explicit PedestrianImpact(RagdollSpec spec);
    void step_to(double time);
    void run(double until);
    void set_points(const double* points);
    void append_state(std::vector<double>& out, bool contacts) const;
    RagdollPoint center() const;
    RagdollPoint velocity() const;
    double base() const;
    const std::vector<RagdollContact>& contacts() const { return contacts_; }

    const RagdollSpec spec;
    double clock = 0;

private:
    struct Vehicle { double x, y, speed; };
    struct Probe { int segment, part; double t, radius; };
    Vehicle vehicle_at(double t) const;
    RagdollPoint local(const RagdollPoint& point, Vehicle vehicle) const;
    void advance_to_contact();
    void step_once();
    void segments();
    void joints(const std::array<double, 3>& prior_bend);
    void vehicle_contacts(Vehicle vehicle, Vehicle prior, const RagdollPoints& before);
    void ground_contacts(const RagdollPoints& before);
    RagdollPoint point(const Probe& probe, const RagdollPoints& points) const;
    void apply_probe(const Probe& probe, const RagdollPoint& delta);
    void record(const Probe& probe, RagdollSurface surface, const Vehicle* vehicle, const RagdollPoint& normal,
        const RagdollPoint& p, const RagdollPoint& q, std::optional<std::size_t> contour_edge = {});
    double wrap(const RagdollPoint& local_point, std::optional<std::size_t> contour_edge) const;

    double cos_, sin_;
    double time_ = 0, start_ = 0, contact_time_ = -1, peak_speed_ = 0, rest_time_ = 0;
    bool miss_ = false, settled_ = false;
    RagdollPoints position_{}, previous_{};
    std::array<double, 5> radius_{}, inverse_mass_{};
    std::array<double, 4> rest_{};
    std::array<Probe, 17> probes_{};
    std::array<std::array<bool, 8>, 8> touched_{};
    std::vector<RagdollContact> contacts_;
};

}  // namespace junction
