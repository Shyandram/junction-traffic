#include "world/behaviour/parameter_set.h"

#include "yyjson.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <initializer_list>
#include <iterator>
#include <limits>
#include <set>
#include <stdexcept>
#include <tuple>

namespace junction::world::behaviour {
namespace {

constexpr double kInf = std::numeric_limits<double>::infinity();
constexpr std::int64_t kMaxSafeInt = 9007199254740991LL;

// The library registry (library/behaviour/quantities.js, corridor rows; the max_decel_mps2 range is FIELDS.max_decel_mps2 of library/schema.js) and the two T10 additions.
const std::array<QuantityInfo, kQuantityCount> kQuantities = {{
    {Quantity::Acceleration, "corridor", "acceleration", "m/s²", Family::LogNormal, false, 0, kInf},
    {Quantity::MaxDecel, "corridor", "max_decel_mps2", "m/s²", Family::TruncNormal, true, 0.5, 15},
    {Quantity::ComfortDecel, "corridor", "comfort_decel_mps2", "m/s²", Family::LogNormal, false, 0, kInf},
    {Quantity::Gap, "corridor", "gap", "m", Family::LogNormal, false, 0, kInf},
    {Quantity::Headway, "corridor", "headway_s", "s", Family::LogNormal, false, 0, kInf},
    {Quantity::DesiredSpeedFactor, "corridor", "desired_speed_factor", "1", Family::LogNormal, false, 0, kInf},
}};

// quantities.js SITUATIONS and DYNAMIC_FEATURES: the names a set may mention (with a zero coefficient) in gamma, gammaSigma and delta.
const char* const kSituations[] = {"congestion", "rain", "low_visibility", "night", "site_tunnel", "site_work_zone", "site_school",
    "pedestrian_present", "enforcement", "neighbour_vehicle", "flashing_green"};
const char* const kDynamicFeatures[] = {"waiting_time_s", "rejected_gaps", "others_violations", "cut_in", "memory"};

std::string text(yyjson_val* value) { return std::string(yyjson_get_str(value), yyjson_get_len(value)); }

bool is_text(yyjson_val* value) { return yyjson_is_str(value) && yyjson_get_len(value) > 0; }

bool is_fit_tag(const std::string& tag) {
    if (tag.size() <= 4 || tag.compare(0, 4, "fit:") != 0) return false;
    return std::none_of(tag.begin(), tag.end(), [](unsigned char c) { return std::isspace(c) != 0; });
}
bool valid_provenance_tag(const std::string& tag) { return tag == "[cited]" || tag == "[假設]" || is_fit_tag(tag); }
bool valid_entry_tag(const std::string& tag) { return tag == "[選擇]" || valid_provenance_tag(tag); }

void check_keys(yyjson_val* object, std::initializer_list<const char*> allowed, const std::string& context) {
    std::size_t idx = 0, max = 0;
    yyjson_val* key = nullptr;
    yyjson_val* value = nullptr;
    yyjson_obj_foreach(object, idx, max, key, value) {
        const std::string name = text(key);
        if (std::none_of(allowed.begin(), allowed.end(), [&](const char* a) { return name == a; })) {
            throw std::runtime_error(context + ": unknown field \"" + name + "\"");
        }
    }
}

yyjson_val* require(yyjson_val* object, const char* key, const std::string& context) {
    yyjson_val* value = yyjson_obj_get(object, key);
    if (!value) throw std::runtime_error(context + ": missing \"" + key + "\"");
    return value;
}

double finite_number(yyjson_val* value, const std::string& what) {
    if (!value || !yyjson_is_num(value) || !std::isfinite(yyjson_get_num(value))) throw std::runtime_error(what + " must be a finite number");
    return yyjson_get_num(value);
}

// loadings, gamma, gammaSigma, delta: an object of finite numbers whose keys come from `names`.
template <typename Names, std::size_t N>
std::vector<std::pair<std::string, double>> coefficient_group(yyjson_val* group, const Names (&names)[N], const char* label, const std::string& context) {
    std::vector<std::pair<std::string, double>> out;
    if (!group) return out;
    if (!yyjson_is_obj(group)) throw std::runtime_error(context + ": " + label + " must be an object");
    std::size_t idx = 0, max = 0;
    yyjson_val* key = nullptr;
    yyjson_val* value = nullptr;
    yyjson_obj_foreach(group, idx, max, key, value) {
        const std::string name = text(key);
        if (std::none_of(std::begin(names), std::end(names), [&](const char* n) { return name == n; })) {
            throw std::runtime_error(context + ": unknown " + label + " \"" + name + "\"");
        }
        out.emplace_back(name, finite_number(value, context + ": " + label + " \"" + name + "\""));
    }
    return out;
}

const char* const kDimensions[] = {"z1", "z2", "z3", "z4"};

int dimensions_allowed(Level level, const std::string& key) {
    if (level == Level::Class) return latent_dimension_count(key);
    if (level == Level::Group && key == "two_wheel") return 4;
    return 2;
}

Entry parse_entry(yyjson_val* raw, std::size_t index) {
    if (!yyjson_is_obj(raw)) throw std::runtime_error("entry " + std::to_string(index) + " must be an object");
    // The name is only for messages; it is rebuilt as far as the fields allow.
    const auto field_text = [&](const char* key) { yyjson_val* v = yyjson_obj_get(raw, key); return v && yyjson_is_str(v) ? text(v) : std::string("?"); };
    const std::string name = "entry " + field_text("engine") + "." + field_text("quantity") + " at " + field_text("sourceLevel") + ":" + field_text("sourceKey");
    const auto fail = [&](const std::string& message) -> void { throw std::runtime_error(name + ": " + message); };
    check_keys(raw, {"engine", "quantity", "family", "median", "sigma", "loadings", "gamma", "gammaSigma", "delta", "bounds", "kind", "unit",
        "sourceLevel", "sourceKey", "inventory", "tag", "provenance", "note", "codeRef", "citation"}, name);

    yyjson_val* engine = yyjson_obj_get(raw, "engine");
    yyjson_val* quantity_name = yyjson_obj_get(raw, "quantity");
    if (!is_text(engine) || !is_text(quantity_name)) fail("engine and quantity are required");
    const QuantityInfo* info = find_quantity(text(engine), text(quantity_name));
    if (!info) fail("unknown quantity " + text(engine) + "." + text(quantity_name));

    Entry entry;
    entry.quantity = info->id;
    yyjson_val* level_value = yyjson_obj_get(raw, "sourceLevel");
    yyjson_val* key_value = yyjson_obj_get(raw, "sourceKey");
    if (!is_text(level_value) || !parse_level(text(level_value), entry.level)) fail("level \"" + field_text("sourceLevel") + "\" is not one of class, group, all, prior");
    if (!is_text(key_value)) fail("sourceKey is required");
    entry.key = text(key_value);
    if (entry.level == Level::Class && !is_vehicle_class(entry.key)) fail("class key \"" + entry.key + "\" is not a vehicle class of the corridor engine");
    if (entry.level == Level::Group && !is_group(entry.key)) fail("group key \"" + entry.key + "\" is not one of two_wheel, light_four_wheel, heavy");
    if (entry.level == Level::All && entry.key != "all") fail("key must be \"all\" at level all");
    if (entry.level == Level::Prior && entry.key != "prior") fail("key must be \"prior\" at level prior");

    // Optional descriptive fields must agree with the quantity registry when present.
    if (yyjson_val* family = yyjson_obj_get(raw, "family")) {
        Family parsed;
        if (!is_text(family) || !parse_family(text(family), parsed) || parsed != info->family) fail("family must be " + std::string(family_name(info->family)));
    }
    if (yyjson_val* unit = yyjson_obj_get(raw, "unit")) {
        if (!is_text(unit) || text(unit) != info->unit) fail("unit must be " + std::string(info->unit));
    }
    if (yyjson_val* kind = yyjson_obj_get(raw, "kind")) {
        if (!is_text(kind) || text(kind) != (info->physical ? "physical" : "trait")) fail(std::string("kind must be ") + (info->physical ? "physical" : "trait"));
    }
    if (yyjson_val* bounds = yyjson_obj_get(raw, "bounds")) {
        bool ok = yyjson_is_arr(bounds) && yyjson_arr_size(bounds) == 2;
        if (ok) {
            yyjson_val* lo = yyjson_arr_get(bounds, 0);
            yyjson_val* hi = yyjson_arr_get(bounds, 1);
            const bool lo_ok = yyjson_is_null(lo) ? info->lo == -kInf : (yyjson_is_num(lo) && yyjson_get_num(lo) == info->lo);
            const bool hi_ok = yyjson_is_null(hi) ? info->hi == kInf : (yyjson_is_num(hi) && yyjson_get_num(hi) == info->hi);
            ok = lo_ok && hi_ok;
        }
        if (!ok) fail("bounds must equal the library range of the quantity");
    }

    entry.param.family = info->family;
    entry.param.lo = info->lo;
    entry.param.hi = info->hi;
    entry.param.median = finite_number(yyjson_obj_get(raw, "median"), name + ": median");
    entry.param.sigma = finite_number(yyjson_obj_get(raw, "sigma"), name + ": sigma");
    if (entry.param.sigma < 0) fail("sigma must be finite and >= 0");
    if (entry.param.median < info->lo || entry.param.median > info->hi) {
        fail("median " + std::to_string(entry.param.median) + " is outside the bounds [" + std::to_string(info->lo) + ", " + std::to_string(info->hi) + "]");
    }
    if (info->family == Family::LogNormal && !(entry.param.median > 0)) fail("median must be > 0 for a lognormal quantity");

    // Provenance of the coefficients.
    std::vector<std::pair<std::string, std::string>> provenance;
    if (yyjson_val* prov = yyjson_obj_get(raw, "provenance")) {
        if (!yyjson_is_obj(prov)) fail("provenance must be an object");
        std::size_t idx = 0, max = 0;
        yyjson_val* key = nullptr;
        yyjson_val* value = nullptr;
        yyjson_obj_foreach(prov, idx, max, key, value) {
            if (!yyjson_is_str(value)) fail("provenance values must be strings");
            provenance.emplace_back(text(key), text(value));
        }
    }
    const auto provenance_of = [&](const std::string& path) -> std::string {
        for (const auto& item : provenance) if (item.first == path) return item.second;
        return {};
    };

    for (const auto& [dimension, loading] : coefficient_group(yyjson_obj_get(raw, "loadings"), kDimensions, "loading", name)) {
        const int k = dimension[1] - '1';
        if (loading != 0 && k >= dimensions_allowed(entry.level, entry.key)) fail("loading on dimension " + dimension + " which level " + std::string(level_name(entry.level)) + " key " + entry.key + " lacks");
        if (loading != 0 && !valid_provenance_tag(provenance_of("loadings." + dimension))) {
            fail("non-zero coefficient loadings." + dimension + " needs provenance \"[cited]\", \"[假設]\" or \"fit:<id>\" (spec 3.2)");
        }
        entry.param.loadings[static_cast<std::size_t>(k)] = loading;
    }
    for (const auto& [situation, value] : coefficient_group(yyjson_obj_get(raw, "gamma"), kSituations, "situation", name)) {
        if (value != 0) fail("gamma." + situation + " is non-zero: the situation inputs are not wired into the C++ arrival sampler yet");
    }
    for (const auto& [situation, value] : coefficient_group(yyjson_obj_get(raw, "gammaSigma"), kSituations, "situation", name)) {
        if (value != 0) fail("variance shift is 0 until sourced (D8c, V2)");
    }
    for (const auto& [feature, value] : coefficient_group(yyjson_obj_get(raw, "delta"), kDynamicFeatures, "dynamic feature", name)) {
        if (value != 0) fail("dynamic-state form is defined in phase 3 (D9b)");
    }

    yyjson_val* tag = yyjson_obj_get(raw, "tag");
    if (!is_text(tag) || !valid_entry_tag(text(tag))) fail("tag must be one of [選擇], [cited], [假設] or fit:<procedure id>");
    entry.tag = text(tag);
    yyjson_val* inventory = yyjson_obj_get(raw, "inventory");
    if (!yyjson_is_arr(inventory) || yyjson_arr_size(inventory) == 0) fail("inventory must be a non-empty array of IDs");
    std::size_t idx = 0, max = 0;
    yyjson_val* item = nullptr;
    yyjson_arr_foreach(inventory, idx, max, item) {
        if (!is_text(item)) fail("inventory must be a non-empty array of IDs");
        entry.inventory.push_back(text(item));
    }
    if (entry.tag == "[cited]" && entry.level != Level::Prior) fail("[cited] is only for a prior-level entry");
    if (entry.level == Level::Prior && !(entry.tag == "[cited]" && is_text(yyjson_obj_get(raw, "citation")))) {
        fail("a prior entry must be tagged \"[cited]\" with a citation (D17a)");
    }
    return entry;
}

}  // namespace

const QuantityInfo& quantity_info(Quantity quantity) { return kQuantities[static_cast<std::size_t>(quantity)]; }

const QuantityInfo* find_quantity(std::string_view engine, std::string_view name) {
    for (const auto& info : kQuantities) if (info.engine == engine && info.name == name) return &info;
    return nullptr;
}

std::shared_ptr<const BehaviourSet> BehaviourSet::parse(yyjson_val* object, const std::string& context) {
    if (!yyjson_is_obj(object)) throw std::runtime_error(context + " must be an object");
    check_keys(object, {"seed", "zero_variance", "parameter_set"}, context);
    auto set = std::make_shared<BehaviourSet>();

    yyjson_val* seed = require(object, "seed", context);
    if (!yyjson_is_int(seed)) throw std::runtime_error(context + ".seed must be a safe integer");
    const std::int64_t seed_value = yyjson_is_uint(seed) && yyjson_get_uint(seed) > static_cast<std::uint64_t>(kMaxSafeInt) ? kMaxSafeInt + 1 : yyjson_get_sint(seed);
    if (seed_value > kMaxSafeInt || seed_value < -kMaxSafeInt) throw std::runtime_error(context + ".seed must be a safe integer");
    set->stream_.seed = seed_value;
    if (yyjson_val* zero = yyjson_obj_get(object, "zero_variance"); zero && !yyjson_is_null(zero)) {
        if (!yyjson_is_bool(zero)) throw std::runtime_error(context + ".zero_variance must be a boolean");
        set->stream_.zero_variance = yyjson_get_bool(zero);
    }

    yyjson_val* compiled = require(object, "parameter_set", context);
    const std::string where = context + ".parameter_set";
    if (!yyjson_is_obj(compiled)) throw std::runtime_error(where + " must be an object");
    check_keys(compiled, {"modelVersion", "entries", "existing"}, where);
    yyjson_val* version = yyjson_obj_get(compiled, "modelVersion");
    if (!is_text(version)) throw std::runtime_error(where + ".modelVersion must be a non-empty string");
    set->stream_.version = text(version);
    if (yyjson_val* existing = yyjson_obj_get(compiled, "existing"); existing && !yyjson_is_null(existing) && !yyjson_is_arr(existing)) {
        throw std::runtime_error(where + ".existing must be an array");
    }
    yyjson_val* entries = require(compiled, "entries", where);
    if (!yyjson_is_arr(entries)) throw std::runtime_error(where + ".entries must be an array");

    std::set<std::tuple<int, int, std::string>> slots;
    std::size_t idx = 0, max = 0;
    yyjson_val* raw = nullptr;
    yyjson_arr_foreach(entries, idx, max, raw) {
        Entry entry;
        try {
            entry = parse_entry(raw, idx);
        } catch (const std::exception& error) {
            throw std::runtime_error(where + ": " + error.what());
        }
        if (!slots.emplace(static_cast<int>(entry.quantity), static_cast<int>(entry.level), entry.key).second) {
            throw std::runtime_error(where + ": entry " + std::string(quantity_info(entry.quantity).engine) + "." + std::string(quantity_info(entry.quantity).name) + " at " +
                std::string(level_name(entry.level)) + ":" + entry.key + ": duplicate (engine, quantity, level, key)");
        }
        set->by_quantity_[static_cast<std::size_t>(entry.quantity)].push_back(set->entries_.size());
        set->entries_.push_back(std::move(entry));
    }
    return set;
}

const Entry* BehaviourSet::lookup(Quantity quantity, std::string_view class_id) const {
    const auto& indices = by_quantity_[static_cast<std::size_t>(quantity)];
    if (indices.empty()) return nullptr;
    for (const auto& link : lookup_chain(class_id)) {
        for (const std::size_t index : indices) {
            const Entry& entry = entries_[index];
            if (entry.level == link.level && entry.key == link.key) return &entry;
        }
    }
    return nullptr;
}

namespace {
std::string trait_purpose(Quantity quantity) {
    const auto& info = quantity_info(quantity);
    return "trait." + std::string(info.engine) + "." + std::string(info.name);
}
}  // namespace

std::optional<double> BehaviourSet::trait(Quantity quantity, std::string_view vehicle_id, std::string_view class_id) const {
    const Entry* entry = lookup(quantity, class_id);
    if (!entry) return std::nullopt;
    Latents latents(stream_, vehicle_id);
    return draw_value(stream_, entry->param, trait_purpose(quantity), vehicle_id, latents);
}

void BehaviourSet::apply(VehicleProfile& profile, std::string_view vehicle_id, std::string_view class_id, double dt) const {
    if (vehicle_id.empty()) throw std::runtime_error("behaviour_set needs a non-empty vehicle id");
    Latents latents(stream_, vehicle_id);  // one cache: z1 and z2 are drawn once for all six quantities
    for (std::size_t q = 0; q < kQuantityCount; ++q) {
        const auto quantity = static_cast<Quantity>(q);
        const Entry* entry = lookup(quantity, class_id);
        if (!entry) continue;
        const double value = draw_value(stream_, entry->param, trait_purpose(quantity), vehicle_id, latents);
        const bool usable = std::isfinite(value) && (quantity == Quantity::Gap ? value >= 0 : value > 0);
        if (!usable) {
            throw std::runtime_error("behaviour_set draw of " + std::string(quantity_info(quantity).name) + " for vehicle " + std::string(vehicle_id) + " is not a usable number");
        }
        switch (quantity) {
            case Quantity::Acceleration: profile.acceleration_mps2 = value; break;
            case Quantity::MaxDecel: profile.braking_mps2 = value; break;
            case Quantity::ComfortDecel: profile.comfort_decel_mps2 = value; break;
            case Quantity::Gap: profile.gap_m = value; break;
            case Quantity::Headway: profile.leader_headway_s = std::max(value, dt); break;
            case Quantity::DesiredSpeedFactor: profile.desired_speed_factor = value; break;
        }
    }
}

}  // namespace junction::world::behaviour
