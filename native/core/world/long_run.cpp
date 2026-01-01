#include "world/long_run.h"

#include "yyjson.h"

#include <stdexcept>
#include <unordered_set>

namespace junction::world {

namespace {
// The only manifest version this block accepts. Plan Task 3 interfaces.
constexpr const char* kVersion = "w1";
}  // namespace

LongRunSwitches parse_long_run(yyjson_val* block) {
    if (!yyjson_is_obj(block)) throw std::runtime_error("closed_loop.long_run: expected object");
    LongRunSwitches result;
    result.present = true;
    std::size_t idx = 0, max = 0;
    yyjson_val* key = nullptr;
    yyjson_val* val = nullptr;
    yyjson_obj_foreach(block, idx, max, key, val) {
        const std::string k(yyjson_get_str(key), yyjson_get_len(key));
        if (k == "version") {
            if (!yyjson_is_str(val) || std::string(yyjson_get_str(val), yyjson_get_len(val)) != kVersion) {
                throw std::runtime_error("closed_loop.long_run: unsupported version");
            }
        } else if (k == "retire") {
            if (!yyjson_is_bool(val)) throw std::runtime_error("closed_loop.long_run: expected boolean for retire");
            result.retire = yyjson_get_bool(val);
        } else {
            throw std::runtime_error("closed_loop.long_run: unsupported " + k);
        }
    }
    return result;
}

std::vector<std::string> parse_retire_ids(yyjson_val* value) {
    if (!yyjson_is_arr(value)) throw std::runtime_error("retire: expected an array of agent ids");
    std::vector<std::string> ids;
    std::size_t i = 0, n = 0;
    yyjson_val* row = nullptr;
    yyjson_arr_foreach(value, i, n, row) {
        if (!yyjson_is_str(row) || yyjson_get_len(row) == 0) throw std::runtime_error("retire: expected an array of agent ids");
        ids.emplace_back(yyjson_get_str(row), yyjson_get_len(row));
    }
    return ids;
}

std::vector<std::string> validate_retire(const std::vector<std::string>& ids, const std::function<bool(const std::string&)>& is_active,
    const std::function<bool(const std::string&)>& is_physics_owned) {
    std::vector<std::string> errors;
    std::unordered_set<std::string> seen;
    for (const auto& id : ids) {
        if (!seen.insert(id).second) errors.push_back("retire: duplicate id " + id);
        else if (is_active(id)) continue;
        else if (is_physics_owned(id)) errors.push_back("retire: agent " + id + " is owned by external physics");
        else errors.push_back("retire: unknown agent " + id);
    }
    return errors;
}

}  // namespace junction::world
