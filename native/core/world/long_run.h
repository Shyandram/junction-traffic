#pragma once

// closed_loop.long_run: the v0.5 long-distance switches (register W-01). The block is absent by default and every switch is off by
// default, so a package without it keeps its bytes. Plan docs/superpowers/plans/2026-12-08-v05-long-distance-benchmark.md Task 3.
// `retire` removes vehicles by id and changes no vehicle behaviour. The window and the ghost traffic stay in the JS interface layer.

#include <functional>
#include <string>
#include <vector>

struct yyjson_val;

namespace junction::world {

struct LongRunSwitches {
    bool present = false;  // the closed_loop.long_run block exists
    bool retire = false;   // W-01: the step action key "retire" is accepted
};

// Throws std::runtime_error "closed_loop.long_run: ..." for an unknown key, an unknown version or a non-boolean switch.
LongRunSwitches parse_long_run(yyjson_val* block);

// Step action key "retire": an array of non-empty strings. Throws "retire: expected an array of agent ids" otherwise.
std::vector<std::string> parse_retire_ids(yyjson_val* value);

// Errors for a retire list, in list order, empty when valid: "retire: duplicate id <id>", "retire: unknown agent <id>",
// "retire: agent <id> is owned by external physics". `is_active` is true for a traffic agent in the world; `is_physics_owned` for a
// body that physics owns (not removable).
std::vector<std::string> validate_retire(const std::vector<std::string>& ids, const std::function<bool(const std::string&)>& is_active,
    const std::function<bool(const std::string&)>& is_physics_owned);

}  // namespace junction::world
