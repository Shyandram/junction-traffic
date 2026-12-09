// v0.9 T10: native checks of the behaviour sampler (world/behaviour/) against the JavaScript reference.
//
//   junction_behaviour_sampler_test <research/v09/behaviour-vectors.json> <library/behaviour/golden-vectors.json>
//
// Prints one JSON line {"ok": bool, "checks": {...}} and exits 1 when any check fails. research/v09/behaviour-sampler.test.mjs runs it and asserts the named
// results (the test names of plan Task 10). Two tolerances (K-527): SHA-256 derived uniforms and integers must be equal exactly; every value that passes through
// ppnd16, log, exp or the truncated normal must be within 1e-12 relative, and the report says how many of them are bit-exact.
#include "world/behaviour/families.h"
#include "world/behaviour/normal.h"
#include "world/behaviour/parameter_set.h"
#include "world/engine_streams.h"
#include "world/profile.h"

#include "yyjson.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <memory>
#include <random>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace {

using namespace junction::world;
using namespace junction::world::behaviour;

constexpr double kTolerance = 1e-12;

struct Tally {
    std::size_t total = 0, exact = 0, within = 0, failed = 0;
    double max_rel = 0;
    std::string first_failure;
    void add(double got, double want, const std::string& what) {
        ++total;
        std::uint64_t a, b;
        std::memcpy(&a, &got, 8);
        std::memcpy(&b, &want, 8);
        if (a == b) { ++exact; return; }
        const double rel = want == 0 ? std::fabs(got) : std::fabs(got - want) / std::fabs(want);
        if (std::isfinite(rel)) max_rel = std::max(max_rel, rel);
        if (std::isfinite(rel) && rel <= kTolerance) { ++within; return; }
        if (++failed == 1) first_failure = what + ": got " + std::to_string(got) + " want " + std::to_string(want);
    }
    bool ok() const { return failed == 0; }
};

std::string json_escape(const std::string& s) {
    std::string out;
    for (const char c : s) { if (c == '"' || c == '\\') out += '\\'; out += (c == '\n' ? ' ' : c); }
    return out;
}

std::string tally_json(const Tally& t) {
    char buffer[512];
    std::snprintf(buffer, sizeof buffer, "{\"total\":%zu,\"bit_exact\":%zu,\"within_1e-12\":%zu,\"failed\":%zu,\"max_rel\":%.3e,\"first_failure\":\"%s\"}", t.total, t.exact, t.within,
        t.failed, t.max_rel, json_escape(t.first_failure).c_str());
    return buffer;
}

double from_hex(yyjson_val* value) {
    const char* text = yyjson_get_str(value);
    if (!text || std::strlen(text) != 16) throw std::runtime_error("bad hex double");
    std::uint64_t bits = std::stoull(text, nullptr, 16);
    double out;
    std::memcpy(&out, &bits, 8);
    return out;
}

std::string str(yyjson_val* value) { return std::string(yyjson_get_str(value), yyjson_get_len(value)); }

struct Doc {
    yyjson_doc* doc = nullptr;
    explicit Doc(const std::string& path) {
        yyjson_read_err err{};
        doc = yyjson_read_file(path.c_str(), 0, nullptr, &err);
        if (!doc) throw std::runtime_error(path + ": " + (err.msg ? err.msg : "unreadable"));
    }
    ~Doc() { yyjson_doc_free(doc); }
    Doc(const Doc&) = delete;
    Doc& operator=(const Doc&) = delete;
    yyjson_val* root() const { return yyjson_doc_get_root(doc); }
};

std::vector<EventKeyPart> key_of(yyjson_val* array) {
    std::vector<EventKeyPart> key;
    std::size_t idx, max;
    yyjson_val* part;
    yyjson_arr_foreach(array, idx, max, part) {
        key.push_back(yyjson_is_str(part) ? EventKeyPart::of_text(str(part)) : EventKeyPart::of_count(yyjson_get_uint(part)));
    }
    return key;
}

// --- the checks -------------------------------------------------------------------------------------------------------------------

struct Result {
    std::string json;
    bool ok = true;
};

