#include "body.h"
#include "broad_phase.h"
#include "components.h"
#include "contact.h"
#include "damage.h"
#include "faults.h"
#include "longitudinal.h"
#include "physics_return.h"
#include "roadside_projection.h"
#include "rollover.h"
#include "sweep.h"
#include "traffic_control.h"
#include "filtering.h"
#include "wheel.h"
#include "world.h"
#include "world/reaction.h"
#include "world/engine_streams.h"
#include "world/interaction.h"
#include "yyjson.h"
#include "world/kinematics.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <exception>
#include <initializer_list>
#include <limits>
#include <memory>
#include <string>
#include <tuple>
#include <stdexcept>
#include <utility>
#include <vector>

#if defined(_WIN32)
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#define JUNCTION_EXPORT __declspec(dllexport)
#define JUNCTION_CALL __cdecl
#else
#include <dlfcn.h>
#define JUNCTION_EXPORT __attribute__((visibility("default")))
#define JUNCTION_CALL
#endif

namespace {

// Stable Node-API ABI subset. Resolve symbols from the running Node executable
// so building the numerical core also works with standalone Node distributions.
struct napi_env__;
struct napi_value__;
struct napi_callback_info__;
struct napi_ref__;
using Env = napi_env__*;
using Value = napi_value__*;
using CallbackInfo = napi_callback_info__*;
using Callback = Value (JUNCTION_CALL *)(Env, CallbackInfo);
using Finalize = void (JUNCTION_CALL *)(Env, void*, void*);
using Status = int;
constexpr Status ok = 0;
constexpr int float64_array = 8;
constexpr int uint32_array = 6;
constexpr std::size_t group_body_stride = 7;
constexpr std::size_t group_contact_stride = 14;

struct TypeTag { std::uint64_t lower, upper; };
constexpr TypeTag physics_world_tag{0xd6f9b62733704ec2ULL, 0xb704caf688898378ULL};
constexpr TypeTag road_index_tag{0xca7f9c60d22a41f6ULL, 0xa165e22713883024ULL};
constexpr TypeTag rear_axle_tag{0x707ae91a490c4558ULL, 0xb18ca9dc62f52326ULL};

template <typename Function>
Function node_symbol(const char* name) noexcept {
#if defined(_WIN32)
    // Convert through the correctly represented platform function pointer.
    auto symbol = GetProcAddress(GetModuleHandleW(nullptr), name);
    return reinterpret_cast<Function>(reinterpret_cast<void (*)()>(symbol));
#else
    return reinterpret_cast<Function>(dlsym(RTLD_DEFAULT, name));
#endif
}

struct NodeApi {
    Status (JUNCTION_CALL *get_cb_info)(Env, CallbackInfo, std::size_t*, Value*, Value*, void**);
    Status (JUNCTION_CALL *get_value_double)(Env, Value, double*);
    Status (JUNCTION_CALL *get_value_bool)(Env, Value, bool*);
    Status (JUNCTION_CALL *get_value_string_utf8)(Env, Value, char*, std::size_t, std::size_t*);
    Status (JUNCTION_CALL *get_value_string_utf16)(Env, Value, char16_t*, std::size_t, std::size_t*);
    Status (JUNCTION_CALL *get_array_length)(Env, Value, std::uint32_t*);
    Status (JUNCTION_CALL *get_element)(Env, Value, std::uint32_t, Value*);
    Status (JUNCTION_CALL *get_typedarray_info)(Env, Value, int*, std::size_t*, void**, Value*, std::size_t*);
    Status (JUNCTION_CALL *is_arraybuffer)(Env, Value, bool*);
    Status (JUNCTION_CALL *strict_equals)(Env, Value, Value, bool*);
    Status (JUNCTION_CALL *create_arraybuffer)(Env, std::size_t, void**, Value*);
    Status (JUNCTION_CALL *create_typedarray)(Env, int, std::size_t, Value, std::size_t, Value*);
    Status (JUNCTION_CALL *create_double)(Env, double, Value*);
    Status (JUNCTION_CALL *get_boolean)(Env, bool, Value*);
    Status (JUNCTION_CALL *create_object)(Env, Value*);
    Status (JUNCTION_CALL *type_tag_object)(Env, Value, const TypeTag*);
    Status (JUNCTION_CALL *check_object_type_tag)(Env, Value, const TypeTag*, bool*);
    Status (JUNCTION_CALL *wrap)(Env, Value, void*, Finalize, void*, napi_ref__**);
    Status (JUNCTION_CALL *unwrap)(Env, Value, void**);
    Status (JUNCTION_CALL *set_named_property)(Env, Value, const char*, Value);
    Status (JUNCTION_CALL *create_function)(Env, const char*, std::size_t, Callback, void*, Value*);
    Status (JUNCTION_CALL *throw_type_error)(Env, const char*, const char*);
    Status (JUNCTION_CALL *throw_error)(Env, const char*, const char*);

    NodeApi() noexcept
        : get_cb_info(node_symbol<decltype(get_cb_info)>("napi_get_cb_info")),
          get_value_double(node_symbol<decltype(get_value_double)>("napi_get_value_double")),
          get_value_bool(node_symbol<decltype(get_value_bool)>("napi_get_value_bool")),
          get_value_string_utf8(node_symbol<decltype(get_value_string_utf8)>("napi_get_value_string_utf8")),
          get_value_string_utf16(node_symbol<decltype(get_value_string_utf16)>("napi_get_value_string_utf16")),
          get_array_length(node_symbol<decltype(get_array_length)>("napi_get_array_length")),
          get_element(node_symbol<decltype(get_element)>("napi_get_element")),
          get_typedarray_info(node_symbol<decltype(get_typedarray_info)>("napi_get_typedarray_info")),
          is_arraybuffer(node_symbol<decltype(is_arraybuffer)>("napi_is_arraybuffer")),
          strict_equals(node_symbol<decltype(strict_equals)>("napi_strict_equals")),
          create_arraybuffer(node_symbol<decltype(create_arraybuffer)>("napi_create_arraybuffer")),
          create_typedarray(node_symbol<decltype(create_typedarray)>("napi_create_typedarray")),
          create_double(node_symbol<decltype(create_double)>("napi_create_double")),
          get_boolean(node_symbol<decltype(get_boolean)>("napi_get_boolean")),
          create_object(node_symbol<decltype(create_object)>("napi_create_object")),
          type_tag_object(node_symbol<decltype(type_tag_object)>("napi_type_tag_object")),
          check_object_type_tag(node_symbol<decltype(check_object_type_tag)>("napi_check_object_type_tag")),
          wrap(node_symbol<decltype(wrap)>("napi_wrap")),
          unwrap(node_symbol<decltype(unwrap)>("napi_unwrap")),
          set_named_property(node_symbol<decltype(set_named_property)>("napi_set_named_property")),
          create_function(node_symbol<decltype(create_function)>("napi_create_function")),
          throw_type_error(node_symbol<decltype(throw_type_error)>("napi_throw_type_error")),
          throw_error(node_symbol<decltype(throw_error)>("napi_throw_error")) {}

