#pragma once

#include <array>
#include <cstdint>
#include <string>
#include <string_view>

namespace junction::world::behaviour {

// Port of library/behaviour/pooling.js (v0.9 T10; D7c phase-1 form): a lookup over pooling levels, no estimation. A lookup tries the vehicle class,
// then its group, then "all", then "prior", and reports the level that answered (the "source level" column of every parameter, D7).
enum class Level : std::uint8_t { Class, Group, All, Prior };

std::string_view level_name(Level level);
bool parse_level(std::string_view name, Level& out);

// two_wheel {motorcycle, bicycle}, light_four_wheel {car}, heavy {bus, heavy_vehicle, articulated_vehicle}.
bool is_group(std::string_view group);
// The group of a vehicle class; throws std::runtime_error for a class without one.
std::string_view group_of(std::string_view class_id);
bool is_vehicle_class(std::string_view class_id);

// The (level, key) pairs a lookup for class_id visits, in order.
struct ChainLink { Level level; std::string key; };
std::array<ChainLink, 4> lookup_chain(std::string_view class_id);

// Latent dimensions of a class: z1 求快, z2 心力負擔, z3 往前鑽, z4 側向餘裕 (quantities.js dimensionsOf): 4 for the two-wheelers, 2 otherwise.
int latent_dimension_count(std::string_view class_id);

}  // namespace junction::world::behaviour