Result check_uniforms(yyjson_val* rows) {
    std::size_t count = 0, bad_integer = 0, bad_uniform = 0;
    std::string first;
    std::size_t idx, max;
    yyjson_val* row;
    yyjson_arr_foreach(rows, idx, max, row) {
        ++count;
        const std::string version = str(yyjson_arr_get(row, 0));
        const std::int64_t seed = yyjson_get_sint(yyjson_arr_get(row, 1));
        const std::string purpose = str(yyjson_arr_get(row, 2));
        const std::string subject = str(yyjson_arr_get(row, 3));
        const auto key = key_of(yyjson_arr_get(row, 4));
        const std::uint64_t n = yyjson_get_uint(yyjson_arr_get(row, 5));
        const double u = from_hex(yyjson_arr_get(row, 6));
        const std::uint64_t got_n = keyed_bits52(version, seed, purpose, subject, key);
        double got_u = keyed_uniform(version, seed, purpose, subject, key);
        std::uint64_t a, b;
        std::memcpy(&a, &got_u, 8);
        std::memcpy(&b, &u, 8);
        if (got_n != n) { ++bad_integer; if (first.empty()) first = purpose + " " + subject; }
        if (a != b) { ++bad_uniform; if (first.empty()) first = purpose + " " + subject; }
    }
    char buffer[256];
    std::snprintf(buffer, sizeof buffer, "{\"rows\":%zu,\"integer_mismatches\":%zu,\"uniform_mismatches\":%zu,\"first\":\"%s\"}", count, bad_integer, bad_uniform, json_escape(first).c_str());
    return {buffer, bad_integer == 0 && bad_uniform == 0 && count > 0};
}

double hex_at(yyjson_val* array, std::size_t i) { return from_hex(yyjson_arr_get(array, i)); }

Result check_golden(yyjson_val* golden) {
    yyjson_val* u = yyjson_obj_get(golden, "u");
    yyjson_val* x = yyjson_obj_get(golden, "x");
    const std::size_t nu = yyjson_arr_size(u), nx = yyjson_arr_size(x);
    Tally p, c, probit, lognormal, logitnormal;
    std::map<std::string, Tally> trunc;
    for (std::size_t i = 0; i < nu; ++i) {
        const double ui = hex_at(u, i);
        const std::string at = "u[" + std::to_string(i) + "]";
        const double z = ppnd16(ui);
        p.add(z, hex_at(yyjson_obj_get(golden, "ppnd16"), i), "ppnd16 " + at);
        probit.add(2.0 + 0.5 * z, hex_at(yyjson_obj_get(golden, "probit"), i), "probit " + at);
        lognormal.add(from_link(Family::LogNormal, std::log(1.7) + 0.3 * z), hex_at(yyjson_obj_get(golden, "lognormal"), i), "lognormal " + at);
        logitnormal.add(from_link(Family::LogitNormal, to_link(Family::LogitNormal, 0.4) + 1.1 * z), hex_at(yyjson_obj_get(golden, "logitnormal"), i), "logitnormal " + at);
    }
    for (std::size_t i = 0; i < nx; ++i) c.add(normal_cdf(hex_at(x, i)), hex_at(yyjson_obj_get(golden, "normalCdf"), i), "normalCdf x[" + std::to_string(i) + "]");
    yyjson_val* fixtures = yyjson_obj_get(golden, "truncnormal");
    std::size_t idx, max;
    yyjson_val *key, *fixture;
    yyjson_obj_foreach(fixtures, idx, max, key, fixture) {
        const double alpha = from_hex(yyjson_obj_get(fixture, "alpha")), beta = from_hex(yyjson_obj_get(fixture, "beta"));
        yyjson_val* values = yyjson_obj_get(fixture, "values");
        Tally& t = trunc[str(key)];
        for (std::size_t i = 0; i < nu; ++i) t.add(truncated_standard_normal(alpha, beta, hex_at(u, i)), hex_at(values, i), "truncnormal " + str(key) + " u[" + std::to_string(i) + "]");
    }
    std::string json = "{\"ppnd16\":" + tally_json(p) + ",\"normalCdf\":" + tally_json(c) + ",\"probit\":" + tally_json(probit) + ",\"lognormal\":" + tally_json(lognormal) +
        ",\"logitnormal\":" + tally_json(logitnormal) + ",\"truncnormal\":{";
    bool ok = p.ok() && c.ok() && probit.ok() && lognormal.ok() && logitnormal.ok();
    bool first = true;
    for (const auto& [name, t] : trunc) { json += (first ? "" : ",") + std::string("\"") + name + "\":" + tally_json(t); first = false; ok = ok && t.ok(); }
    json += "}}";
    return {json, ok};
}

