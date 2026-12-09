#pragma once

// C-106: the movement key `allow_concurrent_followers` (v0.9 task 5b). JS reads it in research/corridor-controls.mjs:227 and uses the result in
// research/corridor-world.mjs (canReceive :1104, centeredGates :1759). A movement that has it lets a vehicle enter while the vehicle ahead is still
// on the connector: the receiving room is measured from the movement EXIT (receiving end minus exit = the vehicle length), not from the entry
// (the whole connector must be clear). The key is absent or false by default, and then nothing changes.
//
// What is ported: the plain case, a signal-controlled movement without vehicle conflicts, whose exit has no other feeder lane. What is refused
// by name (the JS core accepts it, this core does not have the rule, so a silent ignore would run a different model): a movement that has
// vehicle conflicts (JS C-61 follower-exit reservation, not in this core), a pedestrian crosswalk movement, and a movement with a yield rule,
// rail crossing, single-lane section, unsignalized junction, stop control, all-way stop or right turn on red.

#include "world/route.h"
#include "world/scenario.h"

struct yyjson_val;

namespace junction::world {

// Reads `allow_concurrent_followers` of every row of the map's movements array and sets MovementPermit::concurrent_followers.
// Throws std::runtime_error with the JS message for a non-boolean value or a movement that is not signal-controlled, and a
// "not ported" message for the refused cases above. Call after all permits, conflicts, crosswalks and single-lane sections exist.
void compile_concurrent_followers(yyjson_val* movements, const std::vector<LaneInput>& lanes, Scenario& scenario);

}  // namespace junction::world