    bool available() const noexcept {
        return get_cb_info && get_value_double && get_value_bool && get_value_string_utf8 &&
            get_value_string_utf16 && get_array_length && get_element &&
            get_typedarray_info && is_arraybuffer && strict_equals &&
            create_arraybuffer && create_typedarray && create_double && get_boolean && create_object &&
            type_tag_object && check_object_type_tag && wrap && unwrap && set_named_property && create_function &&
            throw_type_error && throw_error;
    }
};

const NodeApi& api() noexcept {
    static const NodeApi symbols;
    return symbols;
}

template <std::size_t Size>
bool read_arguments(Env env, CallbackInfo callback, std::array<Value, Size>& args, const char* message) noexcept {
    const NodeApi& node = api();
    std::size_t argc = args.size();
    if (node.get_cb_info(env, callback, &argc, args.data(), nullptr, nullptr) != ok || argc != Size - 1) {
        node.throw_type_error(env, nullptr, message);
        return false;
    }
    return true;
}

template <std::size_t Size>
bool read_numbers(Env env, const Value* args, std::array<double, Size>& values, const char* message) noexcept {
    const NodeApi& node = api();
    for (std::size_t index = 0; index < values.size(); ++index) {
        if (node.get_value_double(env, args[index], &values[index]) != ok) {
            node.throw_type_error(env, nullptr, message);
            return false;
        }
    }
    return true;
}

struct DoubleArray {
    double* data = nullptr;
    std::size_t length = 0;
    Value buffer = nullptr;
};

bool read_double_array(Env env, Value value, DoubleArray& result) noexcept {
    const NodeApi& node = api();
    int type;
    void* data;
    bool array_buffer;
    if (node.get_typedarray_info(env, value, &type, &result.length, &data, &result.buffer, nullptr) != ok ||
        type != float64_array || node.is_arraybuffer(env, result.buffer, &array_buffer) != ok ||
        !array_buffer || (!data && result.length != 0)) {
        return false;
    }
    result.data = static_cast<double*>(data);
    return true;
}

bool independent_arrays(Env env, const DoubleArray& first, const DoubleArray& second) noexcept {
    bool same;
    return api().strict_equals(env, first.buffer, second.buffer, &same) == ok && !same;
}

bool valid_count(double count, std::size_t capacity) noexcept {
    return std::isfinite(count) && count >= 0 && count == std::floor(count) && count <= static_cast<double>(capacity);
}

Value JUNCTION_CALL solve(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 11> args{};
    std::array<double, 10> values{};
    if (!read_arguments(env, callback, args, "solveLongitudinal requires ten numeric arguments") ||
        !read_numbers(env, args.data(), values, "solveLongitudinal arguments must be numbers")) {
        return nullptr;
    }
    const auto result = junction::solve_longitudinal({
        values[0], values[1], values[2], values[3], values[4],
        values[5], values[6], values[7], values[8], values[9],
    });
    Value output, bounded, next, safety;
    if (node.create_object(env, &output) != ok ||
        node.create_double(env, result.bounded_speed, &bounded) != ok ||
        node.create_double(env, result.next_speed, &next) != ok ||
        node.get_boolean(env, result.safety_brake, &safety) != ok ||
        node.set_named_property(env, output, "boundedSpeed", bounded) != ok ||
        node.set_named_property(env, output, "nextSpeed", next) != ok ||
        node.set_named_property(env, output, "safetyBrake", safety) != ok) {
        return nullptr;
    }
    return output;
}

bool reaction_safe_integer(double value) noexcept {
    return std::abs(value) <= 9007199254740991.0 && value == std::trunc(value);
}

Value reaction_value(Env env, double number) noexcept {
    Value output;
    return api().create_double(env, number, &output) == ok ? output : nullptr;
}

Value reaction_value(Env env, bool flag) noexcept {
    Value output;
    return api().get_boolean(env, flag, &output) == ok ? output : nullptr;
}

template <std::size_t Size>
Value number_fields(Env env, const std::pair<const char*, double> (&fields)[Size]) noexcept {
    Value output;
    if (api().create_object(env, &output) != ok) return nullptr;
    for (const auto& [key, number] : fields) {
        Value value = reaction_value(env, number);
        if (!value || api().set_named_property(env, output, key, value) != ok) return nullptr;
    }
    return output;
}

Value JUNCTION_CALL sample_reaction_traits(Env env, CallbackInfo callback) noexcept {
    const auto& node = api();
    std::array<Value, 3> args{};
    if (!read_arguments(env, callback, args, "sampleReactionTraits requires a seed and vehicle ID")) return nullptr;
    double seed;
    std::size_t length;
    if (node.get_value_double(env, args[0], &seed) != ok || !reaction_safe_integer(seed) ||
        node.get_value_string_utf8(env, args[1], nullptr, 0, &length) != ok) {
        node.throw_type_error(env, nullptr, "Expected a safe integer seed and string vehicle ID");
        return nullptr;
    }
    try {
        std::string id(length + 1, '\0');
        if (node.get_value_string_utf8(env, args[1], id.data(), id.size(), &length) != ok) return nullptr;
        id.resize(length);
        const auto traits = junction::world::sample_reaction_traits(static_cast<std::int64_t>(seed), id);
        return number_fields(env, {{"reactionTimeS", traits.reaction_time_s},
            {"brakeJerkMps3", traits.brake_jerk_mps3}, {"predictionHorizonS", traits.prediction_horizon_s},
            {"intrusionSpeedThresholdMps", traits.intrusion_speed_threshold_mps},
            {"sidestepProbability", traits.sidestep_probability}});
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to sample reaction traits");
        return nullptr;
    }
}

// v0.9 T2 (test surface): the same traits with the g27-engine-streams-v1 keys (engine_streams.h).
Value JUNCTION_CALL sample_reaction_traits_engine(Env env, CallbackInfo callback) noexcept {
    const auto& node = api();
    std::array<Value, 3> args{};
    if (!read_arguments(env, callback, args, "sampleReactionTraitsEngine requires a seed and vehicle ID")) return nullptr;
    double seed;
    std::size_t length;
    if (node.get_value_double(env, args[0], &seed) != ok || !reaction_safe_integer(seed) ||
        node.get_value_string_utf8(env, args[1], nullptr, 0, &length) != ok) {
        node.throw_type_error(env, nullptr, "Expected a safe integer seed and string vehicle ID");
        return nullptr;
    }
    try {
        std::string id(length + 1, '\0');
        if (node.get_value_string_utf8(env, args[1], id.data(), id.size(), &length) != ok) return nullptr;
        id.resize(length);
        const auto traits = junction::world::sample_reaction_traits(static_cast<std::int64_t>(seed), id, {},
            junction::world::DrawKeys::Engine);
        return number_fields(env, {{"reactionTimeS", traits.reaction_time_s},
            {"brakeJerkMps3", traits.brake_jerk_mps3}, {"predictionHorizonS", traits.prediction_horizon_s},
            {"intrusionSpeedThresholdMps", traits.intrusion_speed_threshold_mps},
            {"sidestepProbability", traits.sidestep_probability}});
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to sample reaction traits");
        return nullptr;
    }
}

// v0.9 T2 (test surface): engineStreamUniform(seed, purpose, subjectId, eventKeyJson) -> u of engine_streams.h. The event key is a JSON array
// of non-empty strings and safe integers >= 0; the result must equal library/behaviour/engine-streams.js engineUniform bit for bit.
Value JUNCTION_CALL engine_stream_uniform(Env env, CallbackInfo callback) noexcept {
    const auto& node = api();
    std::array<Value, 5> args{};
    if (!read_arguments(env, callback, args, "engineStreamUniform requires a seed, purpose, subject ID and event key JSON")) return nullptr;
    double seed;
    if (node.get_value_double(env, args[0], &seed) != ok || !reaction_safe_integer(seed)) {
        node.throw_type_error(env, nullptr, "Expected a safe integer seed");
        return nullptr;
    }
    try {
        std::array<std::string, 3> texts;
        for (std::size_t index = 0; index < texts.size(); ++index) {
            std::size_t length;
            if (node.get_value_string_utf8(env, args[index + 1], nullptr, 0, &length) != ok) return nullptr;
            texts[index].assign(length + 1, '\0');
            if (node.get_value_string_utf8(env, args[index + 1], texts[index].data(), texts[index].size(), &length) != ok) return nullptr;
            texts[index].resize(length);
        }
        yyjson_doc* doc = yyjson_read(texts[2].data(), texts[2].size(), 0);
        if (!doc || !yyjson_is_arr(yyjson_doc_get_root(doc))) {
            yyjson_doc_free(doc);
            node.throw_type_error(env, nullptr, "Expected an event key JSON array");
            return nullptr;
        }
        std::vector<junction::world::EventKeyPart> key;
        std::size_t idx = 0, max = 0;
        yyjson_val* element = nullptr;
        yyjson_arr_foreach(yyjson_doc_get_root(doc), idx, max, element) {
            if (yyjson_is_str(element)) key.push_back(junction::world::EventKeyPart::of_text(yyjson_get_str(element)));
            else if (yyjson_is_uint(element)) key.push_back(junction::world::EventKeyPart::of_count(yyjson_get_uint(element)));
            else { yyjson_doc_free(doc); node.throw_type_error(env, nullptr, "Event key elements are strings or counts"); return nullptr; }
        }
        yyjson_doc_free(doc);
        return reaction_value(env, junction::world::engine_uniform(static_cast<std::int64_t>(seed), texts[0], texts[1], key));
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to draw");
        return nullptr;
    }
}

// v0.9 T2 (test surface): interactionDraw(purpose, seed, id, source, engineKeys) with the legacy (0) or the engine (1) key format.
Value JUNCTION_CALL interaction_draw_binding(Env env, CallbackInfo callback) noexcept {
    const auto& node = api();
    std::array<Value, 6> args{};
    if (!read_arguments(env, callback, args, "interactionDraw requires a purpose, seed, ID, source and key flag")) return nullptr;
    double seed, flag;
    if (node.get_value_double(env, args[1], &seed) != ok || !reaction_safe_integer(seed) ||
        node.get_value_double(env, args[4], &flag) != ok || (flag != 0.0 && flag != 1.0)) {
        node.throw_type_error(env, nullptr, "Expected a safe integer seed and a 0 or 1 key flag");
        return nullptr;
    }
    try {
        std::array<std::string, 3> texts;
        const std::array<std::size_t, 3> at{0, 2, 3};
        for (std::size_t index = 0; index < texts.size(); ++index) {
            std::size_t length;
            if (node.get_value_string_utf8(env, args[at[index]], nullptr, 0, &length) != ok) return nullptr;
            texts[index].assign(length + 1, '\0');
            if (node.get_value_string_utf8(env, args[at[index]], texts[index].data(), texts[index].size(), &length) != ok) return nullptr;
            texts[index].resize(length);
        }
        return reaction_value(env, junction::world::interaction_draw(texts[0], static_cast<std::int64_t>(seed), texts[1], texts[2],
            flag == 1.0 ? junction::world::DrawKeys::Engine : junction::world::DrawKeys::Legacy));
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to draw");
        return nullptr;
    }
}

Value JUNCTION_CALL adjust_reaction_delay(Env env, CallbackInfo callback) noexcept {
    const auto& node = api();
    std::array<Value, 5> args{};
    if (!read_arguments(env, callback, args, "adjustReactionDelay requires four arguments")) return nullptr;
    double base_delay, shift;
    bool exogenous, unexpected;
    if (node.get_value_double(env, args[0], &base_delay) != ok || node.get_value_bool(env, args[1], &exogenous) != ok ||
        node.get_value_bool(env, args[2], &unexpected) != ok || node.get_value_double(env, args[3], &shift) != ok ||
        !std::isfinite(base_delay) || base_delay < 0.0 || !std::isfinite(shift) || shift < 0.0) {
        node.throw_type_error(env, nullptr, "Expected a delay, exogenous and unexpected flags, and an unexpected shift");
        return nullptr;
    }
    return reaction_value(env, junction::world::adjust_reaction_delay(base_delay, exogenous, unexpected, shift));
}

Value JUNCTION_CALL perception_due_ns(Env env, CallbackInfo callback) noexcept {
    std::array<Value, 3> args{};
    std::array<double, 2> values{};
    if (!read_arguments(env, callback, args, "perceptionDueNs requires a time and delay") ||
        !read_numbers(env, args.data(), values, "perceptionDueNs arguments must be numbers")) return nullptr;
    const auto [event_at, delay] = values;
    if (reaction_safe_integer(event_at) && std::isfinite(delay) && delay >= 0.0) {
        const auto due = junction::world::perception_due_ns(static_cast<std::int64_t>(event_at), delay);
        if (reaction_safe_integer(static_cast<double>(due))) return reaction_value(env, static_cast<double>(due));
    }
    api().throw_type_error(env, nullptr, "Expected safe integer nanosecond timestamps and a nonnegative delay");
    return nullptr;
}

Value JUNCTION_CALL due_perceptions(Env env, CallbackInfo callback) noexcept {
    const auto& node = api();
    std::array<Value, 3> args{};
    if (!read_arguments(env, callback, args, "duePerceptions requires queued times and the current time")) return nullptr;
    DoubleArray times;
    double now;
    if (!read_double_array(env, args[0], times) || node.get_value_double(env, args[1], &now) != ok ||
        !reaction_safe_integer(now)) {
        node.throw_type_error(env, nullptr, "Expected a Float64Array of due times and a safe integer current time");
        return nullptr;
    }
    try {
        std::vector<std::int64_t> queued;
        queued.reserve(times.length);
        for (std::size_t i = 0; i < times.length; ++i) {
            if (!reaction_safe_integer(times.data[i])) {
                node.throw_type_error(env, nullptr, "Perception due times must be safe integers");
                return nullptr;
            }
            queued.push_back(static_cast<std::int64_t>(times.data[i]));
        }
        const auto ready = junction::world::due_perceptions(queued, static_cast<std::int64_t>(now));
        void* memory;
        Value buffer, output;
        if (node.create_arraybuffer(env, ready.size() * sizeof(double), &memory, &buffer) != ok) return nullptr;
        for (std::size_t i = 0; i < ready.size(); ++i) static_cast<double*>(memory)[i] = static_cast<double>(ready[i]);
        return node.create_typedarray(env, float64_array, ready.size(), buffer, 0, &output) == ok ? output : nullptr;
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to read perception queue");
        return nullptr;
    }
}

Value JUNCTION_CALL advance_brake_ramp(Env env, CallbackInfo callback) noexcept {
    std::array<Value, 7> args{};
    std::array<double, 6> values{};
    if (!read_arguments(env, callback, args, "advanceBrakeRamp requires six numbers") ||
        !read_numbers(env, args.data(), values, "advanceBrakeRamp arguments must be numbers")) return nullptr;
    if (!std::all_of(values.begin(), values.end(), [](double v) { return std::isfinite(v) && v >= 0.0; })) {
        api().throw_type_error(env, nullptr, "Brake ramp arguments must be finite and nonnegative");
        return nullptr;
    }
    const auto step = std::apply(junction::world::advance_brake_ramp, values);
    return number_fields(env, {{"brakeMps2", step.brake_mps2}, {"speedMps", step.speed_mps},
        {"distanceM", step.distance_m}});
}

template <std::size_t Count, auto Function>
Value JUNCTION_CALL reaction_numeric(Env env, CallbackInfo callback) noexcept {
    std::array<Value, Count + 1> args{};
    std::array<double, Count> values{};
    if (!read_arguments(env, callback, args, "Incorrect number of reaction arguments") ||
        !read_numbers(env, args.data(), values, "Reaction arguments must be numbers")) return nullptr;
    return reaction_value(env, std::apply(Function, values));
}

Value JUNCTION_CALL solve_contact(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 21> args{};
    std::array<double, 20> values{};
    if (!read_arguments(env, callback, args, "solveContactImpulse requires twenty numeric arguments") ||
        !read_numbers(env, args.data(), values, "solveContactImpulse arguments must be numbers")) {
        return nullptr;
    }
    const junction::ContactBody first{{values[0], values[1]}, {values[2], values[3]}, values[4], values[5], values[6]};
    const junction::ContactBody second{{values[7], values[8]}, {values[9], values[10]}, values[11], values[12], values[13]};
    const auto contact = junction::solve_contact_impulse(first, second, {values[14], values[15]}, {values[16], values[17]},
        values[18], values[19]);
    const std::array<std::pair<const char*, double>, 10> fields{{
        {"jn", contact.normal_impulse}, {"jt", contact.tangent_impulse}, {"closing", contact.closing_speed},
        {"dissipated", contact.dissipated_energy}, {"avx", contact.first.velocity.x}, {"avy", contact.first.velocity.y},
        {"ar", contact.first.yaw_rate}, {"bvx", contact.second.velocity.x}, {"bvy", contact.second.velocity.y},
        {"br", contact.second.yaw_rate},
    }};
    Value output, applied;
    if (node.create_object(env, &output) != ok || node.get_boolean(env, contact.applied, &applied) != ok ||
        node.set_named_property(env, output, "applied", applied) != ok) {
        return nullptr;
    }
    for (const auto& field : fields) {
        Value value;
        if (node.create_double(env, field.second, &value) != ok || node.set_named_property(env, output, field.first, value) != ok) {
            return nullptr;
        }
    }
    return output;
}

Value JUNCTION_CALL sample_compliant_contact(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 6> args{};
    std::array<double, 5> values{};
    if (!read_arguments(env, callback, args, "sampleCompliantContact requires five numeric arguments") ||
        !read_numbers(env, args.data(), values, "sampleCompliantContact arguments must be numbers")) {
        return nullptr;
    }
    const auto [mass, speed, stiffness, restitution, time] = values;
    if (!std::isfinite(mass) || mass <= 0 || !std::isfinite(speed) || speed <= 0 ||
        !std::isfinite(stiffness) || stiffness <= 0 || !std::isfinite(restitution) || restitution < 0 ||
        restitution > 1 || !std::isfinite(time) || time < 0) {
        node.throw_type_error(env, nullptr, "Invalid compliant contact parameters");
        return nullptr;
    }
    const auto sample = junction::sample_compliant_contact(mass, speed, stiffness, restitution, time);
    const std::array<std::pair<const char*, double>, 3> fields{{
        {"compression", sample.compression}, {"closing", sample.closing}, {"force", sample.force},
    }};
    Value output;
    if (node.create_object(env, &output) != ok) return nullptr;
    for (const auto& field : fields) {
        Value value;
        if (node.create_double(env, field.second, &value) != ok || node.set_named_property(env, output, field.first, value) != ok) {
            return nullptr;
        }
    }
    return output;
}

Value JUNCTION_CALL sample_campbell_contact(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 9> args{};
    std::size_t argc = args.size();
    std::array<double, 6> values{};
    if (node.get_cb_info(env, callback, &argc, args.data(), nullptr, nullptr) != ok || (argc != 6 && argc != 8)) {
        node.throw_type_error(env, nullptr, "sampleCampbellContact expects six numbers with optional load drop compression and force fraction");
        return nullptr;
    }
    if (!read_numbers(env, args.data(), values, "sampleCampbellContact arguments must be numbers")) return nullptr;
    const auto [mass, speed, yield_force, crush_stiffness, unloading_stiffness, time] = values;
    if (!std::isfinite(time) || time < 0) {
        node.throw_type_error(env, nullptr, "Invalid Campbell contact time");
        return nullptr;
    }
    junction::CampbellMaterial material{yield_force, crush_stiffness, unloading_stiffness};
    if (argc == 8) {
        std::array<double, 2> drop{};
        if (!read_numbers(env, args.data() + values.size(), drop, "Campbell load drop arguments must be numbers")) return nullptr;
        material.load_drop = junction::CampbellMaterial::LoadDrop{drop[0], drop[1]};
    }
    try {
        const junction::CampbellContact contact(mass, speed, material);
        const auto state = contact.at(time);
        return number_fields(env, {{"compression", state.compression}, {"closing", state.closing}, {"force", state.force},
            {"duration", contact.duration()}, {"peakTime", contact.peak_time()}, {"peakCompression", contact.peak_compression()},
            {"residualCompression", contact.residual_compression()}});
    } catch (const std::exception& error) {
        node.throw_type_error(env, nullptr, error.what());
        return nullptr;
    }
}

Value JUNCTION_CALL find_nearest(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 12> args{};
    std::array<double, 10> values{};
    if (!read_arguments(env, callback, args, "findNearestInterval requires a Float64Array and ten numeric arguments") ||
        !read_numbers(env, args.data() + 1, values, "findNearestInterval scalar arguments must be numbers")) {
        return nullptr;
    }
    DoubleArray intervals;
    const double count = values[0];
    if (!read_double_array(env, args[0], intervals) || !valid_count(count, intervals.length / 6) ||
        count > (std::numeric_limits<int>::max)()) {
        node.throw_type_error(env, nullptr, "findNearestInterval requires a non-shared Float64Array with six elements per row");
        return nullptr;
    }
    const auto index = junction::find_nearest_interval(intervals.data, static_cast<std::size_t>(count), {
        values[1], values[2], values[3], values[4], values[5], values[6], values[7], values[8], values[9],
    });
    Value result;
    return node.create_double(env, index, &result) == ok ? result : nullptr;
}

Value JUNCTION_CALL solve_group(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 4> args{};
    std::array<double, 1> values{};
    if (!read_arguments(env, callback, args, "solveContactGroup requires two Float64Arrays and an iteration count") ||
        !read_numbers(env, args.data() + 2, values, "solveContactGroup iteration count must be numeric")) {
        return nullptr;
    }
    DoubleArray packed_bodies, packed_contacts;
    if (!read_double_array(env, args[0], packed_bodies) || !read_double_array(env, args[1], packed_contacts) ||
        !independent_arrays(env, packed_bodies, packed_contacts) || packed_bodies.length % group_body_stride != 0 ||
        packed_contacts.length % group_contact_stride != 0 || !valid_count(values[0], (std::numeric_limits<int>::max)()) || values[0] == 0) {
        node.throw_type_error(env, nullptr, "solveContactGroup requires independent, correctly sized Float64Arrays and positive iterations");
        return nullptr;
    }
    const auto body_count = packed_bodies.length / group_body_stride;
    const auto contact_count = packed_contacts.length / group_contact_stride;
    try {
        std::vector<junction::ContactBody> bodies;
        std::vector<junction::GroupContact> contacts;
        bodies.reserve(body_count);
        contacts.reserve(contact_count);
        for (std::size_t index = 0; index < body_count; ++index) {
            const auto* row = packed_bodies.data + index * group_body_stride;
            bodies.push_back({{row[0], row[1]}, {row[2], row[3]}, row[4], row[5], row[6]});
        }
        for (std::size_t index = 0; index < contact_count; ++index) {
            const auto* row = packed_contacts.data + index * group_contact_stride;
            if (body_count == 0 || !valid_count(row[0], body_count - 1) || !valid_count(row[1], body_count - 1) || row[0] == row[1]) {
                node.throw_type_error(env, nullptr, "solveContactGroup has an invalid contact body index");
                return nullptr;
            }
            contacts.push_back({static_cast<std::size_t>(row[0]), static_cast<std::size_t>(row[1]),
                {row[2], row[3]}, {row[4], row[5]}, row[6], row[7]});
        }
        junction::solve_contact_group(bodies.data(), contacts.data(), contacts.size(), static_cast<int>(values[0]));
        for (std::size_t index = 0; index < body_count; ++index) {
            auto* row = packed_bodies.data + index * group_body_stride;
            row[2] = bodies[index].velocity.x;
            row[3] = bodies[index].velocity.y;
            row[4] = bodies[index].yaw_rate;
        }
        for (std::size_t index = 0; index < contact_count; ++index) {
            auto* row = packed_contacts.data + index * group_contact_stride;
            const auto& contact = contacts[index];
            row[8] = contact.active ? 1.0 : 0.0;
            row[9] = contact.normal_impulse;
            row[10] = contact.tangent_impulse;
            row[11] = contact.initial_normal_speed;
            row[12] = contact.initial_tangent_speed;
            row[13] = contact.dissipated_energy;
        }
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to allocate contact group");
        return nullptr;
    }
    return args[1];
}

Value JUNCTION_CALL solve_wheels(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 4> args{};
    std::array<double, 1> values{};
    if (!read_arguments(env, callback, args, "solveWheelForces requires two Float64Arrays and a row count") ||
        !read_numbers(env, args.data() + 2, values, "solveWheelForces row count must be numeric")) {
        return nullptr;
    }
    DoubleArray input, output;
    if (!read_double_array(env, args[0], input) || !read_double_array(env, args[1], output) ||
        !independent_arrays(env, input, output) || !valid_count(values[0], input.length / junction::wheel_input_stride) ||
        !valid_count(values[0], output.length / junction::wheel_output_stride)) {
        node.throw_type_error(env, nullptr, "solveWheelForces requires independent Float64Arrays with room for each wheel row");
        return nullptr;
    }
    junction::solve_wheel_forces(input.data, output.data, static_cast<std::size_t>(values[0]));
    return args[1];
}

bool valid_sweep_body(const DoubleArray& body) noexcept {
    return body.length >= 12 && (body.length - 12) % 2 == 0 &&
        (body.length == 12 || body.length >= 18);
}

junction::SweepBody unpack_sweep_body(const DoubleArray& body) noexcept {
    const auto* row = body.data;
    return {row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[7],
        row[8], row[9], row[10], row[11] != 0.0, row + 12, (body.length - 12) / 2};
}

Value JUNCTION_CALL sweep_contact(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 6> args{};
    std::array<double, 2> values{};
    if (!read_arguments(env, callback, args, "sweepContact requires two body arrays, horizon, tolerance and an output array") ||
        !read_numbers(env, args.data() + 2, values, "sweepContact horizon and tolerance must be numbers")) {
        return nullptr;
    }
    DoubleArray first, second, output;
    if (!read_double_array(env, args[0], first) || !valid_sweep_body(first) ||
        !read_double_array(env, args[1], second) || !valid_sweep_body(second) ||
        !read_double_array(env, args[4], output) || output.length < 8 ||
        !independent_arrays(env, first, output) || !independent_arrays(env, second, output)) {
        node.throw_type_error(env, nullptr, "sweepContact requires valid body packets and an independent output array");
        return nullptr;
    }
    try {
        junction::SweepResult result{};
        const bool hit = junction::sweep_convex(unpack_sweep_body(first), unpack_sweep_body(second), values[0], values[1], result);
        if (hit) {
            const std::array<double, 8> fields{result.time, result.normal.x, result.normal.y, result.x, result.y, result.z,
                result.width, result.depth};
            for (std::size_t index = 0; index < fields.size(); ++index) output.data[index] = fields[index];
        }
        Value found;
        return node.get_boolean(env, hit, &found) == ok ? found : nullptr;
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to allocate sweep frames");
        return nullptr;
    }
}

Value JUNCTION_CALL integrate_body(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 2> args{};
    if (!read_arguments(env, callback, args, "integrateVehicleBody requires one Float64Array")) return nullptr;
    DoubleArray state;
    if (!read_double_array(env, args[0], state) || state.length < junction::vehicle_body_state_size) {
        node.throw_type_error(env, nullptr, "integrateVehicleBody requires a vehicle state packet");
        return nullptr;
    }
    junction::integrate_vehicle_body(state.data);
    return args[0];
}

Value JUNCTION_CALL advance_bodies(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 4> args{};
    std::array<double, 2> values{};
    if (!read_arguments(env, callback, args, "advanceRigidBodies requires a Float64Array, row count and seconds") ||
        !read_numbers(env, args.data() + 1, values, "advanceRigidBodies count and seconds must be numbers")) {
        return nullptr;
    }
    DoubleArray states;
    if (!read_double_array(env, args[0], states) || !valid_count(values[0], states.length / junction::rigid_body_stride)) {
        node.throw_type_error(env, nullptr, "advanceRigidBodies requires a valid rigid body packet");
        return nullptr;
    }
    junction::advance_rigid_bodies(states.data, static_cast<std::size_t>(values[0]), values[1]);
    return args[0];
}

Value JUNCTION_CALL sample_suspension_modes(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 2> args{};
    if (!read_arguments(env, callback, args, "sampleSuspensionModes requires one Float64Array")) return nullptr;
    DoubleArray modes;
    constexpr auto stride = junction::suspension_mode_stride;
    if (!read_double_array(env, args[0], modes) || modes.length % stride != 0) {
        node.throw_type_error(env, nullptr, "Expected complete suspension mode rows");
        return nullptr;
    }
    for (std::size_t offset = 0; offset < modes.length; offset += stride) {
        const double* row = modes.data + offset;
        bool finite = true;
        for (std::size_t field = 0; field < stride; ++field) finite = finite && std::isfinite(row[field]);
        if (finite && row[2] > 0 && row[6] >= 0) continue;
        node.throw_type_error(env, nullptr, "Invalid suspension frequency, time or state");
        return nullptr;
    }
    junction::sample_suspension_modes(modes.data, modes.length / stride);
    return args[0];
}

Value JUNCTION_CALL candidate_pairs(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 4> args{};
    std::array<double, 2> values{};
    if (!read_arguments(env, callback, args, "collectCandidatePairs requires a Float64Array, row count and cell size") ||
        !read_numbers(env, args.data() + 1, values, "collectCandidatePairs row count and cell size must be numbers")) {
        return nullptr;
    }
    DoubleArray bodies;
    const double count = values[0], cell_size = values[1];
    if (!read_double_array(env, args[0], bodies) || !valid_count(count, bodies.length / junction::broad_phase_input_stride) ||
        count > (std::numeric_limits<std::uint32_t>::max)() || !std::isfinite(cell_size) || cell_size <= 0.0) {
        node.throw_type_error(env, nullptr, "collectCandidatePairs requires valid body rows and a positive cell size");
        return nullptr;
    }
    try {
        const auto pairs = junction::collect_candidate_pairs(bodies.data, static_cast<std::size_t>(count), cell_size);
        const auto bytes = pairs.size() * sizeof(std::uint32_t);
        void* memory;
        Value buffer, output;
        if (node.create_arraybuffer(env, bytes, &memory, &buffer) != ok) return nullptr;
        if (bytes) std::memcpy(memory, pairs.data(), bytes);
        return node.create_typedarray(env, uint32_array, pairs.size(), buffer, 0, &output) == ok ? output : nullptr;
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to allocate collision grid or candidate pairs");
        return nullptr;
    }
}

Value JUNCTION_CALL route_occupancy(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 9> args{};
    std::array<double, 6> values{};
    if (!read_arguments(env, callback, args, "projectRouteOccupancy requires two Float64Arrays and six numeric arguments") ||
        !read_numbers(env, args.data() + 2, values, "projectRouteOccupancy arguments must be numeric")) {
        return nullptr;
    }
    DoubleArray geometry, output;
    if (!read_double_array(env, args[0], geometry) || !read_double_array(env, args[1], output) ||
        !independent_arrays(env, geometry, output) || geometry.length % junction::route_occupancy_input_stride != 0 ||
        geometry.length / junction::route_occupancy_input_stride > output.length / junction::route_occupancy_output_stride) {
        node.throw_type_error(env, nullptr, "projectRouteOccupancy requires independent, correctly sized Float64Arrays");
        return nullptr;
    }
    const auto count = junction::project_route_occupancy(geometry.data, geometry.length / junction::route_occupancy_input_stride,
        output.data, {values[0], values[1], values[2], values[3], values[4], values[5]});
    Value result;
    return node.create_double(env, static_cast<double>(count), &result) == ok ? result : nullptr;
}

Value JUNCTION_CALL route_occupancy_batch(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 5> args{};
    std::array<double, 1> values{};
    if (!read_arguments(env, callback, args, "projectRouteOccupancyBatch requires geometry, jobs, a count and output") ||
        !read_numbers(env, args.data() + 2, values, "Route job count must be numeric")) return nullptr;

    DoubleArray geometry, jobs, output;
    constexpr auto geometry_stride = junction::route_occupancy_input_stride;
    constexpr auto job_stride = junction::route_batch_job_stride;
    if (!read_double_array(env, args[0], geometry) || !read_double_array(env, args[1], jobs) ||
        !read_double_array(env, args[3], output) || !independent_arrays(env, geometry, output) ||
        !independent_arrays(env, jobs, output) || geometry.length % geometry_stride != 0 ||
        !valid_count(values[0], jobs.length / job_stride) || !valid_count(values[0], std::numeric_limits<int>::max())) {
        node.throw_type_error(env, nullptr, "Route batch requires correctly sized Float64Arrays, separate output and valid job count");
        return nullptr;
    }
    const auto job_count = static_cast<std::size_t>(values[0]);
    const auto parts = geometry.length / geometry_stride;
    for (std::size_t i = 0; i < job_count; ++i) {
        const double* job = jobs.data + i * job_stride;
        if (valid_count(job[0], parts) && valid_count(job[1], parts - static_cast<std::size_t>(job[0]))) continue;
        node.throw_type_error(env, nullptr, "Route job refers to missing geometry parts");
        return nullptr;
    }
    const auto required = junction::project_route_occupancy_batch(geometry.data, jobs.data, job_count, output.data,
        output.length / junction::route_batch_output_stride);
    Value result;
    return node.create_double(env, static_cast<double>(required), &result) == ok ? result : nullptr;
}

Value JUNCTION_CALL roadside_occupancy(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 4> args{};
    if (!read_arguments(env, callback, args, "projectRoadsideOccupancy requires spans, segments and boxes")) return nullptr;

    DoubleArray spans, segments, boxes;
    constexpr auto span_stride = junction::roadside_span_stride;
    constexpr auto segment_stride = junction::roadside_segment_stride;
    constexpr auto box_stride = junction::roadside_box_stride;
    if (!read_double_array(env, args[0], spans) || !read_double_array(env, args[1], segments) ||
        !read_double_array(env, args[2], boxes) || spans.length % span_stride != 0 ||
        segments.length % segment_stride != 0 || boxes.length % box_stride != 0) {
        node.throw_type_error(env, nullptr, "projectRoadsideOccupancy requires complete Float64Array rows");
        return nullptr;
    }
    const auto total_spans = spans.length / span_stride;
    for (std::size_t i = 0; i < segments.length; i += segment_stride) {
        const double start = segments.data[i], count = segments.data[i + 1];
        if (valid_count(start, total_spans) && valid_count(count, total_spans - static_cast<std::size_t>(start))) continue;
        node.throw_type_error(env, nullptr, "Roadside projection refers to missing route spans");
        return nullptr;
    }
    try {
        const auto rows = junction::project_roadside_occupancy(spans.data, segments.data, segments.length / segment_stride,
            boxes.data, boxes.length / box_stride);
        constexpr auto stride = junction::roadside_projection_stride;
        if (rows.size() > std::numeric_limits<std::size_t>::max() / (stride * sizeof(double))) {
            node.throw_error(env, nullptr, "Roadside occupancy exceeds native array capacity");
            return nullptr;
        }
        const auto length = rows.size() * stride;
        void* memory;
        Value buffer, output;
        if (node.create_arraybuffer(env, length * sizeof(double), &memory, &buffer) != ok) return nullptr;
        auto* result = static_cast<double*>(memory);
        for (const auto& row : rows) {
            *result++ = static_cast<double>(row.segment);
            *result++ = static_cast<double>(row.box);
            *result++ = row.from;
            *result++ = row.until;
            *result++ = row.min_lateral;
            *result++ = row.max_lateral;
        }
        return node.create_typedarray(env, float64_array, length, buffer, 0, &output) == ok ? output : nullptr;
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to allocate roadside occupancy rows");
        return nullptr;
    }
}

Value JUNCTION_CALL project_return_stations(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 4> args{};
    if (!read_arguments(env, callback, args, "projectPhysicsReturnStations requires geometry, points and output")) return nullptr;
    DoubleArray spans, points, output;
    constexpr auto span_stride = junction::return_span_stride;
    constexpr auto point_stride = junction::return_point_stride;
    if (!read_double_array(env, args[0], spans) || !read_double_array(env, args[1], points) ||
        !read_double_array(env, args[2], output) || spans.length % span_stride != 0 || points.length % point_stride != 0 ||
        points.length / point_stride > output.length / junction::return_station_stride ||
        !independent_arrays(env, spans, output) || !independent_arrays(env, points, output)) {
        node.throw_type_error(env, nullptr, "Physics return projection requires complete Float64Array rows and separate output");
        return nullptr;
    }
    junction::project_return_stations(spans.data, spans.length / span_stride, points.data, points.length / point_stride, output.data);
    return args[2];
}

Value JUNCTION_CALL check_return_geometry(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 3> args{};
    if (!read_arguments(env, callback, args, "checkPhysicsReturnGeometry requires geometry and a fit packet")) return nullptr;
    DoubleArray spans, fit;
    constexpr auto stride = junction::return_span_stride;
    if (!read_double_array(env, args[0], spans) || !read_double_array(env, args[1], fit) ||
        spans.length % stride != 0 || fit.length != junction::return_fit_size) {
        node.throw_type_error(env, nullptr, "Physics return fit requires complete Float64Array rows and fit packet");
        return nullptr;
    }
    const auto status = junction::check_return_geometry(spans.data, spans.length / stride, fit.data);
    Value result;
    return node.create_double(env, static_cast<double>(status), &result) == ok ? result : nullptr;
}

Value physics_overlap(Env env, CallbackInfo callback, bool report_index) noexcept {
    const NodeApi& node = api();
    std::array<Value, 3> args{};
    if (!read_arguments(env, callback, args, "Physics overlap requires placement and obstacle footprints")) return nullptr;
    DoubleArray placement, obstacles;
    constexpr auto stride = junction::return_footprint_stride;
    if (!read_double_array(env, args[0], placement) || !read_double_array(env, args[1], obstacles) ||
        placement.length != stride || obstacles.length % stride != 0) {
        node.throw_type_error(env, nullptr, "Physics overlap requires complete Float64Array footprints");
        return nullptr;
    }
    Value result;
    const auto count = obstacles.length / stride;
    const auto index = junction::find_physics_overlap(placement.data, obstacles.data, count);
    const auto status = report_index ? node.create_double(env, index == count ? -1.0 : static_cast<double>(index), &result) :
        node.get_boolean(env, index != count, &result);
    return status == ok ? result : nullptr;
}

Value JUNCTION_CALL return_overlap(Env env, CallbackInfo callback) noexcept {
    return physics_overlap(env, callback, false);
}

Value JUNCTION_CALL find_physics_overlap(Env env, CallbackInfo callback) noexcept {
    return physics_overlap(env, callback, true);
}

Value JUNCTION_CALL deposit_crush(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 8> args{};
    std::array<double, 6> values{};
    if (!read_arguments(env, callback, args, "depositStructuralCrush requires a Float64Array and six numeric arguments") ||
        !read_numbers(env, args.data() + 1, values, "depositStructuralCrush arguments must be numeric")) return nullptr;

    DoubleArray packet;
    constexpr auto header = junction::crush_header_size;
    constexpr auto stride = junction::crush_station_stride;
    constexpr auto extra = junction::crush_station_extra;
    if (!read_double_array(env, args[0], packet) || packet.length < header + (2 + extra) * stride ||
        packet.data[0] < 2 || !valid_count(packet.data[0], (packet.length - header) / stride - extra)) {
        node.throw_type_error(env, nullptr, "depositStructuralCrush requires a valid station count and room for inserted stations");
        return nullptr;
    }
    junction::deposit_structural_crush(packet.data, static_cast<std::size_t>(packet.data[0]),
        {values[0], values[1], values[2], values[3], values[4], values[5]});
    return args[0];
}

using CrushFaces = std::array<junction::CrushFace, junction::crush_face_count>;

bool read_crush_faces(Env env, const DoubleArray& profiles, CrushFaces& faces) noexcept {
    const NodeApi& node = api();
    constexpr auto face_count = junction::crush_face_count;
    constexpr auto stride = junction::crush_profile_stride;
    if (profiles.length < face_count) {
        node.throw_type_error(env, nullptr, "Crush profiles must contain all four faces");
        return false;
    }
    std::size_t cursor = face_count;
    for (std::size_t i = 0; i < face_count; ++i) {
        const double station_count = profiles.data[i];
        if (station_count < 2 || !valid_count(station_count, (profiles.length - cursor) / stride)) {
            node.throw_type_error(env, nullptr, "Each crush face requires the declared number of stations");
            return false;
        }
        const auto count = static_cast<std::size_t>(station_count);
        faces[i] = {profiles.data + cursor, count};
        cursor += count * stride;
    }
    if (cursor != profiles.length) {
        node.throw_type_error(env, nullptr, "Crush profiles must match their declared length");
        return false;
    }
    for (std::size_t i = face_count; i < cursor; ++i) {
        if (!std::isfinite(profiles.data[i])) {
            node.throw_type_error(env, nullptr, "Crush profile samples must be finite");
            return false;
        }
    }
    return true;
}

Value JUNCTION_CALL crushed_outline(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 4> args{};
    std::array<double, 2> dimensions{};
    if (!read_arguments(env, callback, args, "reconstructCrushedOutline requires a Float64Array, length and width") ||
        !read_numbers(env, args.data() + 1, dimensions, "Outline dimensions must be numeric")) return nullptr;

    DoubleArray profiles;
    if (!read_double_array(env, args[0], profiles) ||
        !std::isfinite(dimensions[0]) || !std::isfinite(dimensions[1])) {
        node.throw_type_error(env, nullptr, "reconstructCrushedOutline requires a complete profile and finite dimensions");
        return nullptr;
    }
    CrushFaces faces;
    if (!read_crush_faces(env, profiles, faces)) return nullptr;

    try {
        const auto pieces = junction::reconstruct_crushed_outline(faces, dimensions[0], dimensions[1]);
        std::size_t length = 1;
        constexpr auto capacity = std::numeric_limits<std::size_t>::max() / sizeof(double);
        for (const auto& polygon : pieces) {
            if (length == capacity || polygon.size() > (capacity - length - 1) / 2) {
                node.throw_error(env, nullptr, "Crushed outline exceeds the native array capacity");
                return nullptr;
            }
            length += 1 + polygon.size() * 2;
        }
        void* memory;
        Value buffer, output;
        if (node.create_arraybuffer(env, length * sizeof(double), &memory, &buffer) != ok) return nullptr;
        auto* data = static_cast<double*>(memory);
        *data++ = static_cast<double>(pieces.size());
        for (const auto& polygon : pieces) {
            *data++ = static_cast<double>(polygon.size());
            for (const auto& point : polygon) {
                *data++ = point.x;
                *data++ = point.y;
            }
        }
        return node.create_typedarray(env, float64_array, length, buffer, 0, &output) == ok ? output : nullptr;
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to allocate crushed outline");
        return nullptr;
    }
}

Value JUNCTION_CALL assess_components(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 9> args{};
    std::array<double, 6> values{};
    if (!read_arguments(env, callback, args, "assessStructuralComponents requires two Float64Arrays and six numeric arguments") ||
        !read_numbers(env, args.data() + 2, values, "Structural component arguments must be numeric")) return nullptr;

    DoubleArray profiles, output;
    if (!read_double_array(env, args[0], profiles) || !read_double_array(env, args[1], output) ||
        !independent_arrays(env, profiles, output) || output.length < junction::structural_component_size) {
        node.throw_type_error(env, nullptr, "assessStructuralComponents requires separate, correctly sized Float64Arrays");
        return nullptr;
    }
    CrushFaces faces;
    if (!read_crush_faces(env, profiles, faces)) return nullptr;
    junction::assess_structural_components(faces, {values[0], values[1], values[2], values[3], values[4], values[5] != 0},
        output.data);
    return args[1];
}

Value JUNCTION_CALL split_wheel(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 2> args{};
    if (!read_arguments(env, callback, args, "splitDetachedWheel requires a Float64Array")) return nullptr;
    DoubleArray state;
    if (!read_double_array(env, args[0], state) || state.length < junction::wheel_split_size) {
        node.throw_type_error(env, nullptr, "splitDetachedWheel requires a complete wheel state");
        return nullptr;
    }
    junction::split_detached_wheel(state.data);
    return args[0];
}

Value JUNCTION_CALL advance_loose_wheels(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 5> args{};
    std::array<double, 3> values{};
    if (!read_arguments(env, callback, args, "advanceLooseWheels requires a Float64Array, count, seconds and gravity") ||
        !read_numbers(env, args.data() + 1, values, "Loose wheel count, seconds and gravity must be numeric")) return nullptr;
    DoubleArray states;
    if (!read_double_array(env, args[0], states) || !valid_count(values[0], states.length / junction::loose_wheel_stride)) {
        node.throw_type_error(env, nullptr, "advanceLooseWheels requires a valid wheel packet and row count");
        return nullptr;
    }
    junction::advance_loose_wheels(states.data, static_cast<std::size_t>(values[0]), values[1], values[2]);
    return args[0];
}

Value JUNCTION_CALL evaluate_fault_effects(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 7> args{};
    std::array<double, 4> values{};
    if (!read_arguments(env, callback, args, "evaluateVehicleFaultEffects requires two Float64Arrays and four numbers") ||
        !read_numbers(env, args.data() + 2, values, "Fault counts, sample time and full steering angle must be numeric")) return nullptr;

    DoubleArray faults, effects;
    constexpr auto steer = junction::fault_steer_effect_size;
    constexpr auto wheel_stride = junction::fault_wheel_effect_stride;
    if (!read_double_array(env, args[0], faults) || !read_double_array(env, args[1], effects) ||
        !independent_arrays(env, faults, effects) || !valid_count(values[0], faults.length / junction::fault_input_stride) ||
        !valid_count(values[1], junction::fault_max_wheels) || effects.length < steer ||
        !valid_count(values[1], (effects.length - steer) / wheel_stride)) {
        node.throw_type_error(env, nullptr, "evaluateVehicleFaultEffects requires separate Float64Arrays and valid row counts");
        return nullptr;
    }
    junction::evaluate_vehicle_fault_effects(faults.data, static_cast<std::size_t>(values[0]),
        static_cast<std::size_t>(values[1]), values[2], values[3], effects.data);
    return args[1];
}

Value JUNCTION_CALL select_due_vehicle_faults(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 5> args{};
    std::array<double, 2> values{};
    if (!read_arguments(env, callback, args, "selectDueVehicleFaults requires starts, indices, count and time") ||
        !read_numbers(env, args.data() + 2, values, "Fault count and time must be numeric")) return nullptr;
    DoubleArray starts, output;
    if (!read_double_array(env, args[0], starts) || !read_double_array(env, args[1], output) ||
        !independent_arrays(env, starts, output) || !valid_count(values[0], starts.length) ||
        !valid_count(values[0], output.length) || !std::isfinite(values[1])) {
        node.throw_type_error(env, nullptr, "selectDueVehicleFaults requires separate Float64Arrays, a valid count and finite time");
        return nullptr;
    }
    const auto count = junction::select_due_vehicle_faults(starts.data, static_cast<std::size_t>(values[0]), values[1], output.data);
    Value result;
    return node.create_double(env, static_cast<double>(count), &result) == ok ? result : nullptr;
}

Value JUNCTION_CALL classify_vehicle_failure_stop(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 11> args{};
    std::array<double, 10> values{};
    if (!read_arguments(env, callback, args, "classifyVehicleFailureStop requires the stop state and limits") ||
        !read_numbers(env, args.data(), values, "Failure stop values must be numeric")) return nullptr;
    const auto status = junction::classify_vehicle_failure_stop(values[0], values[1], values[2], values[3], values[4], values[5],
        values[6] != 0, values[7] != 0, values[8] != 0, values[9] != 0);
    Value result;
    return node.create_double(env, static_cast<double>(status), &result) == ok ? result : nullptr;
}

Value JUNCTION_CALL advance_longitudinal(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    // Fifteen numeric arguments (the legacy callers), plus optional sixteenth to eighteenth: the rest snap distance (G27 1b rule 1b-M, 0 when
    // absent), the solver mode (0 legacy, 1 "off", 0 when absent) and the contact room (+infinity when absent); and nineteenth to twenty-first
    // (v0.3 interaction, 0 when absent): the response buffer of the stationary limit, the brake jerk and the previous brake.
    std::array<Value, 21> args{};
    std::array<double, 21> values{};
    std::size_t argc = args.size();
    if (node.get_cb_info(env, callback, &argc, args.data(), nullptr, nullptr) != ok || argc < 15 || argc > 21) {
        node.throw_type_error(env, nullptr, "advanceLongitudinalVehicle requires fifteen to twenty-one numeric arguments");
        return nullptr;
    }
    for (std::size_t index = 0; index < argc; ++index) {
        if (node.get_value_double(env, args[index], &values[index]) != ok) {
            node.throw_type_error(env, nullptr, "advanceLongitudinalVehicle arguments must be numbers");
            return nullptr;
        }
    }
    // Validate before the cast: NaN, 2 or -1 must not run silently as legacy (an out-of-range cast of NaN is undefined behaviour).
    if (argc >= 17 && !(values[16] == 0.0 || values[16] == 1.0)) {
        node.throw_type_error(env, nullptr, "advanceLongitudinalVehicle mode must be 0 or 1");
        return nullptr;
    }
    const int mode = argc >= 17 ? static_cast<int>(values[16]) : 0;
    const auto result = junction::advance_longitudinal_vehicle({
        values[0], values[1], values[2], values[3], values[4], values[5], values[6], values[7],
        values[8], values[9], values[10], values[11], values[12], values[13], values[14], argc >= 16 ? values[15] : 0.0,
        mode, argc >= 18 ? values[17] : std::numeric_limits<double>::infinity(),
        argc >= 19 ? values[18] : 0.0, argc >= 20 ? values[19] : 0.0, argc >= 21 ? values[20] : 0.0,
    });
    Value output;
    if (node.create_object(env, &output) != ok) return nullptr;
    const std::array<const char*, 5> names{"boundedSpeed", "plannedSpeed", "nextSpeed", "nextPosition", "heldPosition"};
    const std::array<double, 5> numbers{result.bounded_speed, result.planned_speed, result.next_speed,
        result.next_position, result.held_position};
    for (std::size_t i = 0; i < names.size(); ++i) {
        Value value;
        if (node.create_double(env, numbers[i], &value) != ok || node.set_named_property(env, output, names[i], value) != ok) {
            return nullptr;
        }
    }
    const std::array<const char*, 4> flag_names{"safetyBrake", "restHeld", "overrun", "gapIntrusion"};
    const std::array<bool, 4> flags{result.safety_brake, result.rest_held, result.overrun, result.gap_intrusion};
    for (std::size_t i = 0; i < flag_names.size(); ++i) {
        Value flag;
        if (node.get_boolean(env, flags[i], &flag) != ok || node.set_named_property(env, output, flag_names[i], flag) != ok) return nullptr;
    }
    return output;
}

Value JUNCTION_CALL advance_rollover_body(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 6> args{};
    std::array<double, 2> values{};
    if (!read_arguments(env, callback, args, "advanceRolloverBody requires state, settings, substeps, dt and report") ||
        !read_numbers(env, args.data() + 2, values, "Rollover substeps and dt must be numeric")) return nullptr;
    DoubleArray state, settings, report;
    if (!read_double_array(env, args[0], state) || !read_double_array(env, args[1], settings) ||
        !read_double_array(env, args[4], report) || state.length != junction::rollover_state_size ||
        settings.length != junction::rollover_settings_size || report.length != junction::rollover_result_size ||
        !independent_arrays(env, state, settings) || !independent_arrays(env, state, report) ||
        !independent_arrays(env, settings, report) || !valid_count(values[0], 9007199254740991ULL) || values[0] < 1 ||
        !std::isfinite(values[1]) || values[1] <= 0) {
        node.throw_type_error(env, nullptr, "Rollover dynamics require separate arrays and positive time");
        return nullptr;
    }
    double orientation_square = 0;
    for (std::size_t i = 0; i < state.length; ++i) {
        if (!std::isfinite(state.data[i])) {
            node.throw_type_error(env, nullptr, "Rollover state must be finite");
            return nullptr;
        }
        if (i >= 3 && i < 7) orientation_square += state.data[i] * state.data[i];
    }
    for (std::size_t i = 0; i < settings.length; ++i) {
        if (!std::isfinite(settings.data[i]) || (i < 7 && settings.data[i] <= 0)) {
            node.throw_type_error(env, nullptr, "Rollover body parameters must be finite with positive inertia and dimensions");
            return nullptr;
        }
    }
    if (std::abs(orientation_square - 1.0) > 1e-6 || settings.data[8] < 0 || settings.data[9] < 0 || settings.data[9] > 1) {
        node.throw_type_error(env, nullptr, "Invalid rollover orientation, friction or restitution");
        return nullptr;
    }
    junction::advance_rollover_body(state.data, settings.data, static_cast<std::size_t>(values[0]), values[1], report.data);
    return args[0];
}

void JUNCTION_CALL finalize_road_index(Env, void* data, void*) noexcept {
    delete static_cast<junction::RoadOccupancyIndex*>(data);
}

Value JUNCTION_CALL create_road_index(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 1> args{};
    if (!read_arguments(env, callback, args, "createRoadOccupancyIndex takes no arguments")) return nullptr;
    try {
        auto index = std::make_unique<junction::RoadOccupancyIndex>();
        Value handle;
        if (node.create_object(env, &handle) != ok || node.type_tag_object(env, handle, &road_index_tag) != ok ||
            node.wrap(env, handle, index.get(), finalize_road_index, nullptr, nullptr) != ok) return nullptr;
        index.release();
        return handle;
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to allocate road occupancy index");
        return nullptr;
    }
}

junction::RoadOccupancyIndex* read_road_index(Env env, Value value) noexcept {
    const NodeApi& node = api();
    bool correct_type;
    void* data;
    if (node.check_object_type_tag(env, value, &road_index_tag, &correct_type) == ok && correct_type &&
        node.unwrap(env, value, &data) == ok && data) return static_cast<junction::RoadOccupancyIndex*>(data);
    node.throw_type_error(env, nullptr, "Expected a Junction road occupancy index");
    return nullptr;
}

void JUNCTION_CALL finalize_physics_world(Env, void* data, void*) noexcept {
    delete static_cast<junction::PhysicsWorld*>(data);
}

Value JUNCTION_CALL create_physics_world(Env env, CallbackInfo callback) noexcept {
    const auto& node = api();
    std::array<Value, 1> args{};
    if (!read_arguments(env, callback, args, "createPhysicsWorld takes no arguments")) return nullptr;
    try {
        auto world = std::make_unique<junction::PhysicsWorld>();
        Value handle;
        if (node.create_object(env, &handle) != ok || node.type_tag_object(env, handle, &physics_world_tag) != ok ||
            node.wrap(env, handle, world.get(), finalize_physics_world, nullptr, nullptr) != ok) return nullptr;
        world.release();
        return handle;
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to allocate physics world");
        return nullptr;
    }
}

template <std::size_t Size>
junction::PhysicsWorld* read_physics_world(Env env, CallbackInfo callback, std::array<Value, Size>& args) noexcept {
    if (!read_arguments(env, callback, args, "Invalid physics world arguments")) return nullptr;
    const auto& node = api();
    bool tagged;
    void* data;
    if (node.check_object_type_tag(env, args[0], &physics_world_tag, &tagged) == ok && tagged &&
        node.unwrap(env, args[0], &data) == ok && data) return static_cast<junction::PhysicsWorld*>(data);
    node.throw_type_error(env, nullptr, "Expected a Junction physics world");
    return nullptr;
}

Value JUNCTION_CALL set_physics_body_ids(Env env, CallbackInfo callback) noexcept {
    const auto& node = api();
    std::array<Value, 3> args{};
    auto* world = read_physics_world(env, callback, args);
    if (!world) return nullptr;
    try {
        std::uint32_t size;
        if (node.get_array_length(env, args[1], &size) == ok) {
            std::vector<std::u16string> ids;
            ids.reserve(size);
            for (std::uint32_t i = 0; i < size; ++i) {
                Value id;
                std::size_t length;
                if (node.get_element(env, args[1], i, &id) != ok ||
                    node.get_value_string_utf16(env, id, nullptr, 0, &length) != ok) break;
                std::u16string text(length + 1, u'\0');
                if (node.get_value_string_utf16(env, id, text.data(), text.size(), &length) != ok) break;
                text.resize(length);
                ids.push_back(std::move(text));
            }
            if (ids.size() == size) {
                world->set_ids(ids);
                return args[0];
            }
        }
        node.throw_type_error(env, nullptr, "Physics body IDs must be an array of strings");
    } catch (const std::exception& error) {
        node.throw_error(env, nullptr, error.what());
    }
    return nullptr;
}

Value copy_doubles(Env env, const std::vector<double>& rows) {
    const auto size = rows.size() * sizeof(double);
    Value buffer, result;
    void* memory;
    const auto& node = api();
    if (node.create_arraybuffer(env, size, &memory, &buffer) != ok) return nullptr;
    if (size) std::memcpy(memory, rows.data(), size);
    return node.create_typedarray(env, float64_array, rows.size(), buffer, 0, &result) == ok ? result : nullptr;
}

Value JUNCTION_CALL set_physics_effect_kind(Env env, CallbackInfo callback) noexcept {
    std::array<Value, 4> args{};
    auto* world = read_physics_world(env, callback, args);
    if (!world) return nullptr;
    std::array<double, 2> data{};
    if (!read_numbers(env, args.data() + 1, data, "Expected physics body index and effect kind")) return nullptr;
    if (!world->size() || !valid_count(data[0], world->size() - 1) || !valid_count(data[1] + 2, 9)) {
        api().throw_type_error(env, nullptr, "Invalid physics body effect");
        return nullptr;
    }
    const auto index = static_cast<std::size_t>(data[0]);
    if (data[1] == -2) world->clear_effects(index);
    else world->set_effect_kind(index, static_cast<int>(data[1]));
    return args[0];
}

Value JUNCTION_CALL start_pedestrian_impact(Env env, CallbackInfo callback) noexcept {
    std::array<Value, 3> args{};
    auto* world = read_physics_world(env, callback, args);
    if (!world) return nullptr;
    DoubleArray input;
    constexpr std::size_t fields = 18;
    if (!read_double_array(env, args[1], input) || input.length < fields || (input.length - fields) % 2 ||
        !std::all_of(input.data, input.data + input.length, [](double x) { return std::isfinite(x); }) ||
        !valid_count(input.data[16], 1) || !valid_count(input.data[17], 4) || input.data[14] <= 0 || input.data[13] <= 0) {
        api().throw_type_error(env, nullptr, "Invalid pedestrian impact configuration");
        return nullptr;
    }
    try {
        const auto* v = input.data;
        junction::RagdollSpec spec;
        spec.front = {v[0], v[1]};
        spec.heading = v[2]; spec.speed = v[3]; spec.brake = v[4]; spec.brake_delay = v[5]; spec.width = v[6];
        spec.origin = {v[7], v[8], 0};
        spec.walk = {v[9], v[10], 0};
        spec.ground_mu = v[11]; spec.vehicle_mu = v[12]; spec.height = v[13]; spec.mass = v[14]; spec.ground_z = v[15];
        spec.side_on = v[16] == 0;
        if (input.length == fields) spec.profile = junction::ragdoll_front(static_cast<unsigned>(v[17]));
        else {
            if (input.length < fields + 10) {
                api().throw_type_error(env, nullptr, "A front profile needs at least five points");
                return nullptr;
            }
            for (std::size_t i = fields; i < input.length; i += 2) spec.profile.push_back({v[i], v[i + 1]});
        }
        world->start_pedestrian_impact(std::move(spec));
        return copy_doubles(env, world->advance_pedestrian_impact(0, false, nullptr));
    } catch (const std::exception& error) {
        api().throw_error(env, nullptr, error.what());
        return nullptr;
    }
}

Value JUNCTION_CALL advance_pedestrian_impact(Env env, CallbackInfo callback) noexcept {
    std::array<Value, 5> args{};
    auto* world = read_physics_world(env, callback, args);
    if (!world) return nullptr;
    std::array<double, 2> values{};
    DoubleArray points;
    if (!read_numbers(env, args.data() + 1, values, "Expected pedestrian impact time and run flag") ||
        !std::isfinite(values[0]) ||
        !read_double_array(env, args[3], points) || points.length != 30) {
        api().throw_type_error(env, nullptr, "Invalid pedestrian impact step");
        return nullptr;
    }
    try {
        return copy_doubles(env, world->advance_pedestrian_impact(values[0], values[1] != 0, points.data));
    } catch (const std::exception& error) {
        api().throw_error(env, nullptr, error.what());
        return nullptr;
    }
}

template <bool Riders>
Value JUNCTION_CALL read_physics_people(Env env, CallbackInfo callback) noexcept {
    std::array<Value, 2> args{};
    auto* world = read_physics_world(env, callback, args);
    if (!world) return nullptr;
    try {
        return copy_doubles(env, Riders ? world->riders() : world->ragdolls());
    } catch (const std::exception& error) {
        api().throw_error(env, nullptr, error.what());
        return nullptr;
    }
}

Value JUNCTION_CALL set_physics_body_shape(Env env, CallbackInfo callback) noexcept {
    const auto& node = api();
    std::array<Value, 4> args{};
    auto* world = read_physics_world(env, callback, args);
    if (!world) return nullptr;
    double index;
    DoubleArray data;
    if (node.get_value_double(env, args[1], &index) != ok || !world->size() || !valid_count(index, world->size() - 1) ||
        !read_double_array(env, args[2], data)) {
        node.throw_type_error(env, nullptr, "Expected a physics body index and shape data");
        return nullptr;
    }
    try {
        junction::SweepShape shape;
        std::size_t at = 0;
        while (at + 2 <= data.length) {
            const double vertices = data.data[at++], seams = data.data[at++];
            if (!valid_count(vertices, (data.length - at) / 2) || vertices < 3) {
                node.throw_type_error(env, nullptr, "Incomplete physics body vertices");
                return nullptr;
            }
            junction::SweepPiece piece;
            const auto count = static_cast<std::size_t>(vertices) * 2;
            piece.vertices.assign(data.data + at, data.data + at + count);
            at += count;
            if (!valid_count(seams, (data.length - at) / 2)) {
                node.throw_type_error(env, nullptr, "Incomplete physics body seams");
                return nullptr;
            }
            for (std::size_t i = 0; i < static_cast<std::size_t>(seams); ++i) {
                piece.seams.push_back({data.data[at], data.data[at + 1]});
                at += 2;
            }
            shape.push_back(std::move(piece));
        }
        if (at != data.length) {
            node.throw_type_error(env, nullptr, "Incomplete physics body shape");
            return nullptr;
        }
        world->set_shape(static_cast<std::size_t>(index), std::move(shape));
        return args[0];
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to set physics body shape");
        return nullptr;
    }
}

template <bool Write>
Value JUNCTION_CALL transfer_physics_bodies(Env env, CallbackInfo callback) noexcept {
    std::array<Value, 3> args{};
    auto* world = read_physics_world(env, callback, args);
    if (!world) return nullptr;
    DoubleArray states;
    if (!read_double_array(env, args[1], states) || states.length / junction::physics_body_stride < world->size()) {
        api().throw_type_error(env, nullptr, "Expected physics body state rows");
        return nullptr;
    }
    if constexpr (Write) world->sync(states.data);
    else world->read(states.data);
    return args[0];
}

Value JUNCTION_CALL begin_physics_step(Env env, CallbackInfo callback) noexcept {
    const auto& node = api();
    std::array<Value, 7> args{};
    auto* world = read_physics_world(env, callback, args);
    if (!world) return nullptr;
    std::array<double, 3> values{};
    DoubleArray overrides, config;
    constexpr auto stride = junction::physics_material_stride;
    if (!read_numbers(env, args.data() + 1, values, "Expected numeric physics material and accounting settings")) return nullptr;
    if (!read_double_array(env, args[4], overrides) || overrides.length % stride != 0 ||
        !read_double_array(env, args[5], config) || config.length != 6) {
        node.throw_type_error(env, nullptr, "Expected physics material override rows");
        return nullptr;
    }
    for (std::size_t i = 0; i < overrides.length; i += stride) {
        if (!world->size() || !valid_count(overrides.data[i], world->size() - 1) ||
            !valid_count(overrides.data[i + 1], world->size() - 1)) {
            node.throw_type_error(env, nullptr, "Invalid body index in material override");
            return nullptr;
        }
    }
    try {
        world->begin_step(values[0], values[1], values[2] != 0, overrides.data, overrides.length / stride, config.data);
        return args[0];
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to set physics materials");
        return nullptr;
    }
}

template <bool Write>
Value JUNCTION_CALL transfer_physics_vehicles(Env env, CallbackInfo callback) noexcept {
    std::array<Value, 3> args{};
    auto* world = read_physics_world(env, callback, args);
    if (!world) return nullptr;
    DoubleArray states;
    constexpr auto stride = Write ? junction::vehicle_input_stride : junction::vehicle_output_stride;
    if (!read_double_array(env, args[1], states) || states.length / stride < world->size()) {
        api().throw_type_error(env, nullptr, "Expected physics vehicle state rows");
        return nullptr;
    }
    try {
        if constexpr (Write) world->sync_vehicles(states.data);
        else world->read_vehicles(states.data);
        return args[0];
    } catch (...) {
        api().throw_error(env, nullptr, "Unable to sync physics vehicles");
        return nullptr;
    }
}

Value JUNCTION_CALL set_physics_vehicle_faults(Env env, CallbackInfo callback) noexcept {
    std::array<Value, 4> args{};
    auto* world = read_physics_world(env, callback, args);
    if (!world) return nullptr;
    double index;
    DoubleArray faults;
    const auto& node = api();
    const auto stride = junction::world_fault_stride;
    if (node.get_value_double(env, args[1], &index) != ok || !world->size() ||
        !valid_count(index, world->size() - 1) || !read_double_array(env, args[2], faults) || faults.length % stride) {
        node.throw_type_error(env, nullptr, "Expected physics vehicle fault rows");
        return nullptr;
    }
    try {
        if (world->set_vehicle_faults(static_cast<std::size_t>(index), faults.data, faults.length / stride)) return args[0];
        node.throw_type_error(env, nullptr, "Physics body has no vehicle state");
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to set physics vehicle faults");
    }
    return nullptr;
}

Value JUNCTION_CALL step_physics_vehicle(Env env, CallbackInfo callback) noexcept {
    std::array<Value, 5> args{};
    auto* world = read_physics_world(env, callback, args);
    if (!world) return nullptr;
    std::array<double, 3> values{};
    if (!read_numbers(env, args.data() + 1, values, "Expected vehicle step time and pose flag")) return nullptr;
    if (!std::isfinite(values[0]) || !std::isfinite(values[1])) {
        api().throw_type_error(env, nullptr, "Expected finite vehicle step time");
        return nullptr;
    }
    if (world->step_vehicle(values[0], values[1], values[2] != 0)) return args[0];
    api().throw_type_error(env, nullptr, "Expected a single vehicle body");
    return nullptr;
}

Value JUNCTION_CALL set_physics_damage(Env env, CallbackInfo callback) noexcept {
    std::array<Value, 4> args{};
    auto* world = read_physics_world(env, callback, args);
    if (!world) return nullptr;
    double index;
    DoubleArray data;
    const auto& node = api();
    if (node.get_value_double(env, args[1], &index) != ok || !world->size() ||
        !valid_count(index, world->size() - 1) || !read_double_array(env, args[2], data) ||
        data.length < junction::physics_damage_input) {
        node.throw_type_error(env, nullptr, "Expected physics damage state");
        return nullptr;
    }
    try {
        world->set_damage(static_cast<std::size_t>(index), data.data, data.length);
        return args[0];
    } catch (const std::exception& error) {
        node.throw_error(env, nullptr, error.what());
        return nullptr;
    }
}

template <bool Damage>
Value JUNCTION_CALL read_physics_step(Env env, CallbackInfo callback) noexcept {
    std::array<Value, Damage ? 2 : 5> args{};
    auto* world = read_physics_world(env, callback, args);
    if (!world) return nullptr;
    const auto& node = api();
    std::array<double, 3> values{};
    if constexpr (!Damage) {
        if (!read_numbers(env, args.data() + 1, values, "Expected physics step time and tyres flag")) return nullptr;
        if (!std::isfinite(values[0]) || !std::isfinite(values[1])) {
            node.throw_type_error(env, nullptr, "Expected finite physics step time");
            return nullptr;
        }
        if (values[1] <= 0 || !valid_count(std::floor(std::max(0.0, values[0] / values[1]) + 0.5),
            std::numeric_limits<std::uint32_t>::max())) {
            node.throw_type_error(env, nullptr, "Invalid physics substep count");
            return nullptr;
        }
    }
    try {
        const auto& rows = Damage ? world->damage_changes() : world->step_world(values[0], values[1], values[2] != 0);
        const auto size = rows.size() * sizeof(double);
        Value buffer, result;
        void* memory;
        if (node.create_arraybuffer(env, size, &memory, &buffer) != ok) return nullptr;
        if (size) std::memcpy(memory, rows.data(), size);
        if (node.create_typedarray(env, float64_array, rows.size(), buffer, 0, &result) == ok) return result;
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to advance physics world");
    }
    return nullptr;
}

bool valid_segment(double key) noexcept {
    constexpr double safe_integer = 9007199254740991.0;
    return key <= safe_integer && valid_count(key, std::numeric_limits<std::size_t>::max());
}

Value JUNCTION_CALL reset_road_index(Env env, CallbackInfo callback) noexcept {
    std::array<Value, 2> args{};
    if (!read_arguments(env, callback, args, "resetRoadOccupancyIndex requires a road occupancy index")) return nullptr;
    auto* index = read_road_index(env, args[0]);
    if (!index) return nullptr;
    index->reset();
    return args[0];
}

Value JUNCTION_CALL reserve_road(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 3> args{};
    if (!read_arguments(env, callback, args, "reserveRoadIntervals requires a road occupancy index and Float64Array")) return nullptr;
    auto* index = read_road_index(env, args[0]);
    if (!index) return nullptr;

    DoubleArray intervals;
    constexpr auto stride = junction::road_interval_stride;
    if (!read_double_array(env, args[1], intervals) || intervals.length % stride != 0) {
        node.throw_type_error(env, nullptr, "reserveRoadIntervals requires a Float64Array containing complete interval rows");
        return nullptr;
    }
    for (std::size_t row = 0; row < intervals.length; row += stride) {
        if (valid_segment(intervals.data[row]) && valid_segment(intervals.data[row + 1])) continue;
        node.throw_type_error(env, nullptr, "Road segment and owner keys must be nonnegative safe integers");
        return nullptr;
    }
    try {
        index->reserve(intervals.data, intervals.length / stride);
        return args[0];
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to reserve road intervals");
        return nullptr;
    }
}

Value JUNCTION_CALL nearest_road(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 12> args{};
    std::array<double, 10> values{};
    if (!read_arguments(env, callback, args, "nearestRoadInterval requires a road occupancy index and ten numeric arguments") ||
        !read_numbers(env, args.data() + 1, values, "nearestRoadInterval arguments must be numeric")) return nullptr;
    auto* index = read_road_index(env, args[0]);
    if (!index) return nullptr;
    if (!valid_segment(values[0])) {
        node.throw_type_error(env, nullptr, "Road segment keys must be nonnegative safe integers");
        return nullptr;
    }
    const auto nearest = index->nearest(static_cast<std::size_t>(values[0]),
        {values[1], values[2], values[3], values[4], values[5], values[6], values[7], values[8], values[9]});
    Value result;
    return node.create_double(env, static_cast<double>(nearest), &result) == ok ? result : nullptr;
}

Value JUNCTION_CALL road_admission(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 12> args{};
    std::array<double, 10> values{};
    if (!read_arguments(env, callback, args, "roadAdmissionBlocked requires a road occupancy index and ten numeric arguments") ||
        !read_numbers(env, args.data() + 1, values, "roadAdmissionBlocked arguments must be numeric")) return nullptr;
    auto* index = read_road_index(env, args[0]);
    if (!index) return nullptr;
    if (!valid_segment(values[0])) {
        node.throw_type_error(env, nullptr, "Road segment keys must be nonnegative safe integers");
        return nullptr;
    }
    const bool blocked = index->admission_blocked(static_cast<std::size_t>(values[0]),
        {values[1], values[2], values[3], values[4], values[5], values[6], values[7], values[8], values[9]});
    Value result;
    return node.get_boolean(env, blocked, &result) == ok ? result : nullptr;
}

bool read_road_sections(Env env, Value array, Value requested_count, DoubleArray& sections, std::size_t& count) noexcept {
    const NodeApi& node = api();
    constexpr auto stride = junction::road_query_stride;
    double size;
    if (!read_double_array(env, array, sections) || node.get_value_double(env, requested_count, &size) != ok ||
        !valid_count(size, sections.length / stride)) {
        node.throw_type_error(env, nullptr, "Road route query requires a Float64Array and valid section count");
        return false;
    }
    count = static_cast<std::size_t>(size);
    for (std::size_t i = 0; i < count; ++i) {
        if (valid_segment(sections.data[i * stride])) continue;
        node.throw_type_error(env, nullptr, "Road segment keys must be nonnegative safe integers");
        return false;
    }
    return true;
}

Value JUNCTION_CALL advance_centered_road_batch(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 18> args{};
    std::array<double, 2> numbers{};
    if (!read_arguments(env, callback, args, "advanceCenteredRoadBatch requires road, job, gate, ownership and output packets") ||
        !read_numbers(env, args.data() + 13, numbers, "Road batch step and tolerance must be numeric")) return nullptr;
    auto* index = read_road_index(env, args[0]);
    if (!index) return nullptr;
    DoubleArray parts, jobs, leaders, receiving, gates, owners, conflicts, reservations, paths, path_states,
        merges, merge_states, results, sweeps;
    constexpr auto part_stride = junction::centered_part_stride;
    constexpr auto job_stride = junction::centered_job_stride;
    constexpr auto gate_stride = junction::centered_gate_stride;
    constexpr auto owner_stride = junction::centered_owner_stride;
    constexpr auto conflict_stride = junction::centered_conflict_stride;
    constexpr auto reservation_stride = junction::centered_reservation_stride;
    constexpr auto path_stride = junction::centered_path_stride;
    constexpr auto state_stride = junction::centered_path_state_stride;
    constexpr auto merge_stride = junction::centered_merge_stride;
    constexpr auto merge_state_stride = junction::centered_merge_state_stride;
    if (!read_double_array(env, args[1], parts) || !read_double_array(env, args[2], jobs) ||
        !read_double_array(env, args[3], leaders) || !read_double_array(env, args[4], receiving) ||
        !read_double_array(env, args[5], gates) || !read_double_array(env, args[6], owners) ||
        !read_double_array(env, args[7], conflicts) || !read_double_array(env, args[8], reservations) ||
        !read_double_array(env, args[9], paths) || !read_double_array(env, args[10], path_states) ||
        !read_double_array(env, args[11], merges) || !read_double_array(env, args[12], merge_states) ||
        !read_double_array(env, args[15], results) || !read_double_array(env, args[16], sweeps) ||
        parts.length % part_stride != 0 || jobs.length % job_stride != 0 || gates.length % gate_stride != 0 ||
        owners.length % owner_stride != 0 || conflicts.length % conflict_stride != 0 ||
        reservations.length % reservation_stride != 0 || paths.length % path_stride != 0 || path_states.length % state_stride != 0 ||
        merges.length % merge_stride != 0 || merge_states.length % merge_state_stride != 0 ||
        leaders.length % 2 != 0 || jobs.length / job_stride > results.length / junction::centered_result_stride ||
        !std::isfinite(numbers[0]) || numbers[0] <= 0 || !std::isfinite(numbers[1]) || numbers[1] < 0) {
        node.throw_type_error(env, nullptr, "Invalid centered road batch packet");
        return nullptr;
    }
    const std::array<DoubleArray, 5> writable{receiving, path_states, merge_states, results, sweeps};
    for (std::size_t field = 0; field < writable.size(); ++field) {
        for (const auto& input : {parts, jobs, leaders, gates, owners, conflicts, reservations, paths, merges}) {
            if (independent_arrays(env, input, writable[field])) continue;
            node.throw_type_error(env, nullptr, "Centered road batch requires independent outputs");
            return nullptr;
        }
        for (std::size_t other = 0; other < field; ++other) {
            if (independent_arrays(env, writable[other], writable[field])) continue;
            node.throw_type_error(env, nullptr, "Centered road batch requires independent outputs");
            return nullptr;
        }
    }
    const auto leader_rows = leaders.length / 2;
    for (std::size_t offset = 0; offset < parts.length; offset += part_stride) {
        const double* row = parts.data + offset;
        if (valid_segment(row[0]) && valid_count(row[3], leader_rows) &&
            valid_count(row[4], leader_rows - static_cast<std::size_t>(row[3])) &&
            (std::isnan(row[5]) || (std::isfinite(row[5]) && row[5] >= 0)) &&
            (row[6] == std::numeric_limits<double>::infinity() || valid_segment(row[6]))) continue;  // ABI 3: VisibleLimit, a count or +infinity
        node.throw_type_error(env, nullptr, "Invalid centered road segment, leader range or visible limit");
        return nullptr;
    }
    const auto part_rows = parts.length / part_stride;
    const auto gate_rows = gates.length / gate_stride;
    const auto conflict_rows = conflicts.length / conflict_stride;
    const auto reservation_rows = reservations.length / reservation_stride;
    const auto path_rows = paths.length / path_stride;
    const auto path_count = path_states.length / state_stride;
    const auto merge_rows = merges.length / merge_stride;
    const auto merge_count = merge_states.length / merge_state_stride;
    auto remaining = sweeps.length / junction::centered_sweep_stride;
    for (std::size_t group = 0; group < receiving.length; ++group) {
        if (valid_segment(receiving.data[group])) continue;
        node.throw_type_error(env, nullptr, "Receiving slots must be nonnegative safe integers");
        return nullptr;
    }
    for (std::size_t offset = 0; offset < owners.length; offset += owner_stride) {
        const double* row = owners.data + offset;
        if (valid_segment(row[0]) && valid_segment(row[1]) &&
            (std::isfinite(row[2]) || row[2] == -std::numeric_limits<double>::infinity()) &&
            (row[3] == -1 || (std::isfinite(row[3]) && row[3] >= 0)) &&
            (row[4] == -1 || (std::isfinite(row[4]) && row[4] >= 0 && row[3] >= 0))) continue;
        node.throw_type_error(env, nullptr, "Invalid centered road movement owner");
        return nullptr;
    }
    for (std::size_t offset = 0; offset < conflicts.length; offset += conflict_stride) {
        if (valid_segment(conflicts.data[offset]) && conflicts.data[offset + 1] >= 0) continue;
        node.throw_type_error(env, nullptr, "Invalid centered road conflict movement");
        return nullptr;
    }
    for (std::size_t offset = 0; offset < gates.length; offset += gate_stride) {
        const double* row = gates.data + offset;
        const auto valid_distance = [](double value) { return std::isfinite(value) && value >= 0; };
        if (valid_distance(row[0]) && valid_distance(row[1]) && row[1] >= row[0] && valid_distance(row[2]) && valid_distance(row[3]) &&
            valid_segment(row[4]) && valid_count(row[5], conflict_rows) &&
            valid_count(row[6], conflict_rows - static_cast<std::size_t>(row[5])) &&
            (row[7] == -1 || valid_distance(row[7])) && (row[8] == 0 || (row[8] == 1 && row[7] >= 0)) &&
            (row[9] == 0 || row[9] == 1)) continue;
        node.throw_type_error(env, nullptr, "Invalid centered road gate geometry or conflict range");
        return nullptr;
    }
    for (std::size_t offset = 0; offset < reservations.length; offset += reservation_stride) {
        const double* row = reservations.data + offset;
        if (std::isfinite(row[0]) && row[0] >= 0 && std::isfinite(row[1]) && std::isfinite(row[2]) &&
            row[0] <= row[2] && row[2] <= row[1] && (row[3] == -1 || valid_segment(row[3])) &&
            (row[4] == 0 || (row[4] == 1 && row[3] >= 0))) continue;
        node.throw_type_error(env, nullptr, "Invalid centered road movement reservation");
        return nullptr;
    }
    for (std::size_t state = 0; state < path_states.length; ++state) {
        const double side = path_states.data[state];
        if (side == -1 || valid_count(side, 1)) continue;
        node.throw_type_error(env, nullptr, "Invalid centered road path state");
        return nullptr;
    }
    for (std::size_t offset = 0; offset < paths.length; offset += path_stride) {
        const double* row = paths.data + offset;
        if (path_count && valid_count(row[0], path_count - 1) && valid_count(row[1], 1) && row[2] >= 0 &&
            std::isfinite(row[3]) && row[3] > row[2] && valid_count(row[4], 1)) continue;
        node.throw_type_error(env, nullptr, "Invalid centered road path interval");
        return nullptr;
    }
    const auto valid_optional_key = [](double key) { return key == -1 || valid_segment(key); };
    for (std::size_t offset = 0; offset < merge_states.length; offset += merge_state_stride) {
        const double* row = merge_states.data + offset;
        if (valid_optional_key(row[0]) && valid_optional_key(row[1]) && valid_count(row[2], 1)) continue;
        node.throw_type_error(env, nullptr, "Invalid centered road merge state");
        return nullptr;
    }
    for (std::size_t offset = 0; offset < merges.length; offset += merge_stride) {
        const double* row = merges.data + offset;
        if (merge_count && valid_count(row[0], merge_count - 1) && row[1] >= 0 &&
            std::isfinite(row[2]) && row[2] > row[1] && valid_optional_key(row[3]) && valid_count(row[4], 1) && valid_count(row[6], 2) &&
            (row[7] == -1 || (std::isfinite(row[7]) && row[7] >= 0))) continue;
        node.throw_type_error(env, nullptr, "Invalid centered road merge interval");
        return nullptr;
    }
    for (std::size_t offset = 0; offset < jobs.length; offset += job_stride) {
        const double start = jobs.data[offset], count = jobs.data[offset + 1];
        const double key = jobs.data[offset + 12], gate_gap = jobs.data[offset + 13];
        const double gate_start = jobs.data[offset + 14], gate_count = jobs.data[offset + 15];
        const bool valid_key = key == -1 || (receiving.length && valid_count(key, receiving.length - 1));
        const bool valid_gates = valid_count(gate_start, gate_rows) &&
            valid_count(gate_count, gate_rows - static_cast<std::size_t>(gate_start));
        const double reserve_start = jobs.data[offset + 16], reserve_count = jobs.data[offset + 17];
        const double reserved_length = jobs.data[offset + 18];
        const bool valid_reservations = valid_count(reserve_start, reservation_rows) &&
            valid_count(reserve_count, reservation_rows - static_cast<std::size_t>(reserve_start)) &&
            std::isfinite(reserved_length) && reserved_length >= 0;
        const double path_start = jobs.data[offset + 19], route_paths = jobs.data[offset + 20];
        const bool valid_paths = valid_count(path_start, path_rows) &&
            valid_count(route_paths, path_rows - static_cast<std::size_t>(path_start));
        const double merge_start = jobs.data[offset + 21], route_merges = jobs.data[offset + 22];
        const bool valid_merges = valid_count(merge_start, merge_rows) &&
            valid_count(route_merges, merge_rows - static_cast<std::size_t>(merge_start)) && jobs.data[offset + 23] >= 0;
        const double half_width = jobs.data[offset + 24];
        const double failure_stop_front = jobs.data[offset + 26];
        if (!valid_count(start, part_rows) || count <= 0 || !valid_count(count, part_rows - static_cast<std::size_t>(start)) ||
            !valid_count(count, remaining) || !valid_key || !(gate_gap >= 0) || !valid_gates || !valid_reservations || !valid_paths ||
            !valid_merges || !std::isfinite(half_width) || half_width < 0 || !(failure_stop_front >= 0) ||
            !valid_count(jobs.data[offset + 27], 1) || !valid_count(jobs.data[offset + 29], 1) || std::isnan(jobs.data[offset + 30]) ||
            !(jobs.data[offset + 31] >= 0) || !std::isfinite(jobs.data[offset + 31]) || !valid_count(jobs.data[offset + 32], 1)) {  // ABI 3: Member 0 or 1
            node.throw_type_error(env, nullptr, "Invalid centered road job range, receiving group, gate distance or sweep capacity");
            return nullptr;
        }
        remaining -= static_cast<std::size_t>(count);
    }
    try {
        index->advance_centered_batch(parts.data, jobs.data, jobs.length / job_stride, leaders.data, receiving.data, gates.data,
            owners.data, owners.length / owner_stride, conflicts.data, reservations.data, paths.data, path_states.data,
            merges.data, merge_states.data, numbers[0], numbers[1], results.data, sweeps.data);
        return args[15];
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to advance centered road batch");
        return nullptr;
    }
}

Value JUNCTION_CALL nearest_road_route(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 9> args{};
    std::array<double, 4> values{};
    if (!read_arguments(env, callback, args, "nearestRoadRoute requires an index, sections, count, credits and four numeric arguments") ||
        !read_numbers(env, args.data() + 4, values, "Road route arguments must be numeric")) return nullptr;
    const auto* index = read_road_index(env, args[0]);
    if (!index) return nullptr;
    DoubleArray sections, credits;
    std::size_t count;
    if (!read_road_sections(env, args[1], args[2], sections, count)) return nullptr;
    if (!read_double_array(env, args[3], credits)) {
        node.throw_type_error(env, nullptr, "Credited owners must be a Float64Array");
        return nullptr;
    }
    const auto nearest = index->nearest_route(sections.data, count, credits.data, credits.length,
        values[0], values[1], values[2], values[3]);
    Value result, section, interval, room, raw;
    if (node.create_object(env, &result) != ok ||
        node.create_double(env, static_cast<double>(nearest.section_index), &section) != ok ||
        node.create_double(env, static_cast<double>(nearest.interval_index), &interval) != ok ||
        node.create_double(env, nearest.room, &room) != ok ||
        node.create_double(env, nearest.raw, &raw) != ok ||
        node.set_named_property(env, result, "sectionIndex", section) != ok ||
        node.set_named_property(env, result, "intervalIndex", interval) != ok ||
        node.set_named_property(env, result, "room", room) != ok ||
        node.set_named_property(env, result, "raw", raw) != ok) return nullptr;
    return result;
}

Value JUNCTION_CALL road_route_admission(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 8> args{};
    std::array<double, 4> values{};
    if (!read_arguments(env, callback, args, "roadRouteAdmissionBlocked requires an index, sections, count and four numeric arguments") ||
        !read_numbers(env, args.data() + 3, values, "Road route admission arguments must be numeric")) return nullptr;
    const auto* index = read_road_index(env, args[0]);
    if (!index) return nullptr;
    DoubleArray sections;
    std::size_t count;
    if (!read_road_sections(env, args[1], args[2], sections, count)) return nullptr;
    const bool blocked = index->route_admission_blocked(sections.data, count, values[0], values[1], values[2], values[3]);
    Value result;
    return node.get_boolean(env, blocked, &result) == ok ? result : nullptr;
}

Value JUNCTION_CALL select_all_way_heads(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 6> args{};
    std::array<double, 1> numbers{};
    if (!read_arguments(env, callback, args, "selectAllWayHeads requires candidates, groups, identities, tolerance and output") ||
        !read_numbers(env, args.data() + 3, numbers, "Heading tolerance must be numeric")) return nullptr;

    DoubleArray candidates, groups, identities, output;
    constexpr auto stride = junction::all_way_candidate_stride;
    if (!read_double_array(env, args[0], candidates) || !read_double_array(env, args[1], groups) ||
        !read_double_array(env, args[2], identities) || !read_double_array(env, args[4], output) ||
        candidates.length % stride != 0 || output.length < groups.length ||
        !independent_arrays(env, candidates, output) || !independent_arrays(env, groups, output) ||
        !independent_arrays(env, identities, output)) {
        node.throw_type_error(env, nullptr, "selectAllWayHeads requires valid Float64Arrays and separate output");
        return nullptr;
    }
    std::size_t remaining = candidates.length / stride;
    for (std::size_t i = 0; i < groups.length; ++i) {
        const double count = groups.data[i];
        if (count < 1 || !valid_count(count, remaining)) {
            node.throw_type_error(env, nullptr, "All-way groups must contain positive candidate counts");
            return nullptr;
        }
        remaining -= static_cast<std::size_t>(count);
    }
    if (remaining != 0) {
        node.throw_type_error(env, nullptr, "All-way groups must account for every candidate");
        return nullptr;
    }
    for (std::size_t i = 0; i < candidates.length; i += stride) {
        const double tick = candidates.data[i];
        if (!std::isfinite(tick) || tick < 0 || tick != std::floor(tick) ||
            !std::isfinite(candidates.data[i + 1]) || !std::isfinite(candidates.data[i + 2])) {
            node.throw_type_error(env, nullptr, "All-way candidates require a nonnegative integer tick and finite heading");
            return nullptr;
        }
        const double offset = candidates.data[i + 5];
        const double length = candidates.data[i + 6];
        if (valid_count(offset, identities.length) &&
            valid_count(length, identities.length - static_cast<std::size_t>(offset))) continue;
        node.throw_type_error(env, nullptr, "All-way candidate refers to missing identity code units");
        return nullptr;
    }
    junction::select_all_way_heads(candidates.data, groups.data, groups.length, identities.data, numbers[0], output.data);
    return args[4];
}

Value JUNCTION_CALL select_unsignalized_releases(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 6> args{};
    if (!read_arguments(env, callback, args, "selectUnsignalizedReleases requires rows, modes, identities, blockers and output")) return nullptr;

    DoubleArray rows, modes, identities, blockers, output;
    constexpr auto stride = junction::unsignalized_candidate_stride;
    if (!read_double_array(env, args[0], rows) || !read_double_array(env, args[1], modes) ||
        !read_double_array(env, args[2], identities) || !read_double_array(env, args[3], blockers) ||
        !read_double_array(env, args[4], output) || rows.length % stride != 0 || output.length < modes.length ||
        !independent_arrays(env, rows, output) || !independent_arrays(env, modes, output) ||
        !independent_arrays(env, identities, output) || !independent_arrays(env, blockers, output)) {
        node.throw_type_error(env, nullptr, "selectUnsignalizedReleases requires valid Float64Arrays and separate output");
        return nullptr;
    }
    const auto count = rows.length / stride;
    for (std::size_t i = 0; i < modes.length; ++i) {
        if (modes.data[i] == 0 || modes.data[i] == 1) continue;
        node.throw_type_error(env, nullptr, "Unsignalized modes must be 0 or 1");
        return nullptr;
    }
    for (std::size_t i = 0; i < rows.length; i += stride) {
        const double* row = rows.data + i;
        if (modes.length && valid_count(row[0], modes.length - 1) &&
            valid_count(row[6], identities.length) && valid_count(row[7], identities.length - static_cast<std::size_t>(row[6])) &&
            valid_count(row[8], blockers.length) && valid_count(row[9], blockers.length - static_cast<std::size_t>(row[8]))) continue;
        node.throw_type_error(env, nullptr, "Unsignalized row refers to a missing group, identity, or blocker range");
        return nullptr;
    }
    for (std::size_t i = 0; i < blockers.length; ++i) {
        if (blockers.data[i] == -1 || (count && valid_count(blockers.data[i], count - 1))) continue;
        node.throw_type_error(env, nullptr, "Unsignalized blocker must be -1 or a valid row index");
        return nullptr;
    }
    try {
        junction::select_unsignalized_releases(rows.data, count, modes.data, modes.length, identities.data, blockers.data, output.data);
        return args[4];
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to allocate unsignalized release state");
        return nullptr;
    }
}

Value JUNCTION_CALL plan_single_lane_sections(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 4> args{};
    std::array<double, 1> numbers{};
    if (!read_arguments(env, callback, args, "planSingleLaneSections requires rows, a tick and output") ||
        !read_numbers(env, args.data() + 1, numbers, "Single-lane tick must be numeric")) return nullptr;

    DoubleArray rows, output;
    constexpr auto stride = junction::single_lane_input_stride;
    if (!read_double_array(env, args[0], rows) || !read_double_array(env, args[2], output) || rows.length % stride != 0 ||
        rows.length / stride > output.length / junction::single_lane_output_stride || !independent_arrays(env, rows, output)) {
        node.throw_type_error(env, nullptr, "Single-lane planning requires complete Float64Array rows and separate output");
        return nullptr;
    }
    const auto valid_side = [](double value) { return value == -1 || value == 0 || value == 1; };
    for (std::size_t i = 0; i < rows.length; i += stride) {
        const double* row = rows.data + i;
        if (valid_count(row[0], 3) && valid_count(row[1], 3) && valid_count(row[2], 3) && valid_side(row[3]) && valid_side(row[4])) continue;
        node.throw_type_error(env, nullptr, "Single-lane readiness masks and side indices must be valid");
        return nullptr;
    }
    junction::plan_single_lane_sections(rows.data, rows.length / stride, numbers[0], output.data);
    return args[2];
}

Value JUNCTION_CALL plan_zipper_merges(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 5> args{};
    if (!read_arguments(env, callback, args, "planZipperMerges requires observations, group modes, identities and output")) return nullptr;
    DoubleArray observations, groups, identities, output;
    constexpr auto stride = junction::zipper_observation_stride;
    if (!read_double_array(env, args[0], observations) || !read_double_array(env, args[1], groups) ||
        !read_double_array(env, args[2], identities) || !read_double_array(env, args[3], output) ||
        observations.length % stride != 0 || groups.length > output.length / junction::zipper_forecast_stride ||
        !independent_arrays(env, observations, output) || !independent_arrays(env, groups, output) ||
        !independent_arrays(env, identities, output)) {
        node.throw_type_error(env, nullptr, "Zipper merge planning requires complete Float64Array rows and separate output");
        return nullptr;
    }
    for (std::size_t i = 0; i < observations.length; i += stride) {
        const double* row = observations.data + i;
        const bool valid_id = row[1] != 2 || (std::isfinite(row[4]) && valid_count(row[5], identities.length) &&
            valid_count(row[6], identities.length - static_cast<std::size_t>(row[5])));
        if (groups.length && valid_count(row[0], groups.length - 1) && valid_count(row[1], 2) &&
            std::isfinite(row[2]) && row[2] >= 0 && std::isfinite(row[3]) && valid_id) continue;
        node.throw_type_error(env, nullptr, "Invalid zipper merge observation");
        return nullptr;
    }
    junction::plan_zipper_merges(observations.data, observations.length / stride, groups.data, groups.length, identities.data, output.data);
    return args[3];
}

Value JUNCTION_CALL prepare_path_conflict_forecast(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 3> args{};
    std::array<double, 1> numbers{};
    if (!read_arguments(env, callback, args, "preparePathConflictForecast requires candidate rows and a lookahead") ||
        !read_numbers(env, args.data() + 1, numbers, "Path conflict lookahead must be numeric")) return nullptr;
    DoubleArray candidates;
    constexpr auto stride = junction::path_candidate_stride;
    if (!read_double_array(env, args[0], candidates) || candidates.length % stride != 0 ||
        !std::isfinite(numbers[0]) || numbers[0] < 0) {
        node.throw_type_error(env, nullptr, "Path conflict forecast requires complete Float64Array rows and a finite lookahead");
        return nullptr;
    }
    junction::prepare_path_conflict_forecast(candidates.data, candidates.length / stride, numbers[0]);
    return args[0];
}

Value JUNCTION_CALL select_path_conflict_entries(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 4> args{};
    std::array<double, 1> numbers{};
    if (!read_arguments(env, callback, args, "selectPathConflictEntries requires candidate rows, step time and output") ||
        !read_numbers(env, args.data() + 1, numbers, "Path conflict step time must be numeric")) return nullptr;
    DoubleArray candidates, output;
    constexpr auto stride = junction::path_candidate_stride;
    if (!read_double_array(env, args[0], candidates) || !read_double_array(env, args[2], output) ||
        candidates.length % stride != 0 || output.length % junction::path_decision_stride != 0 ||
        !std::isfinite(numbers[0]) || numbers[0] <= 0 || !independent_arrays(env, candidates, output)) {
        node.throw_type_error(env, nullptr, "Path conflict selection requires complete Float64Array rows and separate output");
        return nullptr;
    }
    const auto groups = output.length / junction::path_decision_stride;
    for (std::size_t offset = 0; offset < candidates.length; offset += stride) {
        const double* row = candidates.data + offset;
        if (groups && valid_count(row[0], groups - 1) && valid_count(row[1], 1) && valid_count(row[10], 4)) continue;
        node.throw_type_error(env, nullptr, "Invalid path conflict group, side or candidate status");
        return nullptr;
    }
    junction::select_path_conflict_entries(candidates.data, candidates.length / stride, groups, numbers[0], output.data);
    return args[2];
}

Value JUNCTION_CALL predict_priority_approaches(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 6> args{};
    std::array<double, 2> numbers{};
    if (!read_arguments(env, callback, args, "predictPriorityApproaches requires transitions, vehicles, distance, tolerance and output") ||
        !read_numbers(env, args.data() + 2, numbers, "Priority distance and tolerance must be numeric")) return nullptr;
    DoubleArray transitions, vehicles, output;
    constexpr auto transition_stride = junction::priority_transition_stride;
    constexpr auto vehicle_stride = junction::priority_vehicle_stride;
    constexpr auto output_stride = junction::priority_approach_stride;
    if (!read_double_array(env, args[0], transitions) || !read_double_array(env, args[1], vehicles) ||
        !read_double_array(env, args[4], output) || transitions.length % transition_stride != 0 ||
        vehicles.length % vehicle_stride != 0 || output.length % output_stride != 0 ||
        !std::isfinite(numbers[0]) || !std::isfinite(numbers[1]) || numbers[1] < 0 ||
        !independent_arrays(env, transitions, output) || !independent_arrays(env, vehicles, output)) {
        node.throw_type_error(env, nullptr, "Priority forecast requires complete Float64Array rows and separate output");
        return nullptr;
    }
    const auto transition_count = transitions.length / transition_stride;
    for (std::size_t offset = 0; offset < vehicles.length; offset += vehicle_stride) {
        const double start = vehicles.data[offset], count = vehicles.data[offset + 1];
        if (valid_count(start, transition_count) && valid_count(count, transition_count - static_cast<std::size_t>(start))) continue;
        node.throw_type_error(env, nullptr, "Invalid priority forecast transition range");
        return nullptr;
    }
    const auto rows = junction::predict_priority_approaches(transitions.data, vehicles.data, vehicles.length / vehicle_stride,
        numbers[0], numbers[1], output.data, output.length / output_stride);
    Value result;
    return node.create_double(env, static_cast<double>(rows), &result) == ok ? result : nullptr;
}

Value JUNCTION_CALL choose_motorcycle_filtering(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 8> args{};
    std::array<double, 3> keys{};
    if (!read_arguments(env, callback, args, "chooseMotorcycleFiltering requires an index, keys, labels, settings and output") ||
        !read_numbers(env, args.data() + 1, keys, "Motorcycle filtering keys must be numeric")) return nullptr;
    auto* index = read_road_index(env, args[0]);
    if (!index) return nullptr;
    std::uint32_t labels_size = 0;
    const auto old_size = index->owner_label_count();
    if (node.get_array_length(env, args[4], &labels_size) != ok || !labels_size || old_size > labels_size ||
        !valid_segment(keys[0]) || !valid_count(keys[1], labels_size - 1) ||
        (keys[2] != -1 && !valid_count(keys[2], labels_size - 1))) {
        node.throw_type_error(env, nullptr, "Invalid motorcycle filtering segment, owner or label list");
        return nullptr;
    }
    try {
        if (old_size < labels_size) {
            std::vector<std::u16string> labels;
            labels.reserve(labels_size - old_size);
            for (auto key = static_cast<std::uint32_t>(old_size); key < labels_size; ++key) {
                Value label;
                std::size_t length;
                if (node.get_element(env, args[4], key, &label) != ok ||
                    node.get_value_string_utf16(env, label, nullptr, 0, &length) != ok) {
                    node.throw_type_error(env, nullptr, "Motorcycle filtering owner labels must be strings");
                    return nullptr;
                }
                std::u16string text(length + 1, u'\0');
                if (node.get_value_string_utf16(env, label, text.data(), text.size(), &length) != ok) return nullptr;
                text.resize(length);
                labels.push_back(std::move(text));
            }
            if (index->owner_label_count() != old_size) {
                node.throw_type_error(env, nullptr, "Road index changed while reading filtering labels");
                return nullptr;
            }
            index->append_owner_labels(labels);
        }
        DoubleArray config, output;
        if (!read_double_array(env, args[5], config) || config.length != junction::filtering_config_size ||
            !read_double_array(env, args[6], output) || output.length != junction::filtering_result_size ||
            !independent_arrays(env, config, output)) {
            node.throw_type_error(env, nullptr, "Motorcycle filtering requires complete settings and separate output");
            return nullptr;
        }
        const auto* c = config.data;
        index->choose_motorcycle_filtering(static_cast<std::size_t>(keys[0]), keys[1], keys[2],
            {c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7], c[8], c[9],
                c[10], c[11], c[12], c[13], c[14], c[15], c[16], c[17], c[18]}, output.data);
        return args[6];
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to read motorcycle filtering occupancy");
        return nullptr;
    }
}