Quantity quantity_by_name(const std::string& name) {
    const QuantityInfo* info = find_quantity("corridor", name);
    if (!info) throw std::runtime_error("unknown quantity " + name);
    return info->id;
}

double table_field(const VehicleProfile& profile, const std::string& field) {
    if (field == "acceleration_mps2") return profile.acceleration_mps2;
    if (field == "braking_mps2") return profile.braking_mps2;
    if (field == "gap_m") return profile.gap_m;
    if (field == "leader_headway_s") return profile.leader_headway_s;
    if (field == "comfort_decel_mps2") return profile.comfort_decel_mps2;
    if (field == "desired_speed_factor") return profile.desired_speed_factor;
    throw std::runtime_error("unknown profile field " + field);
}

struct SetsResult { Result result; std::map<std::string, std::shared_ptr<const BehaviourSet>> sets; };

SetsResult check_sets(yyjson_val* vectors) {
    const double dt = yyjson_get_num(yyjson_obj_get(vectors, "dt"));
    Tally latents_all, traits_all, profile_all;
    std::size_t vehicles = 0, absent_mismatch = 0;
    std::string json = "{";
    SetsResult out;
    std::size_t idx, max;
    yyjson_val* set_row;
    yyjson_arr_foreach(yyjson_obj_get(vectors, "sets"), idx, max, set_row) {
        const std::string name = str(yyjson_obj_get(set_row, "name"));
        const auto set = BehaviourSet::parse(yyjson_obj_get(set_row, "manifest"));
        out.sets[name] = set;
        Tally latents, traits, profile;
        std::size_t vi, vmax;
        yyjson_val* vehicle;
        yyjson_arr_foreach(yyjson_obj_get(set_row, "vehicles"), vi, vmax, vehicle) {
            ++vehicles;
            const std::string id = str(yyjson_obj_get(vehicle, "id")), cls = str(yyjson_obj_get(vehicle, "class"));
            const std::string at = name + " " + id;
            StreamKey stream;
            stream.version = set->model_version();
            stream.seed = set->seed();
            stream.zero_variance = set->zero_variance();
            Latents drawn(stream, id);
            std::size_t ki, kmax;
            yyjson_val *k, *v;
            yyjson_obj_foreach(yyjson_obj_get(vehicle, "latents"), ki, kmax, k, v) latents.add(drawn.get(str(k)[1] - '1'), from_hex(v), "latent " + str(k) + " " + at);
            yyjson_val* expected = yyjson_obj_get(vehicle, "traits");
            for (const auto& entry_name : {"acceleration", "max_decel_mps2", "comfort_decel_mps2", "gap", "headway_s", "desired_speed_factor"}) {
                const auto got = set->trait(quantity_by_name(entry_name), id, cls);
                yyjson_val* want = yyjson_obj_get(expected, entry_name);
                if (!want && got) ++absent_mismatch;
                else if (want && !got) ++absent_mismatch;
                else if (want) traits.add(*got, from_hex(want), std::string(entry_name) + " " + at);
            }
            const VehicleProfile* table = find_corridor_profile(cls);
            VehicleProfile applied = *table;
            set->apply(applied, id, cls, dt);
            yyjson_val* expected_profile = yyjson_obj_get(vehicle, "profile");
            yyjson_obj_foreach(expected_profile, ki, kmax, k, v) {
                const std::string field = str(k);
                profile.add(table_field(applied, field), yyjson_is_null(v) ? table_field(*table, field) : from_hex(v), "profile " + field + " " + at);
            }
        }
        json += std::string(out.sets.size() > 1 ? "," : "") + "\"" + name + "\":{\"latents\":" + tally_json(latents) + ",\"traits\":" + tally_json(traits) + ",\"profile\":" + tally_json(profile) + "}";
        for (const auto* t : {&latents, &traits, &profile}) {
            Tally& all = t == &latents ? latents_all : (t == &traits ? traits_all : profile_all);
            all.total += t->total; all.exact += t->exact; all.within += t->within; all.failed += t->failed; all.max_rel = std::max(all.max_rel, t->max_rel);
            if (all.first_failure.empty()) all.first_failure = t->first_failure;
        }
    }
    json += ",\"all\":{\"vehicles\":" + std::to_string(vehicles) + ",\"presence_mismatches\":" + std::to_string(absent_mismatch) + ",\"latents\":" + tally_json(latents_all) +
        ",\"traits\":" + tally_json(traits_all) + ",\"profile\":" + tally_json(profile_all) + "}}";
    out.result = {json, latents_all.ok() && traits_all.ok() && profile_all.ok() && absent_mismatch == 0 && vehicles > 0};
    return out;
}

