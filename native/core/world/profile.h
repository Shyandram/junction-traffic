#pragma once

#include <optional>
#include <string>
#include <vector>

namespace junction::world {

struct RearAxleDonor {
    double length_m;
    double wheelbase_m;
    double overhang_front_m;
    double overhang_rear_m;
    double max_steer_rad;
    double steer_rate_radps;
};

/** Calibrated corridor vehicle profile matching research/corridor-world.mjs buildCorridorProfiles(). */
struct VehicleProfile {
    std::string type;
    double length_m;
    double width_m;
    bool has_height;
    double height_m;
    double acceleration_mps2;
    double braking_mps2;
    double gap_m;
    bool long_vehicle;
    std::optional<RearAxleDonor> rear_axle_donor;
    double leader_headway_s = -1.0;  // per-vehicle override (closed_loop.behaviour_source, V6-06); <= 0 keeps the scenario value
    // v0.9 T10 (D15, D32): per-vehicle traits drawn by closed_loop.behaviour_set. Nothing reads them before T12; <= 0 means "not set".
    // braking_mps2 above is the MAX braking capability (D14); comfort_decel_mps2 is the separate preferred deceleration.
    double comfort_decel_mps2 = -1.0;
    double desired_speed_factor = -1.0;
};

inline const std::vector<VehicleProfile>& corridor_profiles() {
    // G26 vehicleGeometry donors at library length. The sedan and scooter lack
    // a sourced overhang pair, so they use symmetric overhangs. The semi-trailer
    // has no library wheelbase and uses the rigid-truck physics preset donor.
    constexpr double sedan_overhang = (4.63 - 2.7) / 2;
    constexpr double scooter_overhang = (1.8 - 1.25) / 2;
    constexpr RearAxleDonor sedan{4.63, 2.7, sedan_overhang, sedan_overhang, 0.6, 0.9};
    constexpr RearAxleDonor scooter{1.8, 1.25, scooter_overhang, scooter_overhang, 0.5, 1.4};
    constexpr RearAxleDonor city_bus{11.98, 6.1, 2.73, 3.3, 0.62, 0.6};
    constexpr RearAxleDonor rigid_truck{11.105, 6.43, 1.28, 3.395, 0.6, 0.6};
    // The bicycle has no usable wheelbase in the G26 donor table.
    static const std::vector<VehicleProfile> profiles = {
        {"car", 4.63, 1.78, true, 1.435, 2.4, 4.0, 1.7, false, sedan},
        {"motorcycle", 1.8, 0.7, false, 0.0, 3.0, 3.5, 0.7, false, scooter},
        {"bicycle", 1.8, 0.65, true, 1.7, 1.0, 3.1, 0.8, false, std::nullopt},
        {"bus", 11.98, 2.49, true, 3.28, 1.2, 3.5, 2.5, true, city_bus},
        {"heavy_vehicle", 11.105, 2.5, true, 3.75, 1.3, 4.0, 2.5, true, rigid_truck},
        {"articulated_vehicle", 16.5, 2.55, true, 3.6, 1.0, 4.0, 3.0, true, rigid_truck},
    };
    return profiles;
}

inline const VehicleProfile* find_corridor_profile(const std::string& type) {
    for (const auto& profile : corridor_profiles()) {
        if (profile.type == type) return &profile;
    }
    return nullptr;
}

}  // namespace junction::world