template <std::size_t Size>
bool export_method(Env env, Value exports, const char (&name)[Size], Callback callback) noexcept {
    const NodeApi& node = api();
    Value method;
    return node.create_function(env, name, Size - 1, callback, nullptr, &method) == ok &&
        node.set_named_property(env, exports, name, method) == ok;
}

struct RearAxleKinematics {
    junction::world::KinGeometry geometry;
    junction::world::KinPath path;
};

void JUNCTION_CALL finalize_rear_axle(Env, void* data, void*) noexcept {
    delete static_cast<RearAxleKinematics*>(data);
}

template <std::size_t Size>
const RearAxleKinematics* read_rear_axle(Env env, CallbackInfo callback, std::array<Value, Size>& args) noexcept {
    const NodeApi& node = api();
    std::size_t argc = Size;
    Value receiver;
    bool tagged;
    void* data = nullptr;
    if (node.get_cb_info(env, callback, &argc, args.data(), &receiver, nullptr) != ok || argc != Size - 1 ||
        node.check_object_type_tag(env, receiver, &rear_axle_tag, &tagged) != ok || !tagged ||
        node.unwrap(env, receiver, &data) != ok || !data) {
        node.throw_type_error(env, nullptr, "Invalid rear-axle kinematics receiver or argument count");
        return nullptr;
    }
    return static_cast<const RearAxleKinematics*>(data);
}

