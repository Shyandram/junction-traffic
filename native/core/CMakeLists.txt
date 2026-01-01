cmake_minimum_required(VERSION 3.18)
project(JunctionCore LANGUAGES C CXX)

add_library(junction_core_lib STATIC
  longitudinal.cpp
  contact.cpp
  sweep.cpp
  world.cpp
  world_damage.cpp
  vehicle.cpp
  ragdoll.cpp
  rider.cpp
  broad_phase.cpp
  wheel.cpp
  body.cpp
  damage.cpp
  crush_outline.cpp
  components.cpp
  faults.cpp
  traffic_control.cpp
  filtering.cpp
  roadside_projection.cpp
  physics_return.cpp
  rollover.cpp
  world/bare_junction.cpp
  world/capacity.cpp
  world/crash_physics.cpp
  world/freeway.cpp
  world/freeway_weave.cpp
  world/freeway_gap_seek.cpp
  world/interaction.cpp
  world/kinematics.cpp
  world/kinematics.h
  world/lane_change.cpp
  world/long_run.cpp
  world/merge_arbiter.cpp
  world/merge_guard.cpp
  world/pedestrian_crowd.cpp
  world/pedestrian_yield.cpp
  world/route.cpp
  world/scenario.cpp
  world/weather.cpp
  world/perception.cpp
  world/reaction.cpp
  world/required_search.cpp
  world/world.cpp
  world/stream.cpp
  third_party/yyjson/yyjson.c)
target_compile_features(junction_core_lib PUBLIC cxx_std_17)
target_include_directories(junction_core_lib PUBLIC
  "${CMAKE_CURRENT_SOURCE_DIR}"
  "${CMAKE_CURRENT_SOURCE_DIR}/third_party/yyjson")
set_target_properties(junction_core_lib PROPERTIES POSITION_INDEPENDENT_CODE ON)
if(MSVC)
  target_compile_options(junction_core_lib PRIVATE $<$<COMPILE_LANGUAGE:CXX>:/W4 /fp:strict>)
else()
  target_compile_options(junction_core_lib PRIVATE
    $<$<COMPILE_LANGUAGE:CXX>:-Wall -Wextra -Wpedantic>
    -fno-fast-math -ffp-contract=off)
endif()

add_library(junction_core MODULE node_binding.cpp)
target_compile_features(junction_core PRIVATE cxx_std_17)
target_link_libraries(junction_core PRIVATE junction_core_lib)
set_target_properties(junction_core PROPERTIES
  PREFIX ""
  SUFFIX ".node"
  LIBRARY_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>"
  RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")
if(MSVC)
  target_compile_options(junction_core PRIVATE /W4 /fp:strict)
else()
  target_compile_options(junction_core PRIVATE -Wall -Wextra -Wpedantic -fno-fast-math -ffp-contract=off)
  target_link_libraries(junction_core PRIVATE ${CMAKE_DL_LIBS})
endif()

add_executable(junction_core_cli cli/main.cpp)
target_compile_features(junction_core_cli PRIVATE cxx_std_17)
target_link_libraries(junction_core_cli PRIVATE junction_core_lib)
set_target_properties(junction_core_cli PROPERTIES
  RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")
if(MSVC)
  target_compile_options(junction_core_cli PRIVATE /W4 /fp:strict)
else()
  target_compile_options(junction_core_cli PRIVATE -Wall -Wextra -Wpedantic -fno-fast-math -ffp-contract=off)
endif()

# v0.7 T3: forks a World carrying pedestrian_crowd walkers and compares it with the original (research/corridor-native-v07-crowd.test.mjs).
add_executable(junction_crowd_fork_check cli/crowd_fork_check.cpp)
target_compile_features(junction_crowd_fork_check PRIVATE cxx_std_17)
target_link_libraries(junction_crowd_fork_check PRIVATE junction_core_lib)
set_target_properties(junction_crowd_fork_check PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")
