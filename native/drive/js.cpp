#include "js.h"

#include "yyjson.h"

#include "../map/js_math.h"
#include "../map/js_text.h"

#include <algorithm>
#include <cmath>
#include <string_view>
#include <utility>
#include <vector>

namespace junction::drive::js {

double sin(double x) { return map::js::sin(x); }
double cos(double x) { return map::js::cos(x); }
double atan2(double y, double x) { return map::js::atan2(y, x); }
double hypot(std::initializer_list<double> values) { return map::js::hypot(values.begin(), static_cast<int>(values.size())); }
double max(double a, double b) { return map::js::max(a, b); }

void append_number(std::string& out, double value) { out += std::isfinite(value) ? map::js::number_text(value) : "null"; }
std::string fixed(double value, int digits) { return map::js::fixed_text(value, digits); }
void append_string(std::string& out, const char* text) { out += map::js::quoted(text); }

void append_json(std::string& out, yyjson_mut_val* value, bool sorted) {
    if (yyjson_mut_is_obj(value)) {
        // As JSON.parse has it: a key given twice stands where it first was, with the last value.
        std::vector<std::pair<std::string_view, yyjson_mut_val*>> rows;
        rows.reserve(yyjson_mut_obj_size(value));
        std::size_t index, count;
        yyjson_mut_val *key, *item;
        yyjson_mut_obj_foreach(value, index, count, key, item) {
            const std::string_view name(yyjson_mut_get_str(key), yyjson_mut_get_len(key));
            const auto same = sorted ? rows.end() : std::find_if(rows.begin(), rows.end(), [&](const auto& row) { return row.first == name; });
            if (same != rows.end()) same->second = item;
            else rows.emplace_back(name, item);
        }
        if (sorted) std::stable_sort(rows.begin(), rows.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
        out += '{';
        const char* comma = "";
        for (std::size_t at = 0; at < rows.size(); ++at) {
            if (sorted && at + 1 < rows.size() && rows[at + 1].first == rows[at].first) continue;
            out += comma;
            append_string(out, rows[at].first.data());
            out += ':';
            append_json(out, rows[at].second, sorted);
            comma = ",";
        }
        out += '}';
    } else if (yyjson_mut_is_arr(value)) {
        out += '[';
        std::size_t index, count;
        yyjson_mut_val* item;
        yyjson_mut_arr_foreach(value, index, count, item) {
            if (index) out += ',';
            append_json(out, item, sorted);
        }
        out += ']';
    } else if (yyjson_mut_is_str(value)) {
        append_string(out, yyjson_mut_get_str(value));
    } else if (yyjson_mut_is_num(value)) {
        append_number(out, yyjson_mut_get_num(value));
    } else if (yyjson_mut_is_bool(value)) {
        out += yyjson_mut_get_bool(value) ? "true" : "false";
    } else {
        out += "null";
    }
}

}  // namespace junction::drive::js