// State row: axle x, y, yaw, curvature, station, offset, heading error,
// followed by centre station, centre offset, and rear-axle speed.
bool read_kin_state(Env env, Value value, junction::world::KinState& state) noexcept {
    DoubleArray row;
    if (!read_double_array(env, value, row) || row.length != 10 ||
        !std::all_of(row.data, row.data + row.length, [](double v) { return std::isfinite(v); })) {
        api().throw_type_error(env, nullptr, "Expected a finite rear-axle kinematics state row");
        return false;
    }
    const auto* r = row.data;
    state = {r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9]};
    return true;
}

Value kin_values(Env env, std::initializer_list<double> values) noexcept {
    const NodeApi& node = api();
    Value buffer, output;
    void* data = nullptr;
    const std::size_t bytes = values.size() * sizeof(double);
    if (node.create_arraybuffer(env, bytes, &data, &buffer) != ok ||
        node.create_typedarray(env, float64_array, values.size(), buffer, 0, &output) != ok) {
        return nullptr;
    }
    std::memcpy(data, values.begin(), bytes);
    return output;
}

Value kin_state_row(Env env, const junction::world::KinState& state) noexcept {
    return kin_values(env, {state.x, state.y, state.theta, state.kappa, state.s_r, state.e_r, state.theta_e,
        state.s_out, state.d_out, state.v_r});
}

