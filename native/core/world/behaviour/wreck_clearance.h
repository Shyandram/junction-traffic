#pragma once

#include <array>
#include <cstdint>
#include <string>

struct yyjson_val;

// closed_loop.wreck_clearance (user 2026-12-24): a vehicle or a person that nobody drives away is taken off the road by recovery, after
// a time drawn for the accident. Nothing is moved: it stays where it is and is then gone, so it cannot be put into anybody. The
// recovery vehicle and ambulance are not simulated. Absent, wrecks stay for ever and the stream keeps its bytes.
//
//   { "version": "v1", "seed": <safe integer>, "provenance": "<where the numbers come from>", "heavy_add_s": <>= 0>,
//     "by_class": { "no_injury": { "median_s": <> 0>, "sigma": <>= 0> }, "injury": {...}, "person_down": {...} } }
//
// The numbers come from the scenario, never from this code (research/wreck-clearance.mjs holds the ones imported places use). The time
// is log-normal about the class median, counted from the first of the accident's parties coming to rest; one draw per accident
// (engine_uniform of its first vehicle id), applied to the worst class it has reached, so a later bump does not restart it. A lorry or
// bus in the accident adds heavy_add_s.
//
// closed_loop.minor_contact_clearance keeps its place: a car that can still drive after a contact that can have hurt nobody is moved by
// its driver at that rule's time (道路交通管理處罰條例 art. 62); this rule takes only what that one leaves.
namespace junction::world::behaviour {

struct WreckClearanceConfig {
    std::int64_t seed = 0;
    double heavy_add_s = 0;
    struct Time { double median_s = 0, sigma = 0; };
    std::array<Time, 3> by_class;  // no_injury, injury, person_down
};

// What is known of one accident (or of one lone wreck); it outlives the parties already taken away.
struct WreckRecord {
    std::string founder;            // the key of its draw
    std::int64_t first_stop = -1;   // tick the first party came to rest
    std::int64_t not_before = 0;    // accidents that run into each other keep the later of their times
    bool injury = false, person_down = false, heavy = false;
};

WreckClearanceConfig parse_wreck_clearance(yyjson_val* block);
const char* wreck_class(const WreckRecord& record);
// The tick from which recovery has it away; -1 while no party has come to rest.
std::int64_t wreck_due_tick(const WreckClearanceConfig& config, const WreckRecord& record, double step_s);
void merge_wrecks(const WreckClearanceConfig& config, WreckRecord& into, const WreckRecord& from, double step_s);

}  // namespace junction::world::behaviour