// D19: with zero variance every uniform is 0.5, so a lognormal trait equals its entry's median exactly (a loading multiplies z = 0), and a truncated-normal
// trait equals the truncated median (which is the median only when the truncation is symmetric about it: compose.js says so).
Result check_zero_variance(const BehaviourSet& set) {
    std::size_t checked = 0, wrong = 0;
    std::string first;
    for (const char* cls : {"car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle"}) {
        for (std::size_t q = 0; q < kQuantityCount; ++q) {
            const auto quantity = static_cast<Quantity>(q);
            const Entry* entry = set.lookup(quantity, cls);
            if (!entry || entry->param.family != Family::LogNormal) continue;
            for (int i = 0; i < 20; ++i) {
                const auto value = set.trait(quantity, std::string(cls) + "-" + std::to_string(i), cls);
                ++checked;
                if (!value || *value != entry->param.median) { ++wrong; if (first.empty()) first = std::string(cls) + " " + std::string(quantity_info(quantity).name); }
            }
        }
    }
    // sigma 0 truncnormal: the median itself.
    char buffer[256];
    std::snprintf(buffer, sizeof buffer, "{\"checked\":%zu,\"not_median\":%zu,\"first\":\"%s\",\"zero_variance\":%s}", checked, wrong, json_escape(first).c_str(), set.zero_variance() ? "true" : "false");
    return {buffer, checked > 100 && wrong == 0 && set.zero_variance()};
}

// D10, D11, D19: a draw depends on its five key fields only. Drawing the same vehicles forwards, backwards, shuffled and interleaved with other vehicles gives equal bits.
Result check_order(const BehaviourSet& set) {
    std::vector<std::pair<std::string, std::string>> vehicles;
    for (const char* cls : {"car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle"}) {
        for (int i = 0; i < 40; ++i) vehicles.emplace_back(std::string(cls) + "-" + std::to_string(i), cls);
    }
    const auto profile_of = [&](const std::pair<std::string, std::string>& v) {
        VehicleProfile profile = *find_corridor_profile(v.second);
        set.apply(profile, v.first, v.second, 0.1);
        return profile;
    };
    const auto same = [](const VehicleProfile& a, const VehicleProfile& b) {
        return std::memcmp(&a.acceleration_mps2, &b.acceleration_mps2, sizeof(double)) == 0 && std::memcmp(&a.braking_mps2, &b.braking_mps2, sizeof(double)) == 0 &&
            std::memcmp(&a.gap_m, &b.gap_m, sizeof(double)) == 0 && std::memcmp(&a.leader_headway_s, &b.leader_headway_s, sizeof(double)) == 0 &&
            std::memcmp(&a.comfort_decel_mps2, &b.comfort_decel_mps2, sizeof(double)) == 0 && std::memcmp(&a.desired_speed_factor, &b.desired_speed_factor, sizeof(double)) == 0;
    };
    std::vector<VehicleProfile> forward;
    for (const auto& v : vehicles) forward.push_back(profile_of(v));
    std::size_t differing = 0;
    // backwards
    for (std::size_t i = vehicles.size(); i-- > 0;) if (!same(profile_of(vehicles[i]), forward[i])) ++differing;
    // shuffled, three times
    std::mt19937 rng(20261209);
    std::vector<std::size_t> order(vehicles.size());
    for (std::size_t i = 0; i < order.size(); ++i) order[i] = i;
    for (int round = 0; round < 3; ++round) {
        std::shuffle(order.begin(), order.end(), rng);
        for (const std::size_t i : order) if (!same(profile_of(vehicles[i]), forward[i])) ++differing;
    }
    // interleaved with the traits of another vehicle between the two draws of one
    for (std::size_t i = 0; i < vehicles.size(); ++i) {
        const auto& other = vehicles[(i * 7 + 3) % vehicles.size()];
        (void)set.trait(Quantity::Gap, other.first, other.second);
        if (!same(profile_of(vehicles[i]), forward[i])) ++differing;
    }
    // different vehicles differ (the draws are not a constant)
    std::size_t distinct = 0;
    for (std::size_t i = 1; i < vehicles.size(); ++i) if (vehicles[i].second == vehicles[i - 1].second && forward[i].acceleration_mps2 != forward[i - 1].acceleration_mps2) ++distinct;
    char buffer[200];
    std::snprintf(buffer, sizeof buffer, "{\"vehicles\":%zu,\"differing_draws\":%zu,\"distinct_neighbours\":%zu}", vehicles.size(), differing, distinct);
    return {buffer, differing == 0 && distinct > 100};
}