Value JUNCTION_CALL place_rear_axle(Env env, CallbackInfo callback) noexcept {
    std::array<Value, 3> args{};
    const auto* kin = read_rear_axle(env, callback, args);
    std::array<double, 2> values{};
    if (!kin || !read_numbers(env, args.data(), values, "Expected station and offset")) return nullptr;
    const auto [s, d] = values;
    if (!std::isfinite(s) || !std::isfinite(d)) {
        api().throw_type_error(env, nullptr, "Rear-axle station and offset must be finite");
        return nullptr;
    }
    return kin_state_row(env, junction::world::create_kin_state(kin->geometry, kin->path, s, d));
}

Value JUNCTION_CALL step_rear_axle(Env env, CallbackInfo callback) noexcept {
    std::array<Value, 6> args{};
    const auto* kin = read_rear_axle(env, callback, args);
    junction::world::KinState state;
    std::array<double, 4> values{};
    if (!kin || !read_kin_state(env, args[0], state) ||
        !read_numbers(env, args.data() + 1, values, "Expected speed, requested curvature, friction, and step time")) {
        return nullptr;
    }
    const auto [speed, curvature, friction, dt] = values;
    if (!std::isfinite(speed) || !std::isfinite(curvature) || !(friction >= 0) || !std::isfinite(dt) || dt <= 0) {
        api().throw_type_error(env, nullptr, "Invalid rear-axle kinematics step");
        return nullptr;
    }
    return kin_state_row(env, junction::world::kin_step(state, kin->geometry, kin->path, {speed, curvature, dt, friction}));
}

