// The C interface of junction_drive.so: one car driven at a real place, with the traffic core in the caller's own process. Python's side
// is port/python/junction_gym/direct.py. The reference for every result is port/native-backend.mjs, bit for bit.
//
// A call that fails returns -1 (or null) and jd_error() says why, on the same thread, until the next failure there. One drive is for one
// thread at a time; different drives share nothing.
#pragma once

#include <stdint.h>

#if defined(_WIN32)
#define JD_API __declspec(dllexport)
#else
#define JD_API __attribute__((visibility("default")))
#endif

#ifdef __cplusplus
extern "C" {
#endif

// Raised with every change of the structs or the calls below; direct.py refuses another.
#define JD_ABI 2

typedef struct jd_drive jd_drive;

typedef struct {
    double radius_m;         // how far around the car objects are listed
    int32_t max_objects;     // how many of them at most, nearest first
    int32_t pedals;          // 1: the car is driven by its steering wheel and pedals
    int32_t end_on_collision;
    int32_t route_points;    // 1: the JSON tells the route points too (the arrays always do)
    int32_t hash;            // 1: hash every frame and action, as the port's server does
} jd_options;

// Which numbers of jd_action are given.
enum { JD_MAX_SPEED = 1, JD_TARGET_SPEED = 2, JD_ACCELERATION = 4, JD_LATERAL = 8, JD_STEER = 16, JD_THROTTLE = 32, JD_BRAKE = 64 };

typedef struct {
    double max_speed_mps, target_speed_mps, acceleration_mps2, lateral_target_m, steer_rad, throttle, brake;
    const char* lane_change_zone_id;  // null: none
    int32_t given;
    // 1 left, 2 right: the lane change to that side the core would take now, if there is one; it takes the place of lateral_target_m.
    int32_t lane_change_side;
} jd_action;

enum { JD_RUNNING = 0, JD_GOAL_REACHED, JD_EGO_COLLISION, JD_EGO_BLOCKED, JD_TIME_LIMIT, JD_SCENARIO_ENDED, JD_ENGINE_ERROR };
enum { JD_COLLISION = 1, JD_RED_LIGHT = 2, JD_STOP_SIGN = 4, JD_RIGHT_OF_WAY = 8, JD_OFF_ROAD = 16 };
enum { JD_LANE_OPEN = 0, JD_NO_OPTIONS = 1, JD_NONE_TO_THAT_SIDE = 2 };

// What a step (or a reset) came to. NaN: there is none.
typedef struct {
    int64_t tick, world_tick;
    double progress_m;
    double ego_speed_xy[2];  // the car's velocity, m/s in the world's axes
    double cruise_speed_mps;
    double requested_speed_cap_mps, requested_target_speed_mps, requested_acceleration_mps2, requested_lateral_offset_m, lateral_offset_m;
    double pedals[3];        // steer_rad, throttle, brake as held
    int32_t lateral_rate_limited;  // -1: not said
    int32_t end;             // JD_RUNNING ...
    int32_t incidents;       // JD_COLLISION | ...
    int32_t on_route;
    int32_t has_ego, has_route;
    int32_t lane_side[2];    // left, right: JD_LANE_OPEN ...
    int32_t more;            // 1: jd_reply has an end, events, incidents or a lane-change answer to tell
} jd_result;

// Where the observation arrays go. Sizes are those of port/python/junction_gym/env.py, objects for `objects` rows.
typedef struct {
    float* ego;               // 15
    float* objects;           // objects x 15
    int8_t* objects_mask;     // objects
    int8_t* objects_visible;  // objects
    float* route;             // 21 x 2
    int8_t* route_mask;       // 21
    float* stop_line;         // 2
    float* light;             // 7
    float* speed_limit;       // 6
    float* leader;            // 3
    float* junction;          // 16
    float* lane_change;       // 2
    float* own;               // 5
    int32_t objects_rows;
    int32_t omit_unseen;      // 1: objects the driver cannot see are left out
} jd_arrays;

JD_API int32_t jd_abi(void);
JD_API const char* jd_error(void);       // the message, and
JD_API const char* jd_error_code(void);  // its code: engine_error, unsupported, invalid_action, episode_ended, protocol

// directory: a place made by port/drive-package.mjs.
JD_API jd_drive* jd_open(const char* directory, const jd_options* options);
JD_API int32_t jd_close(jd_drive* drive);  // -1, and still open, while another thread is in it
// A new run from the beginning up to the car's entry. arrays (null: none) are written by it and by every step until the next reset.
JD_API int32_t jd_reset(jd_drive* drive, const jd_arrays* arrays, jd_result* result);
JD_API int32_t jd_step(jd_drive* drive, const jd_action* action, jd_result* result);
// One step of each drive on up to `threads` threads. Returns the number that failed; status[i] is -1 for those and
// jd_drive_error(drives[i]) says why.
JD_API int32_t jd_step_many(jd_drive* const* drives, const jd_action* actions, jd_result* results, int32_t* status, int32_t count, int32_t threads);
JD_API const char* jd_drive_error(const jd_drive* drive);
JD_API const char* jd_drive_error_code(const jd_drive* drive);
// The last step (or reset) as the port's server replies it, JSON without `type` and `id`; without "obs" if with_obs is 0. Valid until the
// next call with this drive.
JD_API const char* jd_reply(jd_drive* drive, int32_t with_obs);
// The whole frame the world stands at, everyone in it, as junction_core_cli writes it (without the newline). Changes nothing; valid until
// the next jd_frame, jd_scene, jd_step or jd_reset of this drive.
JD_API const char* jd_frame(jd_drive* drive);
// The scene record that comes before the first frame: manifest and map. Valid as jd_frame's text.
JD_API const char* jd_scene(jd_drive* drive);

#ifdef __cplusplus
}
#endif