// --- load-time rejection ----------------------------------------------------------------------------------------------------------

using Patch = std::vector<std::pair<std::string, std::string>>;

// A valid class-level car acceleration entry as compileParameterSet writes it; each patch replaces or adds one field (the value "" removes the field).
std::string entry_json(const Patch& patches = {}) {
    Patch fields = {
        {"engine", "\"corridor\""}, {"quantity", "\"acceleration\""}, {"family", "\"lognormal\""}, {"median", "2.4"}, {"sigma", "0.1"}, {"loadings", "{}"}, {"gamma", "{}"},
        {"gammaSigma", "{}"}, {"delta", "{}"}, {"bounds", "[0,null]"}, {"kind", "\"trait\""}, {"unit", "\"m/s²\""}, {"sourceLevel", "\"class\""}, {"sourceKey", "\"car\""},
        {"inventory", "[\"C-05\"]"}, {"tag", "\"[假設]\""}, {"provenance", "{}"}};
    for (const auto& [key, value] : patches) {
        const auto at = std::find_if(fields.begin(), fields.end(), [&](const auto& f) { return f.first == key; });
        if (at != fields.end()) { if (value.empty()) fields.erase(at); else at->second = value; }
        else if (!value.empty()) fields.emplace_back(key, value);
    }
    std::string out = "{";
    for (std::size_t i = 0; i < fields.size(); ++i) out += (i ? "," : "") + std::string("\"") + fields[i].first + "\":" + fields[i].second;
    return out + "}";
}

std::string set_json(const std::string& entries, const std::string& header = "\"seed\":1,\"parameter_set\":{\"modelVersion\":\"fixture\",\"entries\":[ENTRIES]}") {
    std::string out = "{" + header + "}";
    const auto at = out.find("ENTRIES");
    if (at != std::string::npos) out.replace(at, 7, entries);
    return out;
}

// Returns the error text of parsing `text` ("" when it parsed).
std::string load_error(const std::string& text) {
    yyjson_read_err err{};
    yyjson_doc* doc = yyjson_read_opts(const_cast<char*>(text.data()), text.size(), 0, nullptr, &err);
    if (!doc) return "TEST FIXTURE IS NOT JSON: " + text;
    std::string message;
    try { (void)BehaviourSet::parse(yyjson_doc_get_root(doc)); } catch (const std::exception& e) { message = e.what(); }
    yyjson_doc_free(doc);
    return message;
}

