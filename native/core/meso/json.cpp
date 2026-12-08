#include "meso/json.h"

#include "yyjson.h"

#include <charconv>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <memory>

namespace junction::meso {

const Json* Json::find(const std::string& key) const {
    for (auto it = members.rbegin(); it != members.rend(); ++it) {
        if (it->first == key) return &it->second;
    }
    return nullptr;
}

namespace {

Json convert(yyjson_val* value) {
    Json out;
    switch (yyjson_get_type(value)) {
    case YYJSON_TYPE_NULL:
        break;
    case YYJSON_TYPE_BOOL:
        out.kind = Json::Kind::Bool;
        out.boolean = yyjson_get_bool(value);
        break;
    case YYJSON_TYPE_NUM: {
        // Read with YYJSON_READ_NUMBER_AS_RAW, so the type is RAW; handled below. Kept for completeness.
        out.kind = Json::Kind::Number;
        out.number = yyjson_get_num(value);
        break;
    }
    case YYJSON_TYPE_RAW: {
        out.kind = Json::Kind::Number;
        const std::string raw(yyjson_get_raw(value), yyjson_get_len(value));
        out.number = std::strtod(raw.c_str(), nullptr);
        break;
    }
    case YYJSON_TYPE_STR:
        out.kind = Json::Kind::String;
        out.text.assign(yyjson_get_str(value), yyjson_get_len(value));
        break;
    case YYJSON_TYPE_ARR: {
        out.kind = Json::Kind::Array;
        size_t index, max;
        yyjson_val* item;
        yyjson_arr_foreach(value, index, max, item) out.items.push_back(convert(item));
        break;
    }
    case YYJSON_TYPE_OBJ: {
        out.kind = Json::Kind::Object;
        size_t index, max;
        yyjson_val *key, *item;
        yyjson_obj_foreach(value, index, max, key, item) {
            out.members.emplace_back(std::string(yyjson_get_str(key), yyjson_get_len(key)), convert(item));
        }
        break;
    }
    default:
        throw std::runtime_error("Invalid JSON: unsupported value");
    }
    return out;
}

} // namespace

Json parse_json(const std::string& text) {
    yyjson_read_err err{};
    std::unique_ptr<yyjson_doc, decltype(&yyjson_doc_free)> doc(
        yyjson_read_opts(const_cast<char*>(text.data()), text.size(), YYJSON_READ_NUMBER_AS_RAW, nullptr, &err),
        yyjson_doc_free);
    if (!doc) throw std::runtime_error(std::string("Invalid JSON: ") + err.msg + " at byte " + std::to_string(err.pos));
    return convert(yyjson_doc_get_root(doc.get()));
}

std::string js_number(double value) {
    if (!std::isfinite(value)) return "null";
    if (value == 0.0) return "0";
    char buffer[64];
    const auto result = std::to_chars(buffer, buffer + sizeof buffer, std::fabs(value), std::chars_format::scientific);
    const std::string sci(buffer, result.ptr); // d[.ddd]e[+-]xx, shortest round trip
    const std::size_t e = sci.find('e');
    std::string digits;
    for (std::size_t i = 0; i < e; ++i) {
        if (sci[i] != '.') digits.push_back(sci[i]);
    }
    const int exponent = std::atoi(sci.c_str() + e + 1);
    const int k = static_cast<int>(digits.size());
    const int n = exponent + 1; // value = 0.digits * 10^n
    std::string out = value < 0 ? "-" : "";
    if (k <= n && n <= 21) {
        out += digits + std::string(static_cast<std::size_t>(n - k), '0');
    } else if (0 < n && n <= 21) {
        out += digits.substr(0, static_cast<std::size_t>(n)) + "." + digits.substr(static_cast<std::size_t>(n));
    } else if (-6 < n && n <= 0) {
        out += "0." + std::string(static_cast<std::size_t>(-n), '0') + digits;
    } else {
        const int e10 = n - 1;
        out += digits.substr(0, 1);
        if (k > 1) out += "." + digits.substr(1);
        out += std::string("e") + (e10 < 0 ? "-" : "+") + std::to_string(std::abs(e10));
    }
    return out;
}

std::string js_string(const std::string& value) {
    std::string out = "\"";
    for (const unsigned char c : value) {
        switch (c) {
        case '"': out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\b': out += "\\b"; break;
        case '\f': out += "\\f"; break;
        case '\n': out += "\\n"; break;
        case '\r': out += "\\r"; break;
        case '\t': out += "\\t"; break;
        default:
            if (c < 0x20) {
                char buffer[8];
                std::snprintf(buffer, sizeof buffer, "\\u%04x", c);
                out += buffer;
            } else {
                out.push_back(static_cast<char>(c));
            }
        }
    }
    out.push_back('"');
    return out;
}

double js_round(double x) {
    if (!std::isfinite(x)) return x;
    const double floor_x = std::floor(x);
    return (x - floor_x >= 0.5) ? floor_x + 1.0 : floor_x;
}

double js_snap6(double x) {
    if (!std::isfinite(x)) return x;
    // Exact decimal expansion of the double, then round half up (toFixed picks the larger n on a tie).
    char buffer[512];
    const int length = std::snprintf(buffer, sizeof buffer, "%.100f", std::fabs(x));
    if (length <= 0 || length >= static_cast<int>(sizeof buffer)) return x;
    std::string text(buffer, static_cast<std::size_t>(length));
    const std::size_t dot = text.find('.');
    const bool round_up = text[dot + 7] >= '5';
    std::string kept = text.substr(0, dot + 7);
    if (round_up) {
        std::size_t i = kept.size();
        while (i-- > 0) {
            if (kept[i] == '.') continue;
            if (kept[i] != '9') {
                ++kept[i];
                break;
            }
            kept[i] = '0';
            if (i == 0) kept.insert(kept.begin(), '1');
        }
    }
    const double magnitude = std::strtod(kept.c_str(), nullptr);
    return x < 0 ? -magnitude : magnitude;
}

bool is_integer(double value) { return std::isfinite(value) && std::floor(value) == value; }

} // namespace junction::meso
