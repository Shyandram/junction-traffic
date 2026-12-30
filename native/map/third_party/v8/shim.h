// What ieee754.cpp uses of V8's base/macros.h and base/overflowing-math.h, written for Junction.
#pragma once

#include <cstdint>
#include <cstring>

#define V8_INLINE inline
#define V8_WARN_UNUSED_RESULT
#ifndef V8_CC_MSVC
#define V8_CC_MSVC 0
#endif

namespace v8::base {

template <typename To, typename From>
To bit_cast(const From& from) {
    static_assert(sizeof(To) == sizeof(From));
    To to;
    std::memcpy(&to, &from, sizeof to);
    return to;
}

template <typename T>
T AddWithWraparound(T a, T b) { return static_cast<T>(static_cast<std::uint32_t>(a) + static_cast<std::uint32_t>(b)); }
template <typename T>
T SubWithWraparound(T a, T b) { return static_cast<T>(static_cast<std::uint32_t>(a) - static_cast<std::uint32_t>(b)); }
template <typename T>
T MulWithWraparound(T a, T b) { return static_cast<T>(static_cast<std::uint32_t>(a) * static_cast<std::uint32_t>(b)); }
template <typename T>
T NegateWithWraparound(T a) { return static_cast<T>(0u - static_cast<std::uint32_t>(a)); }

}  // namespace v8::base
