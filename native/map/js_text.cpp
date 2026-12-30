#include "js_text.h"

#include <algorithm>
#include <charconv>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <limits>

namespace junction::map::js {

std::string number_text(double value) {
    if (std::isnan(value)) return "NaN";
    if (std::isinf(value)) return value > 0 ? "Infinity" : "-Infinity";
    if (value == 0) return "0";
    // The fewest digits that read back as this number, the nearest to it of those: both languages ask for the same. Only the layout differs.
    char buffer[40];
    const char* end = std::to_chars(buffer, buffer + sizeof buffer, std::fabs(value), std::chars_format::scientific).ptr;
    const char* e = std::find(static_cast<const char*>(buffer), end, 'e');
    std::string digits(1, buffer[0]);
    if (e - buffer > 2) digits.append(static_cast<const char*>(buffer) + 2, e);
    int exponent = 0;
    std::from_chars(e + (e[1] == '+' ? 2 : 1), end, exponent);
    const int count = static_cast<int>(digits.size()), point = exponent + 1; // the digits, and where the point goes among them
    std::string text = value < 0 ? "-" : "";
    if (count <= point && point <= 21) return text + digits + std::string(point - count, '0');
    if (0 < point && point <= 21) return text + digits.substr(0, point) + "." + digits.substr(point);
    if (-6 < point && point <= 0) return text + "0." + std::string(-point, '0') + digits;
    text += digits[0];
    if (count > 1) text += "." + digits.substr(1);
    return text + (point > 0 ? "e+" : "e-") + std::to_string(std::abs(point - 1));
}

std::string fixed_text(double value, int digits) {
    if (std::isnan(value)) return "NaN";
    const double size = std::fabs(value);
    // Exactly between two, an odd multiple of 2^-(digits+1): JavaScript takes the larger, to_chars the even one. Then the text with
    // one digit more is exact and ends in 5.
    const double halves = std::ldexp(size, digits + 1);
    const bool tie = halves < 0x1p53 && std::fmod(halves, 2) == 1;
    char text[64];
    char* end = std::to_chars(text, text + sizeof text, size, std::chars_format::fixed, digits + tie).ptr;
    if (tie) {
        --end;
        for (char* at = end - 1;; --at) {
            if (at < text) return (value < 0 ? "-1" : "1") + std::string(text, end);
            if (*at == '.') continue;
            if (*at != '9') {
                ++*at;
                break;
            }
            *at = '0';
        }
    }
    return (value < 0 ? "-" : "") + std::string(text, end);
}

namespace {

// A decimal number that has passed a grammar: digits, a point, an exponent.
double decimal(std::string_view text) {
    double value = 0;
    if (std::from_chars(text.data(), text.data() + text.size(), value).ec != std::errc::result_out_of_range) return value;
    return std::strtod(std::string(text).c_str(), nullptr); // 0 or infinity
}

// How long a number of the grammar StrDecimalLiteral is at the start of `text`, 0 if there is none. json: the grammar of JSON instead.
std::size_t number_length(std::string_view text, bool json) {
    std::size_t at = 0;
    const auto digits = [&] { const std::size_t from = at; while (at < text.size() && text[at] >= '0' && text[at] <= '9') ++at; return at - from; };
    if (at < text.size() && (text[at] == '-' || (!json && text[at] == '+'))) ++at;
    const std::size_t from = at, whole = digits();
    if (json && (whole == 0 || (whole > 1 && text[from] == '0'))) return 0;
    std::size_t part = 0;
    if (at < text.size() && text[at] == '.') {
        ++at;
        part = digits();
        if (json && part == 0) return 0;
    }
    if (whole + part == 0) return 0;
    if (at < text.size() && (text[at] == 'e' || text[at] == 'E')) {
        const std::size_t before_exponent = at++;
        if (at < text.size() && (text[at] == '-' || text[at] == '+')) ++at;
        if (digits() == 0) {
            if (json) return 0;
            at = before_exponent;
        }
    }
    return at;
}

struct Unit { std::uint32_t code; std::size_t bytes; };
Unit code_at(std::string_view text, std::size_t at) {
    const auto byte = [&](std::size_t i) { return static_cast<std::uint32_t>(static_cast<unsigned char>(i < text.size() ? text[i] : 0)); };
    const std::uint32_t first = byte(at);
    if (first < 0x80) return {first, 1};
    if (first < 0xE0) return {(first & 0x1F) << 6 | (byte(at + 1) & 0x3F), 2};
    if (first < 0xF0) return {(first & 0x0F) << 12 | (byte(at + 1) & 0x3F) << 6 | (byte(at + 2) & 0x3F), 3};
    return {(first & 0x07) << 18 | (byte(at + 1) & 0x3F) << 12 | (byte(at + 2) & 0x3F) << 6 | (byte(at + 3) & 0x3F), 4};
}

void append(std::string& text, std::uint32_t code) {
    if (code < 0x80) text += static_cast<char>(code);
    else if (code < 0x800) { text += static_cast<char>(0xC0 | code >> 6); text += static_cast<char>(0x80 | (code & 0x3F)); }
    else if (code < 0x10000) {
        text += static_cast<char>(0xE0 | code >> 12);
        text += static_cast<char>(0x80 | (code >> 6 & 0x3F));
        text += static_cast<char>(0x80 | (code & 0x3F));
    } else {
        text += static_cast<char>(0xF0 | code >> 18);
        text += static_cast<char>(0x80 | (code >> 12 & 0x3F));
        text += static_cast<char>(0x80 | (code >> 6 & 0x3F));
        text += static_cast<char>(0x80 | (code & 0x3F));
    }
}

bool is_space(std::uint32_t code) { // WhiteSpace and LineTerminator of ECMAScript
    return (code >= 9 && code <= 13) || code == 0x20 || code == 0xA0 || code == 0x1680 || (code >= 0x2000 && code <= 0x200A) ||
        code == 0x2028 || code == 0x2029 || code == 0x202F || code == 0x205F || code == 0x3000 || code == 0xFEFF;
}

} // namespace

double to_number(std::string_view text) {
    while (!text.empty()) {
        const Unit unit = code_at(text, 0);
        if (!is_space(unit.code)) break;
        text.remove_prefix(std::min(unit.bytes, text.size()));
    }
    while (!text.empty()) {
        std::size_t at = text.size() - 1;
        while (at > 0 && (static_cast<unsigned char>(text[at]) & 0xC0) == 0x80) --at;
        if (!is_space(code_at(text, at).code)) break;
        text = text.substr(0, at);
    }
    if (text.empty()) return 0;
    constexpr double nan = std::numeric_limits<double>::quiet_NaN(), infinity = std::numeric_limits<double>::infinity();
    if (text == "Infinity" || text == "+Infinity") return infinity;
    if (text == "-Infinity") return -infinity;
    if (text.size() > 2 && text[0] == '0') {
        const char kind = static_cast<char>(text[1] | 0x20);
        const int base = kind == 'x' ? 16 : kind == 'o' ? 8 : kind == 'b' ? 2 : 0;
        if (base) {
            std::uint64_t value = 0;
            const auto [end, error] = std::from_chars(text.data() + 2, text.data() + text.size(), value, base);
            if (end != text.data() + text.size() || text[2] == '-') return nan;
            // Beyond 2^53 the digits would have to be rounded as V8 does; no map tag has such a number.
            if (error != std::errc() || value > (std::uint64_t{1} << 53)) throw std::runtime_error("a hexadecimal, octal or binary number beyond 2^53");
            return static_cast<double>(value);
        }
    }
    if (number_length(text, false) != text.size()) return nan;
    return decimal(text[0] == '+' ? text.substr(1) : text);
}

std::string quoted(std::string_view text) {
    static const char hex[] = "0123456789abcdef";
    std::string out = "\"";
    for (std::size_t at = 0; at < text.size(); ++at) {
        const auto byte = static_cast<unsigned char>(text[at]);
        if (byte == '"') out += "\\\"";
        else if (byte == '\\') out += "\\\\";
        else if (byte == '\b') out += "\\b";
        else if (byte == '\f') out += "\\f";
        else if (byte == '\n') out += "\\n";
        else if (byte == '\r') out += "\\r";
        else if (byte == '\t') out += "\\t";
        else if (byte < 0x20) { out += "\\u00"; out += hex[byte >> 4]; out += hex[byte & 15]; }
        else if (byte == 0xED && at + 2 < text.size() && static_cast<unsigned char>(text[at + 1]) >= 0xA0) { // half a surrogate pair
            const std::uint32_t code = code_at(text, at).code;
            out += "\\u";
            for (int shift = 12; shift >= 0; shift -= 4) out += hex[code >> shift & 15];
            at += 2;
        } else out += static_cast<char>(byte);
    }
    return out + "\"";
}

bool before(std::string_view a, std::string_view b) {
    const std::size_t shared = std::min(a.size(), b.size());
    std::size_t at = 0;
    while (at < shared && a[at] == b[at]) ++at;
    if (at == a.size() || at == b.size()) return at == a.size() && at < b.size();
    while (at > 0 && (static_cast<unsigned char>(a[at]) & 0xC0) == 0x80) --at;
    const std::uint32_t x = code_at(a, at).code, y = code_at(b, at).code;
    const auto high = [](std::uint32_t code) { return code < 0x10000 ? code : 0xD800 + ((code - 0x10000) >> 10); };
    const auto low = [](std::uint32_t code) { return code < 0x10000 ? 0 : 0xDC00 + ((code - 0x10000) & 0x3FF); };
    return high(x) != high(y) ? high(x) < high(y) : low(x) < low(y);
}

bool is_index(std::string_view key, std::uint32_t* index) {
    if (key.empty() || key.size() > 10 || (key[0] == '0' && key.size() > 1)) return false;
    std::uint64_t value = 0;
    for (const char digit : key) {
        if (digit < '0' || digit > '9') return false;
        value = value * 10 + static_cast<std::uint64_t>(digit - '0');
    }
    if (value > 4294967294u) return false;
    if (index) *index = static_cast<std::uint32_t>(value);
    return true;
}

std::size_t Object::place(std::string_view key) const {
    if (!at_.empty()) {
        const auto found = at_.find(std::string(key));
        return found == at_.end() ? rows_.size() : found->second;
    }
    std::size_t at = 0;
    while (at < rows_.size() && rows_[at].first != key) ++at;
    return at;
}
Value* Object::find(std::string_view key) {
    const std::size_t at = place(key);
    return at < rows_.size() ? &rows_[at].second : nullptr;
}
const Value* Object::find(std::string_view key) const { return const_cast<Object*>(this)->find(key); }

Value& Object::set(std::string key, Value value) {
    if (Value* found = find(key)) return *found = std::move(value);
    std::uint32_t index;
    if (is_index(key, &index)) {
        std::size_t at = indices_;
        while (at > 0) {
            std::uint32_t other = 0;
            is_index(rows_[at - 1].first, &other);
            if (other < index) break;
            --at;
        }
        const bool last = at == rows_.size();
        const auto row = rows_.emplace(rows_.begin() + static_cast<std::ptrdiff_t>(at), std::move(key), std::move(value));
        ++indices_;
        if (!at_.empty()) {
            if (last) at_[row->first] = at;
            else for (std::size_t i = at; i < rows_.size(); ++i) at_[rows_[i].first] = i;
        }
        return row->second;
    }
    rows_.emplace_back(std::move(key), std::move(value));
    if (!at_.empty()) at_[rows_.back().first] = rows_.size() - 1;
    else if (rows_.size() == 32) for (std::size_t i = 0; i < rows_.size(); ++i) at_[rows_[i].first] = i;
    return rows_.back().second;
}

bool Object::erase(std::string_view key) {
    const std::size_t at = place(key);
    if (at == rows_.size()) return false;
    if (is_index(key)) --indices_;
    rows_.erase(rows_.begin() + static_cast<std::ptrdiff_t>(at));
    if (!at_.empty()) {
        at_.clear();
        for (std::size_t i = 0; i < rows_.size(); ++i) at_[rows_[i].first] = i;
    }
    return true;
}

namespace {

class Parser {
public:
    explicit Parser(std::string_view text) : text_(text) {}
    Value document() {
        Value value = read();
        space();
        if (at_ != text_.size()) fail();
        return value;
    }

private:
    std::string_view text_;
    std::size_t at_ = 0;