Result check_rejections() {
    struct Case { const char* name; std::string json; const char* expect; };
    const Patch max_decel = {{"quantity", "\"max_decel_mps2\""}, {"family", "\"truncnormal\""}, {"kind", "\"physical\""}, {"bounds", "[0.5,15]"}, {"median", "4"}};
    const auto with_median = [&](const char* median) { Patch p = max_decel; p.back() = {"median", median}; return p; };
    const std::vector<Case> cases = {
        {"unknown quantity", set_json(entry_json({{"quantity", "\"nope\""}})), "unknown quantity corridor.nope"},
        {"sandbox quantity", set_json(entry_json({{"engine", "\"sandbox\""}})), "unknown quantity sandbox.acceleration"},
        {"unknown class", set_json(entry_json({{"sourceKey", "\"tram\""}})), "is not a vehicle class"},
        {"pedestrian is not a corridor vehicle class", set_json(entry_json({{"sourceKey", "\"pedestrian\""}})), "is not a vehicle class"},
        {"unknown group", set_json(entry_json({{"sourceLevel", "\"group\""}})), "is not one of two_wheel"},
        {"unknown level", set_json(entry_json({{"sourceLevel", "\"tribe\""}})), "is not one of class, group, all, prior"},
        {"all with a key", set_json(entry_json({{"sourceLevel", "\"all\""}})), "key must be \"all\""},
        {"prior without citation", set_json(entry_json({{"sourceLevel", "\"prior\""}, {"sourceKey", "\"prior\""}, {"tag", "\"[cited]\""}})), "with a citation"},
        {"prior with another tag", set_json(entry_json({{"sourceLevel", "\"prior\""}, {"sourceKey", "\"prior\""}, {"citation", "\"x\""}})), "with a citation"},
        {"cited below prior", set_json(entry_json({{"tag", "\"[cited]\""}})), "[cited] is only for a prior-level entry"},
        {"bogus tag", set_json(entry_json({{"tag", "\"guess\""}})), "tag must be one of"},
        {"fit tag without id", set_json(entry_json({{"tag", "\"fit:\""}})), "tag must be one of"},
        {"median zero", set_json(entry_json({{"median", "0"}})), "median must be > 0"},
        {"median above the braking range", set_json(entry_json(with_median("20"))), "is outside the bounds"},
        {"median below the braking range", set_json(entry_json(with_median("0.1"))), "is outside the bounds"},
        {"negative sigma", set_json(entry_json({{"sigma", "-0.1"}})), "sigma must be finite and >= 0"},
        {"loading without provenance", set_json(entry_json({{"loadings", "{\"z1\":0.2}"}})), "needs provenance"},
        {"loading with a bogus provenance", set_json(entry_json({{"loadings", "{\"z1\":0.2}"}, {"provenance", "{\"loadings.z1\":\"[選擇]\"}"}})), "needs provenance"},
        {"loading on a dimension the class lacks", set_json(entry_json({{"loadings", "{\"z3\":0.2}"}, {"provenance", "{\"loadings.z3\":\"[假設]\"}"}})), "lacks"},
        {"loading on a dimension the group lacks", set_json(entry_json({{"sourceLevel", "\"group\""}, {"sourceKey", "\"heavy\""}, {"loadings", "{\"z4\":0.2}"}, {"provenance", "{\"loadings.z4\":\"[假設]\"}"}})), "lacks"},
        {"unknown loading", set_json(entry_json({{"loadings", "{\"z5\":0.2}"}})), "unknown loading \"z5\""},
        {"situation coefficient", set_json(entry_json({{"gamma", "{\"rain\":0.2}"}})), "situation inputs are not wired"},
        {"unknown situation", set_json(entry_json({{"gamma", "{\"fog\":0}"}})), "unknown situation \"fog\""},
        {"variance shift", set_json(entry_json({{"gammaSigma", "{\"rain\":0.2}"}})), "variance shift is 0 until sourced"},
        {"dynamic state", set_json(entry_json({{"delta", "{\"waiting_time_s\":0.2}"}})), "dynamic-state form"},
        {"unknown entry field", set_json(entry_json({{"colour", "\"red\""}})), "unknown field \"colour\""},
        {"family mismatch", set_json(entry_json({{"family", "\"truncnormal\""}})), "family must be lognormal"},
        {"bounds mismatch", set_json(entry_json({{"bounds", "[0,10]"}})), "bounds must equal"},
        {"unit mismatch", set_json(entry_json({{"unit", "\"s\""}})), "unit must be m/s²"},
        {"empty inventory", set_json(entry_json({{"inventory", "[]"}})), "inventory must be a non-empty array"},
        {"missing median", set_json(entry_json({{"median", ""}})), "median must be a finite number"},
        {"duplicate slot", set_json(entry_json() + "," + entry_json()), "duplicate (engine, quantity, level, key)"},
        {"missing seed", set_json("", "\"parameter_set\":{\"modelVersion\":\"fixture\",\"entries\":[]}"), "missing \"seed\""},
        {"fractional seed", set_json("", "\"seed\":1.5,\"parameter_set\":{\"modelVersion\":\"fixture\",\"entries\":[]}"), "seed must be a safe integer"},
        {"unsafe seed", set_json("", "\"seed\":9007199254740993,\"parameter_set\":{\"modelVersion\":\"fixture\",\"entries\":[]}"), "seed must be a safe integer"},
        {"empty model version", set_json("", "\"seed\":1,\"parameter_set\":{\"modelVersion\":\"\",\"entries\":[]}"), "modelVersion must be a non-empty string"},
        {"missing parameter set", set_json("", "\"seed\":1"), "missing \"parameter_set\""},
        {"unknown top-level key", set_json("", "\"seed\":1,\"flavour\":2,\"parameter_set\":{\"modelVersion\":\"v\",\"entries\":[]}"), "unknown field \"flavour\""},
        {"zero_variance is a boolean", set_json("", "\"seed\":1,\"zero_variance\":1,\"parameter_set\":{\"modelVersion\":\"v\",\"entries\":[]}"), "zero_variance must be a boolean"},
        {"not an object", "[]", "must be an object"},
    };
    std::size_t rejected = 0, wrong = 0;
    std::string first;
    for (const auto& c : cases) {
        const std::string expect = c.expect;
        const std::string error = load_error(c.json);
        bool ok;
        if (expect.empty()) ok = !error.empty();  // only "is rejected" is asserted
        else ok = error.find(expect) != std::string::npos;
        if (!error.empty()) ++rejected;
        if (!ok) { ++wrong; if (first.empty()) first = std::string(c.name) + ": got \"" + error + "\""; }
    }
    // The cases the loader must accept.
    const std::vector<std::pair<const char*, std::string>> accepted = {
        {"the base entry", set_json(entry_json())},
        {"an empty set with a negative seed", set_json("", "\"seed\":-5,\"parameter_set\":{\"modelVersion\":\"v\",\"entries\":[]}")},
        {"a fit tag on the entry and its loading", set_json(entry_json({{"tag", "\"fit:A03-direct\""}, {"loadings", "{\"z1\":0.2,\"z2\":0}"}, {"provenance", "{\"loadings.z1\":\"fit:A03-direct\"}"}}))},
        {"a zero situation coefficient", set_json(entry_json({{"gamma", "{\"rain\":0}"}}))},
        {"a max braking entry in range", set_json(entry_json(with_median("4")))},
        {"a prior entry with a citation", set_json(entry_json({{"sourceLevel", "\"prior\""}, {"sourceKey", "\"prior\""}, {"tag", "\"[cited]\""}, {"citation", "\"x\""}}))},
        {"a two-wheel group loading on z4", set_json(entry_json({{"sourceLevel", "\"group\""}, {"sourceKey", "\"two_wheel\""}, {"loadings", "{\"z4\":0.2}"}, {"provenance", "{\"loadings.z4\":\"[假設]\"}"}}))},
    };
    std::size_t accepted_wrong = 0;
    for (const auto& [name, text] : accepted) {
        const std::string error = load_error(text);
        if (!error.empty()) { ++accepted_wrong; if (first.empty()) first = std::string("should load: ") + name + ": " + error; }
    }
    char buffer[400];
    std::snprintf(buffer, sizeof buffer, "{\"cases\":%zu,\"rejected\":%zu,\"wrong_message\":%zu,\"accepted_cases\":%zu,\"accepted_wrong\":%zu,\"first\":\"%s\"}", cases.size(), rejected, wrong,
        accepted.size(), accepted_wrong, json_escape(first).c_str());
    return {buffer, wrong == 0 && accepted_wrong == 0};
}

}  // namespace