Value JUNCTION_CALL bounds_rear_axle(Env env, CallbackInfo callback) noexcept {
    std::array<Value, 3> args{};
    const auto* kin = read_rear_axle(env, callback, args);
    junction::world::KinState state;
    std::array<double, 1> values{};
    if (!kin || !read_kin_state(env, args[0], state) ||
        !read_numbers(env, args.data() + 1, values, "Expected the initial heading toward the target")) {
        return nullptr;
    }
    const double psi0 = values[0];
    if (!std::isfinite(psi0) || psi0 < 0) {
        api().throw_type_error(env, nullptr, "Rear-axle bound heading must be finite and non-negative");
        return nullptr;
    }
    const auto range = junction::world::outline_range(kin->geometry, state, kin->path);
    const auto trailing = junction::world::trailing_bound(kin->geometry, psi0);
    const auto leading = junction::world::leading_bound_max(kin->geometry);
    return kin_values(env, {range.lo, range.hi, range.s_lo, range.s_hi, trailing.c_max, trailing.psi_star,
        leading.o_max, leading.psi});
}

Value JUNCTION_CALL recover_rear_axle(Env env, CallbackInfo callback) noexcept {
    std::array<Value, 8> args{};
    const auto* kin = read_rear_axle(env, callback, args);
    std::array<double, 7> values{};
    if (!kin || !read_numbers(env, args.data(), values, "Expected the rear-axle recovery state")) return nullptr;
    if (values[4] < 0 || !std::all_of(values.begin(), values.end(), [](double v) { return std::isfinite(v); })) {
        api().throw_type_error(env, nullptr, "Invalid rear-axle recovery state");
        return nullptr;
    }
    const auto [offset, heading, curvature, feed_forward, limit, path_curvature, speed] = values;
    const auto result = junction::world::recovery_landing(
        {offset, heading, curvature, feed_forward, limit, path_curvature, speed}, kin->geometry);
    return kin_values(env, {result.landing, static_cast<double>(result.capped), static_cast<double>(result.pieces)});
}

