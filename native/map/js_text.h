// Text and values as JavaScript has them: a number written and read, a string quoted, strings and keys in their order, and JSON in and out
// byte for byte as JSON.parse and JSON.stringify of Node 24. Strings are held as UTF-8; half of a surrogate pair, which JSON can name and UTF-8
// cannot, is held as the three bytes it would have (WTF-8), so that it is written back as it was.
#pragma once

#include <cstddef>
#include <cstdint>
#include <memory>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

namespace junction::map::js {

std::string number_text(double value);            // `${value}`; -0 is "0"
std::string fixed_text(double value, int digits); // value.toFixed(digits), for |value| < 1e21
double to_number(std::string_view text);          // Number(text)
std::string quoted(std::string_view text);        // JSON.stringify(text)
bool before(std::string_view a, std::string_view b); // a < b: by UTF-16 units, the order of .sort()
// Whether a key is an index ("0", "17", up to 4294967294): those come first in an object, by size.
bool is_index(std::string_view key, std::uint32_t* index = nullptr);

struct Value;
// An object's keys in JavaScript's order: indices by size, then the others in the order they were first set. Setting a key again keeps its place.
class Object {
public:
    Value* find(std::string_view key);
    const Value* find(std::string_view key) const;
    Value& set(std::string key, Value value);
    bool erase(std::string_view key);
    const std::vector<std::pair<std::string, Value>>& rows() const { return rows_; }
    std::vector<std::pair<std::string, Value>>& rows() { return rows_; } // for changing values, not keys

private:
    std::size_t place(std::string_view key) const;
    std::vector<std::pair<std::string, Value>> rows_;
    std::size_t indices_ = 0;                         // how many of the rows are indices
    std::unordered_map<std::string, std::size_t> at_; // only once there are many
};

struct Value {
    enum class Kind { Undefined, Null, Boolean, Number, String, Array, Object };
    Kind kind = Kind::Undefined;
    bool boolean = false;
    double number = 0;
    std::string string;
    std::vector<Value> array;
    Object object;

    Value() = default;
    Value(std::nullptr_t) : kind(Kind::Null) {}
    Value(bool value) : kind(Kind::Boolean), boolean(value) {}
    Value(double value) : kind(Kind::Number), number(value) {}
    Value(int value) : kind(Kind::Number), number(value) {}
    Value(std::string value) : kind(Kind::String), string(std::move(value)) {}
    Value(const char* value) : kind(Kind::String), string(value) {}
    static Value new_array() { Value value; value.kind = Kind::Array; return value; }
    static Value new_object() { Value value; value.kind = Kind::Object; return value; }
};

struct SyntaxError : std::runtime_error { using std::runtime_error::runtime_error; };
Value parse(std::string_view text);                    // JSON.parse; throws SyntaxError
std::string stringify(const Value& value, int indent = 0); // JSON.stringify(value, null, indent); "" for undefined

} // namespace junction::map::js
