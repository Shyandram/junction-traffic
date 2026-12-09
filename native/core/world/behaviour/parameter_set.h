#pragma once

#include "world/behaviour/families.h"
#include "world/behaviour/pooling.h"
#include "world/behaviour/sampler.h"
#include "world/profile.h"

#include <array>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

struct yyjson_val;

namespace junction::world::behaviour {

// v0.9 T10: the C++ loader of a compiled parameter set (the output of library/behaviour/parameter-set.js compileParameterSet) and the per-arrival
// profile sampler it feeds. The set rides in the scenario manifest as closed_loop.behaviour_set:
//
//   { "seed": <safe integer>, "zero_variance": <bool, default false>,
//     "parameter_set": { "modelVersion": "...", "entries": [ <compiled entry> ... ], "existing": [ ... data only, ignored ] } }
//
// A compiled entry carries: engine ("corridor"), quantity, family, median, sigma, loadings {z1..z4}, gamma, gammaSigma, delta (the last three must be all
// zero in this version), bounds ([lo, hi]; JSON null stands for an infinite bound), kind, unit, sourceLevel (class, group, all or prior: the pooling level
// the entry sits at, D7), sourceKey, inventory, tag, provenance and the optional note, codeRef and citation. Every non-zero loading names a provenance
// tag in provenance["loadings.<z>"]. Tags: [選擇] (a retained code value), [cited] (prior level only), [假設], or fit:<procedure id> (a fitted value).
// The draws use the same key text as library/behaviour/streams.js, [modelVersion, seed, purpose, vehicleId, []], through world/engine_streams.h.

// The quantities this core knows, all of the corridor engine. The first four are the library registry (library/behaviour/quantities.js);
// Headway and DesiredSpeedFactor are v0.9 T10 additions (D31, D32) with the provisional family lognormal, declared for the wiring of T12.
enum class Quantity : std::uint8_t { Acceleration, MaxDecel, ComfortDecel, Gap, Headway, DesiredSpeedFactor };
constexpr std::size_t kQuantityCount = 6;

struct QuantityInfo {
    Quantity id;
    std::string_view engine;
    std::string_view name;
    std::string_view unit;
    Family family;
    bool physical;  // kind "physical" (a capability, bounded by the library field range) rather than "trait"
    double lo;
    double hi;
};
const QuantityInfo& quantity_info(Quantity quantity);
// nullptr when (engine, name) is not a quantity of this core.
const QuantityInfo* find_quantity(std::string_view engine, std::string_view name);

struct Entry {
    Quantity quantity;
    Level level;
    std::string key;  // class id, group id, "all" or "prior"
    Param param;
    std::string tag;
    std::vector<std::string> inventory;
};

class BehaviourSet {
public:
    // Validates every entry as compileParameterSet does (plus the C++ restrictions above) and throws std::runtime_error naming the entry on the first problem.
    static std::shared_ptr<const BehaviourSet> parse(yyjson_val* object, const std::string& context = "closed_loop.behaviour_set");

    const std::string& model_version() const { return stream_.version; }
    std::int64_t seed() const { return stream_.seed; }
    bool zero_variance() const { return stream_.zero_variance; }
    const std::vector<Entry>& entries() const { return entries_; }

    // The entry that answers for (quantity, class): class, then group, then all, then prior. nullptr when the set has none (the profile keeps its table value).
    const Entry* lookup(Quantity quantity, std::string_view class_id) const;
    // The per-vehicle value of one quantity (draw of purpose trait.corridor.<quantity>); nullopt when lookup finds no entry.
    std::optional<double> trait(Quantity quantity, std::string_view vehicle_id, std::string_view class_id) const;

    // Replaces the profile's fields by this vehicle's draws: acceleration, max braking, standstill gap, leader headway (not below one step `dt`),
    // comfort deceleration and desired-speed factor. A quantity the set does not hold leaves its field as it is. Throws when a drawn value is unusable.
    void apply(VehicleProfile& profile, std::string_view vehicle_id, std::string_view class_id, double dt) const;

private:
    StreamKey stream_;
    std::vector<Entry> entries_;
    std::array<std::vector<std::size_t>, kQuantityCount> by_quantity_;  // indices into entries_
};

}  // namespace junction::world::behaviour