    [[noreturn]] void fail() const { throw SyntaxError("Unexpected token in JSON at byte " + std::to_string(at_)); }
    void space() { while (at_ < text_.size() && (text_[at_] == ' ' || text_[at_] == '\t' || text_[at_] == '\n' || text_[at_] == '\r')) ++at_; }
    bool take(char wanted) {
        space();
        if (at_ >= text_.size() || text_[at_] != wanted) return false;
        ++at_;
        return true;
    }
    Value word(std::string_view name, Value value) {
        if (text_.substr(at_, name.size()) != name) fail();
        at_ += name.size();
        return value;
    }
    Value read() {
        space();
        if (at_ >= text_.size()) fail();
        switch (text_[at_]) {
        case '{': return object();
        case '[': return array();
        case '"': return Value(string());
        case 't': return word("true", Value(true));
        case 'f': return word("false", Value(false));
        case 'n': return word("null", Value(nullptr));
        default: {
            const std::size_t length = number_length(text_.substr(at_), true);
            if (!length) fail();
            const double value = decimal(text_.substr(at_, length));
            at_ += length;
            return Value(value);
        }
        }
    }
    Value array() {
        Value value = Value::new_array();
        ++at_;
        if (take(']')) return value;
        do value.array.push_back(read()); while (take(','));
        if (!take(']')) fail();
        return value;
    }
    Value object() {
        Value value = Value::new_object();
        ++at_;
        if (take('}')) return value;
        do {
            space();
            if (at_ >= text_.size() || text_[at_] != '"') fail();
            std::string key = string();
            if (!take(':')) fail();
            value.object.set(std::move(key), read());
        } while (take(','));
        if (!take('}')) fail();
        return value;
    }
    std::uint32_t four() {
        if (at_ + 4 > text_.size()) fail();
        std::uint32_t code = 0;
        const auto [end, error] = std::from_chars(text_.data() + at_, text_.data() + at_ + 4, code, 16);
        if (error != std::errc() || end != text_.data() + at_ + 4) fail();
        at_ += 4;
        return code;
    }
    std::string string() {
        std::string out;
        ++at_;
        while (true) {
            if (at_ >= text_.size()) fail();
            const char next = text_[at_];
            if (static_cast<unsigned char>(next) < 0x20) fail();
            ++at_;
            if (next == '"') return out;
            if (next != '\\') { out += next; continue; }
            if (at_ >= text_.size()) fail();
            switch (text_[at_++]) {
            case '"': out += '"'; break;
            case '\\': out += '\\'; break;
            case '/': out += '/'; break;
            case 'b': out += '\b'; break;
            case 'f': out += '\f'; break;
            case 'n': out += '\n'; break;
            case 'r': out += '\r'; break;
            case 't': out += '\t'; break;
            case 'u': {
                std::uint32_t code = four();
                if (code >= 0xD800 && code < 0xDC00 && text_.substr(at_, 2) == "\\u") {
                    const std::size_t back = at_;
                    at_ += 2;
                    const std::uint32_t second = four();
                    if (second >= 0xDC00 && second < 0xE000) code = 0x10000 + ((code - 0xD800) << 10) + (second - 0xDC00);
                    else at_ = back;
                }
                append(out, code);
                break;
            }
            default: fail();
            }
        }
    }
};

void write(std::string& out, const Value& value, int indent, int depth) {
    const auto line = [&](int at) { if (indent) { out += '\n'; out.append(static_cast<std::size_t>(indent * at), ' '); } };
    switch (value.kind) {
    case Value::Kind::Undefined:
    case Value::Kind::Null: out += "null"; break; // undefined: as an array's item; an object leaves it out below
    case Value::Kind::Boolean: out += value.boolean ? "true" : "false"; break;
    case Value::Kind::Number: out += std::isfinite(value.number) ? number_text(value.number) : "null"; break;
    case Value::Kind::String: out += quoted(value.string); break;
    case Value::Kind::Array: {
        out += '[';
        bool first = true;
        for (const Value& item : value.array) {
            if (!first) out += ',';
            first = false;
            line(depth + 1);
            write(out, item, indent, depth + 1);
        }
        if (!first) line(depth);
        out += ']';
        break;
    }
    case Value::Kind::Object: {
        out += '{';
        bool first = true;
        for (const auto& [key, item] : value.object.rows()) {
            if (item.kind == Value::Kind::Undefined) continue;
            if (!first) out += ',';
            first = false;
            line(depth + 1);
            out += quoted(key);
            out += indent ? ": " : ":";
            write(out, item, indent, depth + 1);
        }
        if (!first) line(depth);
        out += '}';
        break;
    }
    }
}

} // namespace

Value parse(std::string_view text) { return Parser(text).document(); }

std::string stringify(const Value& value, int indent) {
    std::string out;
    if (value.kind != Value::Kind::Undefined) write(out, value, indent, 0);
    return out;
}

} // namespace junction::map::js