Value JUNCTION_CALL create_rear_axle(Env env, CallbackInfo callback) noexcept {
    const NodeApi& node = api();
    std::array<Value, 6> args{};
    if (!read_arguments(env, callback, args, "Expected vehicle type, length, width, lateral ratio, and XY path")) {
        return nullptr;
    }
    std::array<double, 3> values{};
    if (!read_numbers(env, args.data() + 1, values, "Expected numeric length, width, and lateral ratio")) return nullptr;
    std::array<char16_t, 32> type{};
    std::size_t length;
    if (node.get_value_string_utf16(env, args[0], type.data(), type.size(), &length) != ok) {
        node.throw_type_error(env, nullptr, "Expected a corridor vehicle type");
        return nullptr;
    }
    DoubleArray points;
    if (!read_double_array(env, args[4], points) || points.length < 4 || points.length % 2 != 0) {
        node.throw_type_error(env, nullptr, "Rear-axle path requires Float64Array XY pairs");
        return nullptr;
    }
    try {
        const auto& profiles = junction::world::corridor_profiles();
        const auto profile = std::find_if(profiles.begin(), profiles.end(), [&](const auto& candidate) {
            return std::equal(candidate.type.begin(), candidate.type.end(), type.data(), type.data() + length);
        });
        const auto geometry = profile == profiles.end() ? std::nullopt :
            junction::world::vehicle_geometry(*profile, values[0], values[1], values[2]);
        if (!geometry) {
            node.throw_type_error(env, nullptr, "Vehicle type lacks rear-axle geometry or its dimensions are invalid");
            return nullptr;
        }
        std::vector<junction::world::KinPoint> path;
        path.reserve(points.length / 2);
        for (std::size_t i = 0; i < points.length; i += 2) path.push_back({points.data[i], points.data[i + 1]});
        auto model = std::make_unique<RearAxleKinematics>(
            RearAxleKinematics{*geometry, junction::world::KinPath(path)});
        Value output;
        if (node.create_object(env, &output) != ok ||
            node.type_tag_object(env, output, &rear_axle_tag) != ok ||
            !export_method(env, output, "place", place_rear_axle) ||
            !export_method(env, output, "step", step_rear_axle) ||
            !export_method(env, output, "bounds", bounds_rear_axle) ||
            !export_method(env, output, "recovery", recover_rear_axle) ||
            node.wrap(env, output, model.get(), finalize_rear_axle, nullptr, nullptr) != ok) {
            return nullptr;
        }
        model.release();
        return output;
    } catch (const std::invalid_argument& error) {
        node.throw_type_error(env, nullptr, error.what());
    } catch (...) {
        node.throw_error(env, nullptr, "Unable to create rear-axle kinematics");
    }
    return nullptr;
}

}  // namespace

