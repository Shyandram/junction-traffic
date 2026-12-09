#include "world/engine_streams.h"

#include <array>
#include <cstddef>

namespace junction::world {
namespace detail {
// Defined in lane_change.cpp (the one SHA-256 of the world).
std::array<std::uint8_t, 32> sha256_bytes(const std::uint8_t* data, std::size_t len) noexcept;
}
namespace {

// JSON.stringify of a string (RFC 8259 escapes as ECMAScript writes them).
void append_json_string(std::string& out, std::string_view text) {
    static constexpr char kHex[] = "0123456789abcdef";
    out += '"';
    for (const unsigned char c : text) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) { out += "\\u00"; out += kHex[c >> 4]; out += kHex[c & 15]; }
                else out += static_cast<char>(c);
        }
    }
    out += '"';
}

}  // namespace

std::string keyed_stream_text(std::string_view version, std::int64_t seed, std::string_view purpose, std::string_view subject_id,
    const std::vector<EventKeyPart>& event_key) {
    std::string text = "[";
    append_json_string(text, version);
    text += ',';
    text += std::to_string(seed);
    text += ',';
    append_json_string(text, purpose);
    text += ',';
    append_json_string(text, subject_id);
    text += ",[";
    for (std::size_t i = 0; i < event_key.size(); ++i) {
        if (i > 0) text += ',';
        if (event_key[i].is_count) text += std::to_string(event_key[i].count);
        else append_json_string(text, event_key[i].text);
    }
    text += "]]";
    return text;
}

std::string engine_stream_text(std::int64_t seed, std::string_view purpose, std::string_view subject_id,
    const std::vector<EventKeyPart>& event_key) {
    return keyed_stream_text(kEngineStreamVersion, seed, purpose, subject_id, event_key);
}

std::uint64_t keyed_bits52(std::string_view version, std::int64_t seed, std::string_view purpose, std::string_view subject_id,
    const std::vector<EventKeyPart>& event_key) {
    const std::string text = keyed_stream_text(version, seed, purpose, subject_id, event_key);
    const auto digest = detail::sha256_bytes(reinterpret_cast<const std::uint8_t*>(text.data()), text.size());
    // uniformFromDigest (streams.js): n = top 52 bits of the digest, u = (n + 0.5) / 2^52.
    const std::uint64_t hi = (std::uint64_t(digest[0]) << 24) | (std::uint64_t(digest[1]) << 16) |
        (std::uint64_t(digest[2]) << 8) | digest[3];
    const std::uint64_t lo = (std::uint64_t(digest[4]) << 24) | (std::uint64_t(digest[5]) << 16) |
        (std::uint64_t(digest[6]) << 8) | digest[7];
    return hi * 1048576ULL + (lo >> 12);
}

double keyed_uniform(std::string_view version, std::int64_t seed, std::string_view purpose, std::string_view subject_id,
    const std::vector<EventKeyPart>& event_key) {
    return (static_cast<double>(keyed_bits52(version, seed, purpose, subject_id, event_key)) + 0.5) / 4503599627370496.0;
}

double legacy_trait_uniform(std::int64_t seed, std::string_view id, const char* salt) {
    std::string text = "[" + std::to_string(seed) + ",";
    append_json_string(text, id);
    if (salt) {
        text += ',';
        append_json_string(text, salt);
    }
    text += ']';
    const auto digest = detail::sha256_bytes(reinterpret_cast<const std::uint8_t*>(text.data()), text.size());
    const std::uint32_t word = std::uint32_t(digest[0]) | (std::uint32_t(digest[1]) << 8) | (std::uint32_t(digest[2]) << 16) |
        (std::uint32_t(digest[3]) << 24);
    return static_cast<double>(word) / 4294967296.0;
}

double engine_uniform(std::int64_t seed, std::string_view purpose, std::string_view subject_id,
    const std::vector<EventKeyPart>& event_key) {
    return keyed_uniform(kEngineStreamVersion, seed, purpose, subject_id, event_key);
}

}  // namespace junction::world