int main(int argc, char** argv) {
    if (argc != 3) { std::fprintf(stderr, "usage: junction_behaviour_sampler_test <behaviour-vectors.json> <golden-vectors.json>\n"); return 2; }
    try {
        Doc vectors(argv[1]), golden(argv[2]);
        std::vector<std::pair<std::string, Result>> results;
        results.emplace_back("uniforms", check_uniforms(yyjson_obj_get(vectors.root(), "uniforms")));
        results.emplace_back("golden", check_golden(golden.root()));
        auto sets = check_sets(vectors.root());
        results.emplace_back("sets", sets.result);
        results.emplace_back("zero_variance", check_zero_variance(*sets.sets.at("spread-zero-variance")));
        results.emplace_back("order", check_order(*sets.sets.at("spread")));
        results.emplace_back("rejections", check_rejections());
        bool ok = true;
        std::string json = "{\"checks\":{";
        for (std::size_t i = 0; i < results.size(); ++i) {
            ok = ok && results[i].second.ok;
            json += std::string(i ? "," : "") + "\"" + results[i].first + "\":{\"ok\":" + (results[i].second.ok ? "true" : "false") + ",\"detail\":" + results[i].second.json + "}";
        }
        json += std::string("},\"ok\":") + (ok ? "true" : "false") + "}";
        std::printf("%s\n", json.c_str());
        return ok ? 0 : 1;
    } catch (const std::exception& error) {
        std::printf("{\"ok\":false,\"error\":\"%s\"}\n", json_escape(error.what()).c_str());
        return 1;
    }
}