extern "C" JUNCTION_EXPORT int JUNCTION_CALL node_api_module_get_api_version_v1() noexcept {
    return 8;
}

extern "C" JUNCTION_EXPORT Value JUNCTION_CALL napi_register_module_v1(Env env, Value exports) noexcept {
    const NodeApi& node = api();
    if (!node.available()) {
        if (node.throw_error) {
            node.throw_error(env, nullptr, "Junction core requires Node-API v8 exports");
        }
        return nullptr;
    }
    Value centered_job_stride, centered_result_stride, centered_owner_stride, regulated_abs_mode, longitudinal_abi, road_route_raw;
    return node.create_double(env, static_cast<double>(junction::longitudinal_advance_abi), &longitudinal_abi) == ok &&
        node.set_named_property(env, exports, "longitudinalAdvanceAbi", longitudinal_abi) == ok &&
        // A4: nearestRoadRoute returns `raw` and the centered batch's body contact room is raw + travel (the layout, and so the ABI, is unchanged)
        node.get_boolean(env, true, &road_route_raw) == ok && node.set_named_property(env, exports, "nearestRoadRouteRaw", road_route_raw) == ok &&
        node.create_double(env, static_cast<double>(junction::centered_job_stride), &centered_job_stride) == ok &&
        node.set_named_property(env, exports, "centeredRoadJobStride", centered_job_stride) == ok &&
        node.create_double(env, static_cast<double>(junction::centered_result_stride), &centered_result_stride) == ok &&
        node.set_named_property(env, exports, "centeredRoadResultStride", centered_result_stride) == ok &&
        node.create_double(env, static_cast<double>(junction::centered_owner_stride), &centered_owner_stride) == ok &&
        node.set_named_property(env, exports, "centeredRoadOwnerStride", centered_owner_stride) == ok &&
        node.create_double(env, junction::regulated_abs_mode, &regulated_abs_mode) == ok &&
        node.set_named_property(env, exports, "regulatedAbsMode", regulated_abs_mode) == ok &&
        export_method(env, exports, "solveLongitudinal", solve) &&
        export_method(env, exports, "advanceLongitudinalVehicle", advance_longitudinal) &&
        export_method(env, exports, "createRearAxleKinematics", create_rear_axle) &&
        export_method(env, exports, "advanceRolloverBody", advance_rollover_body) &&
        export_method(env, exports, "solveContactImpulse", solve_contact) &&
        export_method(env, exports, "sampleCompliantContact", sample_compliant_contact) &&
        export_method(env, exports, "sampleCampbellContact", sample_campbell_contact) &&
        export_method(env, exports, "solveContactGroup", solve_group) &&
        export_method(env, exports, "solveWheelForces", solve_wheels) &&
        export_method(env, exports, "sweepContact", sweep_contact) &&
        export_method(env, exports, "integrateVehicleBody", integrate_body) &&
        export_method(env, exports, "advanceRigidBodies", advance_bodies) &&
        export_method(env, exports, "sampleSuspensionModes", sample_suspension_modes) &&
        export_method(env, exports, "collectCandidatePairs", candidate_pairs) &&
        export_method(env, exports, "projectRouteOccupancy", route_occupancy) &&
        export_method(env, exports, "projectRouteOccupancyBatch", route_occupancy_batch) &&
        export_method(env, exports, "projectRoadsideOccupancy", roadside_occupancy) &&
        export_method(env, exports, "projectPhysicsReturnStations", project_return_stations) &&
        export_method(env, exports, "checkPhysicsReturnGeometry", check_return_geometry) &&
        export_method(env, exports, "hasPhysicsReturnOverlap", return_overlap) &&
        export_method(env, exports, "findPhysicsOverlap", find_physics_overlap) &&
        export_method(env, exports, "depositStructuralCrush", deposit_crush) &&
        export_method(env, exports, "reconstructCrushedOutline", crushed_outline) &&
        export_method(env, exports, "assessStructuralComponents", assess_components) &&
        export_method(env, exports, "splitDetachedWheel", split_wheel) &&
        export_method(env, exports, "advanceLooseWheels", advance_loose_wheels) &&
        export_method(env, exports, "evaluateVehicleFaultEffects", evaluate_fault_effects) &&
        export_method(env, exports, "selectDueVehicleFaults", select_due_vehicle_faults) &&
        export_method(env, exports, "classifyVehicleFailureStop", classify_vehicle_failure_stop) &&
        export_method(env, exports, "selectAllWayHeads", select_all_way_heads) &&
        export_method(env, exports, "selectUnsignalizedReleases", select_unsignalized_releases) &&
        export_method(env, exports, "planSingleLaneSections", plan_single_lane_sections) &&
        export_method(env, exports, "planZipperMerges", plan_zipper_merges) &&
        export_method(env, exports, "preparePathConflictForecast", prepare_path_conflict_forecast) &&
        export_method(env, exports, "selectPathConflictEntries", select_path_conflict_entries) &&
        export_method(env, exports, "predictPriorityApproaches", predict_priority_approaches) &&
        export_method(env, exports, "chooseMotorcycleFiltering", choose_motorcycle_filtering) &&
        export_method(env, exports, "sampleReactionTraits", sample_reaction_traits) &&
        export_method(env, exports, "sampleReactionTraitsEngine", sample_reaction_traits_engine) &&
        export_method(env, exports, "engineStreamUniform", engine_stream_uniform) &&
        export_method(env, exports, "interactionDraw", interaction_draw_binding) &&
        export_method(env, exports, "adjustReactionDelay", adjust_reaction_delay) &&
        export_method(env, exports, "perceptionDueNs", perception_due_ns) &&
        export_method(env, exports, "duePerceptions", due_perceptions) &&
        export_method(env, exports, "advanceBrakeRamp", advance_brake_ramp) &&
        export_method(env, exports, "predictIntrudingEdge", reaction_numeric<7, junction::world::predict_intruding_edge>) &&
        export_method(env, exports, "detectsLateralIntrusion", reaction_numeric<5, junction::world::detects_lateral_intrusion>) &&
        export_method(env, exports, "chooseInLaneSidestep", reaction_numeric<8, junction::world::choose_in_lane_sidestep>) &&
        export_method(env, exports, "setPhysicsDamage", set_physics_damage) &&
        export_method(env, exports, "readPhysicsDamage", read_physics_step<true>) &&
        export_method(env, exports, "createPhysicsWorld", create_physics_world) &&
        export_method(env, exports, "setPhysicsEffectKind", set_physics_effect_kind) &&
        export_method(env, exports, "startPedestrianImpact", start_pedestrian_impact) &&
        export_method(env, exports, "advancePedestrianImpact", advance_pedestrian_impact) &&
        export_method(env, exports, "readPhysicsRagdolls", read_physics_people<false>) &&
        export_method(env, exports, "readPhysicsRiders", read_physics_people<true>) &&
        export_method(env, exports, "setPhysicsBodyIds", set_physics_body_ids) &&
        export_method(env, exports, "setPhysicsBodyShape", set_physics_body_shape) &&
        export_method(env, exports, "syncPhysicsBodies", transfer_physics_bodies<true>) &&
        export_method(env, exports, "readPhysicsBodies", transfer_physics_bodies<false>) &&
        export_method(env, exports, "beginPhysicsStep", begin_physics_step) &&
        export_method(env, exports, "syncPhysicsVehicles", transfer_physics_vehicles<true>) &&
        export_method(env, exports, "readPhysicsVehicles", transfer_physics_vehicles<false>) &&
        export_method(env, exports, "setPhysicsVehicleFaults", set_physics_vehicle_faults) &&
        export_method(env, exports, "stepPhysicsVehicle", step_physics_vehicle) &&
        export_method(env, exports, "stepPhysicsWorld", read_physics_step<false>) &&
        export_method(env, exports, "createRoadOccupancyIndex", create_road_index) &&
        export_method(env, exports, "resetRoadOccupancyIndex", reset_road_index) &&
        export_method(env, exports, "reserveRoadIntervals", reserve_road) &&
        export_method(env, exports, "nearestRoadInterval", nearest_road) &&
        export_method(env, exports, "roadAdmissionBlocked", road_admission) &&
        export_method(env, exports, "nearestRoadRoute", nearest_road_route) &&
        export_method(env, exports, "advanceCenteredRoadBatch", advance_centered_road_batch) &&
        export_method(env, exports, "roadRouteAdmissionBlocked", road_route_admission) &&
        export_method(env, exports, "findNearestInterval", find_nearest) ? exports : nullptr;
}
