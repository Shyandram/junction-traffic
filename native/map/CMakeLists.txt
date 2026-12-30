cmake_minimum_required(VERSION 3.18)
project(JunctionMap LANGUAGES C CXX)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release)
endif()

# The map step (map and settings -> traffic package) in C++, stage by stage: docs/superpowers/specs/2026-12-27-map-to-scene-cpp-design.md.
# Apart from native/core: the traffic core does not link it, and it does not link the traffic core. Of there only SHA-256 and its
# JSON reader (yyjson) are used.
add_library(junction_map_lib STATIC js_math.cpp js_text.cpp junction_paths.cpp lane_ends.cpp site_text.cpp site_read.cpp site_out.cpp site_geometry.cpp
  site_crossings.cpp site_clusters.cpp site_connect.cpp site_changes.cpp site_import.cpp place_signals.cpp place_open.cpp third_party/v8/ieee754.cpp ../core/meso/sha256.cpp ../core/third_party/yyjson/yyjson.c)
target_compile_features(junction_map_lib PUBLIC cxx_std_17)
target_include_directories(junction_map_lib PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}" PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/../core")
set_target_properties(junction_map_lib PROPERTIES POSITION_INDEPENDENT_CODE ON)

add_library(junction_map MODULE node_binding.cpp)
target_link_libraries(junction_map PRIVATE junction_map_lib ${CMAKE_DL_LIBS})
set_target_properties(junction_map PROPERTIES PREFIX "" SUFFIX ".node" LIBRARY_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")

# A real place made ready to drive without Node, from its stored form (port/place-kit.mjs).
get_filename_component(junction_root "${CMAKE_CURRENT_SOURCE_DIR}/../.." ABSOLUTE)
file(GLOB place_sources CONFIGURE_DEPENDS js_*.cpp js_*.h place_*.cpp place_*.h)
add_custom_command(OUTPUT "${CMAKE_CURRENT_BINARY_DIR}/place_sources.h" DEPENDS ${place_sources} place_sources.cmake
  COMMAND "${CMAKE_COMMAND}" "-DFROM=${CMAKE_CURRENT_SOURCE_DIR}" "-DTO=${CMAKE_CURRENT_BINARY_DIR}/place_sources.h" -P "${CMAKE_CURRENT_SOURCE_DIR}/place_sources.cmake")
add_executable(junction_place place_main.cpp "${CMAKE_CURRENT_BINARY_DIR}/place_sources.h")
target_include_directories(junction_place PRIVATE "${CMAKE_CURRENT_BINARY_DIR}")
target_link_libraries(junction_place PRIVATE junction_map_lib)
target_compile_definitions(junction_place PRIVATE JUNCTION_ROOT="${junction_root}")

# Byte for byte as JavaScript: no fast mathematics and no fused multiply-add, whatever machine it is built for.
foreach(target junction_map_lib junction_map junction_place)
  if(MSVC)
    target_compile_options(${target} PRIVATE /W4 /fp:strict)
  else()
    target_compile_options(${target} PRIVATE $<$<COMPILE_LANGUAGE:CXX>:-Wall -Wextra -Wpedantic> -fno-fast-math -ffp-contract=off -fvisibility=hidden)
  endif()
endforeach()
