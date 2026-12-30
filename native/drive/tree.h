// Reading the core's events as JavaScript reads their JSON: of a key given twice the last value counts.
#pragma once

#include "yyjson.h"

#include <cstring>
#include <string>

namespace junction::drive {

inline yyjson_mut_val* field(yyjson_mut_val* object, const char* key) {
    yyjson_mut_val* found = nullptr;
    std::size_t index, count;
    yyjson_mut_val *name, *value;
    yyjson_mut_obj_foreach(object, index, count, name, value) if (yyjson_mut_equals_str(name, key)) found = value;
    return found;
}

// The text of a value, or null for anything but a string that is not empty.
inline const char* text_of(yyjson_mut_val* value) {
    const char* text = yyjson_mut_get_str(value);
    return text && *text ? text : nullptr;
}

inline bool is(yyjson_mut_val* object, const char* key, const std::string& value) {
    return yyjson_mut_equals_str(field(object, key), value.c_str());
}

template <typename Use>
void each_event(yyjson_mut_doc* events, Use use) {
    std::size_t index, count;
    yyjson_mut_val* event;
    yyjson_mut_arr_foreach(yyjson_mut_doc_get_root(events), index, count, event) use(event);
}

template <typename Use>
void each_name(yyjson_mut_val* list, Use use) {
    std::size_t index, count;
    yyjson_mut_val* item;
    yyjson_mut_arr_foreach(list, index, count, item) if (yyjson_mut_is_str(item)) use(yyjson_mut_get_str(item));
}

inline bool names(yyjson_mut_val* list, const std::string& id) {
    bool found = false;
    each_name(list, [&](const char* name) { found = found || name == id; });
    return found;
}

// Whether a value of the object itself is this text.
inline bool mentions(yyjson_mut_val* object, const std::string& id) {
    std::size_t index, count;
    yyjson_mut_val *name, *value;
    yyjson_mut_obj_foreach(object, index, count, name, value) {
        if (yyjson_mut_equals_str(value, id.c_str()) && field(object, yyjson_mut_get_str(name)) == value) return true;
    }
    return false;
}

}  // namespace junction::drive
