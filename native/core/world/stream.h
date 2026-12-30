#pragma once

#include "world/scenario.h"

#include <cstdio>
#include <string>
#include <vector>

struct yyjson_mut_doc;

namespace junction::world {

struct Scenario;
struct StepResult;
struct WorldEvent;

/** Streams a prerecorded package, or returns false for input belonging to a different model. */
bool stream_planar_impact_jsonl(const std::string& path, std::FILE* out, int64_t record_stride = 1);
bool stream_capacity_jsonl(const std::string& path, std::FILE* out, int64_t record_stride = 1);
bool stream_recording_jsonl(const std::string& path, std::FILE* out, int64_t record_stride = 1);

/** Run the scenario from reset through duration_ticks, emitting protocol-1 JSONL to out. */
void stream_world_jsonl(Scenario& scenario, std::FILE* out);  // non-const: live controls edit the scenario in place (see live_controls.h)

/**
 * Run the scenario with per-tick JSONL actions read from actions_path or stdin (when stdin_actions is true).
 * In stdin_actions mode, flushes out after the initial scene/frame and after each tick's frame.
 */
void stream_world_jsonl(
    Scenario& scenario,
    std::FILE* out,
    const std::string& actions_path,
    bool stdin_actions = false,
    const std::string& restore_flow_path = {},
    const std::string& checkpoint_flow_path = {},
    int64_t record_stride = 1);

/** The scene line, the frame of one step with --stdin-actions, and its events alone, as the tree the line is written from. The caller
    frees it. */
yyjson_mut_doc* scene_document(const Scenario& scenario);
yyjson_mut_doc* frame_document(const StepResult& step);
yyjson_mut_doc* events_document(const std::vector<WorldEvent>& events);

}  // namespace junction::world
