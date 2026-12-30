#pragma once

#include "world/profile.h"

#include <map>
#include <optional>
#include <string>
#include <vector>

struct yyjson_val;

namespace junction::world {

// closed_loop.vehicle_variants (version v1): the size and steering of a model `class.model` within one of the classes of profile.h.
// The class still decides how it is driven. docs/superpowers/specs/2026-12-26-extension-protocols-design.md section 3.
struct VehicleVariant {
    std::string type;
    double length_m;
    double width_m;
    double height_m;
    bool long_vehicle;
    std::optional<RearAxleDonor> axles;  // none: the class's axles, scaled by length
};

struct VehicleVariants {
    bool present = false;
    std::map<std::string, VehicleVariant> table;
    // Each class's profile with the length and width widened to the largest of its models in the table, for the places that must hold
    // any vehicle of the class. Never smaller than the class: a vehicle without a variant has the class's size. No block: profile.h.
    std::vector<VehicleProfile> class_sizes = corridor_profiles();
    double car_width_m = find_corridor_profile("car")->width_m;  // size("car").width_m, held for the per-step uses

    const VehicleProfile& size(const std::string& type) const;
    // Gives `profile` (the class's) the size and axles of `variant`. False, and nothing done, without the block or without a variant.
    // With the block, a variant that is not in the table or is of another class is refused, naming `who`.
    bool apply(const std::string& variant, VehicleProfile& profile, const std::string& who) const;
};

/** Reads the block; throws on anything it does not know. */
VehicleVariants parse_vehicle_variants(yyjson_val* block);

}  // namespace junction::world
