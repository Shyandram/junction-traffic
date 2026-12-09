#pragma once

#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

namespace junction::world {

// v0.9 T2 (batch 3): one key format for every draw the C++ world owns, the same as library/behaviour/engine-streams.js (D11):
//   u = uniformFromDigest(SHA-256(canonical JSON of [version, seed, purpose, subjectId, eventKey]))
// with u = (top 52 bits of the digest + 0.5) / 2^52 in (0, 1). A draw depends on those five fields only, never on call order or
// on any other draw, and every purpose has its own text, so two purposes never share a value for the same subject.
inline constexpr std::string_view kEngineStreamVersion = "g27-engine-streams-v1";

// Which key format a draw uses. Legacy is the pre-v0.9 format of each draw (closed_loop.stream_keys "pre-g27", or behaviour_legacy
// "pre-g27"); Engine is the format above.
enum class DrawKeys : std::uint8_t { Legacy, Engine };

// One element of an event key: a non-empty string or a safe integer >= 0.
struct EventKeyPart {
    bool is_count = false;
    std::uint64_t count = 0;
    std::string text;
    static EventKeyPart of_count(std::uint64_t value) { return {true, value, {}}; }
    static EventKeyPart of_text(std::string_view value) { return {false, 0, std::string(value)}; }
};

// The canonical JSON text that is hashed (exposed for the cross-check against the JS vectors).
std::string engine_stream_text(std::int64_t seed, std::string_view purpose, std::string_view subject_id,
    const std::vector<EventKeyPart>& event_key);

// v0.9 T10: the same key format with a caller-chosen version text. library/behaviour/streams.js createStream({modelVersion, seed}) hashes
// [modelVersion, seed, purpose, vehicleId, eventKey] with the same canonical text, so the behaviour sampler (world/behaviour/) draws its latents and
// traits through these functions with the parameter set's modelVersion as `version`. engine_uniform is keyed_uniform with kEngineStreamVersion.
std::string keyed_stream_text(std::string_view version, std::int64_t seed, std::string_view purpose, std::string_view subject_id,
    const std::vector<EventKeyPart>& event_key);
// The top 52 bits of the digest as an integer in [0, 2^52): the exact SHA-256-derived value (u = (n + 0.5) / 2^52).
std::uint64_t keyed_bits52(std::string_view version, std::int64_t seed, std::string_view purpose, std::string_view subject_id,
    const std::vector<EventKeyPart>& event_key = {});
double keyed_uniform(std::string_view version, std::int64_t seed, std::string_view purpose, std::string_view subject_id,
    const std::vector<EventKeyPart>& event_key = {});

// v0.9 T11: the pre-g27 trait draw of the research core (research/corridor-trait-draw.mjs, corridor-queue-start.mjs): u in [0, 1) is the first
// four bytes (little-endian) of SHA-256 over JSON.stringify([seed, id, salt]) divided by 2^32, or over JSON.stringify([seed, id]) when `salt` is null.
double legacy_trait_uniform(std::int64_t seed, std::string_view id, const char* salt);

// u in (0, 1) for one draw.
double engine_uniform(std::int64_t seed, std::string_view purpose, std::string_view subject_id,
    const std::vector<EventKeyPart>& event_key = {});

}  // namespace junction::world
