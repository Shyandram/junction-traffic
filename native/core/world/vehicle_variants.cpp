#include "world/vehicle_variants.h"

#include "yyjson.h"

#include <algorithm>
#include <cmath>
#include <initializer_list>
#include <set>
#include <stdexcept>

namespace junction::world {
namespace {

constexpr double kAxleSumToleranceM = 1e-6;  // the three lengths are written in decimals

[[noreturn]] void refuse(const std::string& who, const std::string& why) {
    throw std::runtime_error("closed_loop.vehicle_variants" + who + ": " + why);
}

// Every key of the object is one of `known`, and none is given twice.
void only_keys(yyjson_val* object, std::initializer_list<const char*> known, const std::string& who) {
    std::set<std::string> seen;
    std::size_t i, n;
    yyjson_val* key;
    yyjson_val* value;
    yyjson_obj_foreach(object, i, n, key, value) {
        const std::string name(yyjson_get_str(key), yyjson_get_len(key));
        if (std::none_of(known.begin(), known.end(), [&](const char* each) { return name == each; })) refuse(who, "unknown key " + name);
        if (!seen.insert(name).second) refuse(who, "key given twice: " + name);
    }
}

double positive(yyjson_val* object, const char* key, const std::string& who) {
    yyjson_val* value = yyjson_obj_get(object, key);
    const double x = yyjson_is_num(value) ? yyjson_get_num(value) : 0.0;
    if (!std::isfinite(x) || x <= 0.0) refuse(who, std::string(key) + " must be a positive finite number");
    return x;
}

}  // namespace

const VehicleProfile& VehicleVariants::size(const std::string& type) const {
    for (const auto& profile : class_sizes) {
        if (profile.type == type) return profile;
    }
    throw std::runtime_error("Unsupported corridor vehicle type: " + type);
}

bool VehicleVariants::apply(const std::string& variant, VehicleProfile& profile, const std::string& who) const {
    if (!present || variant.empty()) return false;
    const auto found = table.find(variant);
    if (found == table.end()) throw std::runtime_error("Unknown vehicle variant for " + who + ": " + variant);
    const VehicleVariant& model = found->second;
    if (model.type != profile.type) {
        throw std::runtime_error("Vehicle variant " + variant + " is not a " + profile.type + ": " + who);
    }
    profile.length_m = model.length_m;
    profile.width_m = model.width_m;
    profile.has_height = true;
    profile.height_m = model.height_m;
    profile.long_vehicle = model.long_vehicle;
    if (model.axles) profile.rear_axle_donor = model.axles;
    return true;
}

VehicleVariants parse_vehicle_variants(yyjson_val* block) {
    if (!yyjson_is_obj(block)) refuse("", "must be an object");
    only_keys(block, {"version", "variants"}, "");
    if (!yyjson_equals_str(yyjson_obj_get(block, "version"), "v1")) refuse("", "version must be v1");
    yyjson_val* rows = yyjson_obj_get(block, "variants");
    if (!yyjson_is_obj(rows)) refuse("", "variants must be an object");

    VehicleVariants result;
    result.present = true;
    std::size_t i, n;
    yyjson_val* key;
    yyjson_val* row;
    yyjson_obj_foreach(rows, i, n, key, row) {
        const std::string id(yyjson_get_str(key), yyjson_get_len(key));
        const std::string who = " " + id;
        if (!yyjson_is_obj(row)) refuse(who, "must be an object");
        only_keys(row, {"class", "length_m", "width_m", "height_m", "long_vehicle", "axles"}, who);
        yyjson_val* cls = yyjson_obj_get(row, "class");
        const VehicleProfile* base = yyjson_is_str(cls) ? find_corridor_profile(yyjson_get_str(cls)) : nullptr;
        if (!base) refuse(who, "class must be one of the core's vehicle classes");
        // A tractor and trailer have fixed lengths of their own.
        if (base->type == "articulated_vehicle") refuse(who, "articulated_vehicle has no variants in v1");
        if (id.size() <= base->type.size() + 1 || id.compare(0, base->type.size() + 1, base->type + ".") != 0) {
            refuse(who, "the id must be " + base->type + ".<model>");
        }
        yyjson_val* long_vehicle = yyjson_obj_get(row, "long_vehicle");
        if (!yyjson_is_bool(long_vehicle)) refuse(who, "long_vehicle must be true or false");
        VehicleVariant model{base->type, positive(row, "length_m", who), positive(row, "width_m", who),
            positive(row, "height_m", who), yyjson_get_bool(long_vehicle), std::nullopt};
        yyjson_val* axles = yyjson_obj_get(row, "axles");
        if (!axles) refuse(who, "axles must be given (null: the class's, scaled by length)");
        if (!yyjson_is_null(axles)) {
            if (!yyjson_is_obj(axles)) refuse(who, "axles must be an object or null");
            only_keys(axles, {"wheelbase_m", "overhang_front_m", "overhang_rear_m", "max_steer_rad", "steer_rate_radps"}, who + " axles");
            // Giving a class without axles a set would switch on steering it does not have: driver behaviour, not size.
            if (!base->rear_axle_donor) refuse(who, base->type + " has no axles in the core; axles must be null");
            const RearAxleDonor given{model.length_m, positive(axles, "wheelbase_m", who), positive(axles, "overhang_front_m", who),
                positive(axles, "overhang_rear_m", who), positive(axles, "max_steer_rad", who), positive(axles, "steer_rate_radps", who)};
            if (std::abs(given.overhang_front_m + given.wheelbase_m + given.overhang_rear_m - model.length_m) > kAxleSumToleranceM) {
                refuse(who, "overhang_front_m + wheelbase_m + overhang_rear_m must equal length_m");
            }
            if (given.max_steer_rad >= 1.5707963267948966) refuse(who, "max_steer_rad must be less than a right angle");
            model.axles = given;
        }
        if (!result.table.emplace(id, model).second) refuse(who, "given twice");
        for (auto& size : result.class_sizes) {
            if (size.type != model.type) continue;
            size.length_m = std::max(size.length_m, model.length_m);
            size.width_m = std::max(size.width_m, model.width_m);
        }
    }
    result.car_width_m = result.size("car").width_m;
    return result;
}

}  // namespace junction::world
