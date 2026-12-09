#include "world/behaviour/pooling.h"

#include <stdexcept>

namespace junction::world::behaviour {

std::string_view level_name(Level level) {
    switch (level) {
        case Level::Class: return "class";
        case Level::Group: return "group";
        case Level::All: return "all";
        case Level::Prior: return "prior";
    }
    return "";
}

bool parse_level(std::string_view name, Level& out) {
    for (const Level level : {Level::Class, Level::Group, Level::All, Level::Prior}) {
        if (name == level_name(level)) { out = level; return true; }
    }
    return false;
}

bool is_group(std::string_view group) { return group == "two_wheel" || group == "light_four_wheel" || group == "heavy"; }

std::string_view group_of(std::string_view class_id) {
    if (class_id == "motorcycle" || class_id == "bicycle") return "two_wheel";
    if (class_id == "car") return "light_four_wheel";
    if (class_id == "bus" || class_id == "heavy_vehicle" || class_id == "articulated_vehicle") return "heavy";
    throw std::runtime_error("no pooling group for class \"" + std::string(class_id) + "\"");
}

bool is_vehicle_class(std::string_view class_id) {
    return class_id == "car" || class_id == "motorcycle" || class_id == "bicycle" || class_id == "bus" || class_id == "heavy_vehicle" ||
        class_id == "articulated_vehicle";
}

std::array<ChainLink, 4> lookup_chain(std::string_view class_id) {
    return {{{Level::Class, std::string(class_id)}, {Level::Group, std::string(group_of(class_id))}, {Level::All, "all"}, {Level::Prior, "prior"}}};
}

int latent_dimension_count(std::string_view class_id) {
    if (class_id == "motorcycle" || class_id == "bicycle") return 4;
    if (is_vehicle_class(class_id)) return 2;
    throw std::runtime_error("no latent dimensions for class \"" + std::string(class_id) + "\"");
}

}  // namespace junction::world::behaviour
