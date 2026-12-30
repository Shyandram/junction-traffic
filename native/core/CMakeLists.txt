cmake_minimum_required(VERSION 3.18)
project(JunctionCore LANGUAGES C CXX)

add_library(junction_core_lib STATIC
  longitudinal.cpp
  contact.cpp
  sweep.cpp
  world.cpp
  world_compliant.cpp
  world_damage.cpp
  world_guardrail.cpp
  guardrail_dynamics.cpp
  world_poles.cpp
  vehicle.cpp
  trailer_roll.cpp
  static_tilt.cpp
  articulation_contact.cpp
  ragdoll.cpp
  rider.cpp
  human_body.cpp
  broad_phase.cpp
  wheel.cpp
  wheel_road.cpp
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
  world/behaviour/families.cpp
  world/behaviour/normal.cpp
  world/behaviour/parameter_set.cpp
  world/behaviour/pooling.cpp
  world/behaviour/sampler.cpp
  world/behaviour/start_response.cpp
  world/behaviour/stop_setback.cpp
  world/behaviour/yellow_decision.cpp
  world/behaviour/wreck_clearance.cpp
  world/capacity.cpp
  world/concurrent_followers.cpp
  world/crash_bodies.cpp
  world/crash_physics.cpp
  world/engine_streams.cpp
  world/freeway.cpp
  world/freeway_weave.cpp
  world/freeway_gap_seek.cpp
  world/interaction.cpp
  world/kinematics.cpp
  world/kinematics.h
  world/lane_change.cpp
  world/long_run.cpp
  world/live_controls.cpp
  world/driven_control.cpp
  world/driven_report.cpp
  world/merge_arbiter.cpp
  world/merge_guard.cpp
  world/moto_lateral.cpp
  world/pedestrian_crowd.cpp
  world/pedestrian_yield.cpp
  world/walker_priority.cpp
  world/walker_footway.cpp
  world/route.cpp
  world/scenario.cpp
  world/weather.cpp
  world/perception.cpp
  world/reaction.cpp
  world/required_search.cpp
  world/world.cpp
  world/turn_speed.cpp
  world/vehicle_variants.cpp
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

# One driven car in the caller's own process, for Python (../drive/junction_drive.h, port/python/junction_gym/direct.py). Only its own C
# calls are visible outside, so that the core and yyjson meet nobody else's.
find_package(Threads REQUIRED)
set(JUNCTION_DRIVE_SOURCES ../drive/api.cpp ../drive/body.cpp ../drive/episode.cpp ../drive/js.cpp ../drive/look.cpp ../drive/place.cpp
  ../drive/reply.cpp ../drive/sha256.cpp ../drive/sight.cpp
  ../map/js_math.cpp ../map/js_text.cpp ../map/third_party/v8/ieee754.cpp) # JavaScript's numbers and text, shared with the map step
add_library(junction_drive MODULE ${JUNCTION_DRIVE_SOURCES})
# Drives at the places named, alone and beside each other on threads: port/python/tests/test_direct.py, and by hand under the sanitizers.
add_executable(junction_drive_test ${JUNCTION_DRIVE_SOURCES} ../drive/smoke/drive_test.cpp)
foreach(target junction_drive junction_drive_test)
  target_compile_features(${target} PRIVATE cxx_std_17)
  target_include_directories(${target} PRIVATE ../drive)
  target_link_libraries(${target} PRIVATE junction_core_lib Threads::Threads)
  set_target_properties(${target} PROPERTIES CXX_VISIBILITY_PRESET hidden VISIBILITY_INLINES_HIDDEN ON
    LIBRARY_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>" RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")
  if(MSVC)
    target_compile_options(${target} PRIVATE /W4 /fp:strict)
  else()
    target_compile_options(${target} PRIVATE -Wall -Wextra -Wpedantic -fno-fast-math -ffp-contract=off)
  endif()
endforeach()
set_target_properties(junction_drive PROPERTIES PREFIX "")
if(UNIX AND NOT APPLE)
  target_link_options(junction_drive PRIVATE -Wl,--exclude-libs,ALL -Wl,--no-undefined)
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

# --driven by its pedals: a second episode in one World starts as in a new one (port/driven-others.test.mjs runs it).
add_executable(junction_driven_reset_test world/smoke/driven_reset_test.cpp)
target_compile_features(junction_driven_reset_test PRIVATE cxx_std_17)
target_link_libraries(junction_driven_reset_test PRIVATE junction_core_lib)
set_target_properties(junction_driven_reset_test PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")
if(MSVC)
  target_compile_options(junction_driven_reset_test PRIVATE /W4 /fp:strict)
else()
  target_compile_options(junction_driven_reset_test PRIVATE -Wall -Wextra -Wpedantic -fno-fast-math -ffp-contract=off)
endif()

# v0.9 T10: native checks of the behaviour sampler against the JavaScript vectors (research/v09/behaviour-vectors.json, library/behaviour/golden-vectors.json).
add_executable(junction_behaviour_sampler_test world/smoke/behaviour_sampler_test.cpp)
target_compile_features(junction_behaviour_sampler_test PRIVATE cxx_std_17)
target_link_libraries(junction_behaviour_sampler_test PRIVATE junction_core_lib)
set_target_properties(junction_behaviour_sampler_test PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")
if(MSVC)
  target_compile_options(junction_behaviour_sampler_test PRIVATE /W4 /fp:strict)
else()
  target_compile_options(junction_behaviour_sampler_test PRIVATE -Wall -Wextra -Wpedantic -fno-fast-math -ffp-contract=off)
endif()

# closed_loop.vehicle_variants: the resolver and class sizes (research/corridor-native-vehicle-variants.test.mjs).
add_executable(junction_vehicle_variants_test world/smoke/vehicle_variants_test.cpp)
target_compile_features(junction_vehicle_variants_test PRIVATE cxx_std_17)
target_link_libraries(junction_vehicle_variants_test PRIVATE junction_core_lib)
target_include_directories(junction_vehicle_variants_test PRIVATE third_party/yyjson)
set_target_properties(junction_vehicle_variants_test PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")
if(MSVC)
  target_compile_options(junction_vehicle_variants_test PRIVATE /W4 /fp:strict)
else()
  target_compile_options(junction_vehicle_variants_test PRIVATE -Wall -Wextra -Wpedantic -fno-fast-math -ffp-contract=off)
endif()

# v10 T1: native checks of the motorcycle-lateral zone derivation (research/v10/moto-lateral-derive.test.mjs).
add_executable(junction_moto_lateral_test world/smoke/moto_lateral_test.cpp)
target_compile_features(junction_moto_lateral_test PRIVATE cxx_std_17)
target_link_libraries(junction_moto_lateral_test PRIVATE junction_core_lib)
set_target_properties(junction_moto_lateral_test PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")
if(MSVC)
  target_compile_options(junction_moto_lateral_test PRIVATE /W4 /fp:strict)
else()
  target_compile_options(junction_moto_lateral_test PRIVATE -Wall -Wextra -Wpedantic -fno-fast-math -ffp-contract=off)
endif()

# v0.7 T3: forks a World carrying pedestrian_crowd walkers and compares it with the original (research/corridor-native-v07-crowd.test.mjs).
add_executable(junction_crowd_fork_check cli/crowd_fork_check.cpp)
target_compile_features(junction_crowd_fork_check PRIVATE cxx_std_17)
target_link_libraries(junction_crowd_fork_check PRIVATE junction_core_lib)
set_target_properties(junction_crowd_fork_check PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")

add_executable(junction_ragdoll_front_test world/smoke/ragdoll_front_test.cpp)
target_compile_features(junction_ragdoll_front_test PRIVATE cxx_std_17)
target_link_libraries(junction_ragdoll_front_test PRIVATE junction_core_lib)
set_target_properties(junction_ragdoll_front_test PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")

add_executable(junction_trailer_roll_test world/smoke/trailer_roll_test.cpp)
target_compile_features(junction_trailer_roll_test PRIVATE cxx_std_17)
target_link_libraries(junction_trailer_roll_test PRIVATE junction_core_lib)
set_target_properties(junction_trailer_roll_test PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")

add_executable(junction_articulated_static_tilt_test world/smoke/articulated_static_tilt_test.cpp)
target_compile_features(junction_articulated_static_tilt_test PRIVATE cxx_std_17)
target_link_libraries(junction_articulated_static_tilt_test PRIVATE junction_core_lib)
set_target_properties(junction_articulated_static_tilt_test PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")

add_executable(junction_campbell_fork_test world/smoke/campbell_fork_test.cpp)
target_compile_features(junction_campbell_fork_test PRIVATE cxx_std_17)
target_link_libraries(junction_campbell_fork_test PRIVATE junction_core_lib)
set_target_properties(junction_campbell_fork_test PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")

add_executable(junction_canroad_replay cli/canroad_replay.cpp)
target_compile_features(junction_canroad_replay PRIVATE cxx_std_17)
target_link_libraries(junction_canroad_replay PRIVATE junction_core_lib)
set_target_properties(junction_canroad_replay PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")

add_executable(junction_tractor_axle_load_test world/smoke/tractor_axle_load_test.cpp)
target_compile_features(junction_tractor_axle_load_test PRIVATE cxx_std_17)
target_link_libraries(junction_tractor_axle_load_test PRIVATE junction_core_lib)
set_target_properties(junction_tractor_axle_load_test PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")

add_executable(junction_wreck_skid_test world/smoke/wreck_skid_test.cpp)
target_compile_features(junction_wreck_skid_test PRIVATE cxx_std_17)
target_link_libraries(junction_wreck_skid_test PRIVATE junction_core_lib)
set_target_properties(junction_wreck_skid_test PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")

add_executable(junction_guardrail_dynamics_test world/smoke/guardrail_dynamics_test.cpp)
target_compile_features(junction_guardrail_dynamics_test PRIVATE cxx_std_17)
target_link_libraries(junction_guardrail_dynamics_test PRIVATE junction_core_lib)
set_target_properties(junction_guardrail_dynamics_test PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")

add_executable(junction_hitch_stop_test world/smoke/hitch_stop_test.cpp)
target_compile_features(junction_hitch_stop_test PRIVATE cxx_std_17)
target_link_libraries(junction_hitch_stop_test PRIVATE junction_core_lib)
set_target_properties(junction_hitch_stop_test PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")

add_executable(junction_front_planform_test world/smoke/front_planform_test.cpp)
target_compile_features(junction_front_planform_test PRIVATE cxx_std_17)
target_link_libraries(junction_front_planform_test PRIVATE junction_core_lib)
set_target_properties(junction_front_planform_test PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")

add_executable(junction_breakaway_group_test world/smoke/breakaway_group_test.cpp)
target_compile_features(junction_breakaway_group_test PRIVATE cxx_std_17)
target_link_libraries(junction_breakaway_group_test PRIVATE junction_core_lib)
set_target_properties(junction_breakaway_group_test PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")

add_executable(junction_pole_ground_test world/smoke/pole_ground_test.cpp)
target_compile_features(junction_pole_ground_test PRIVATE cxx_std_17)
target_link_libraries(junction_pole_ground_test PRIVATE junction_core_lib)
set_target_properties(junction_pole_ground_test PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")

# v0.8 T7: one yyjson static library shared by the meso and macro libraries, so a binary that links both (the hybrid CLI) has one copy of
# the yyjson symbols. Same compile options as before; junction_core_lib keeps its own copy and is never linked together with them (plan D1, D20).
add_library(junction_yyjson STATIC third_party/yyjson/yyjson.c)
target_include_directories(junction_yyjson PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/third_party/yyjson")
set_target_properties(junction_yyjson PROPERTIES POSITION_INDEPENDENT_CODE ON)
if(NOT MSVC)
  target_compile_options(junction_yyjson PRIVATE -fno-fast-math -ffp-contract=off)
endif()

# v0.8 T5 and T7: macroscopic (CTM) library and command line; handoff.cpp (T7) joins it to the meso library. Does not link junction_core_lib.
add_library(junction_macro_lib STATIC
  macro/ctm.cpp
  macro/node_model.cpp
  macro/handoff.cpp)
target_link_libraries(junction_macro_lib PUBLIC junction_meso_lib junction_yyjson)
target_compile_features(junction_macro_lib PUBLIC cxx_std_17)
target_include_directories(junction_macro_lib PUBLIC
  "${CMAKE_CURRENT_SOURCE_DIR}"
  "${CMAKE_CURRENT_SOURCE_DIR}/third_party/yyjson")
set_target_properties(junction_macro_lib PROPERTIES POSITION_INDEPENDENT_CODE ON)
add_executable(junction_macro_cli cli/macro_cli.cpp)
target_link_libraries(junction_macro_cli PRIVATE junction_macro_lib)
set_target_properties(junction_macro_cli PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")
if(MSVC)
  target_compile_options(junction_macro_lib PRIVATE /W4 /fp:strict)
  target_compile_options(junction_macro_cli PRIVATE /W4 /fp:strict)
else()
  target_compile_options(junction_macro_lib PRIVATE $<$<COMPILE_LANGUAGE:CXX>:-Wall -Wextra -Wpedantic> -fno-fast-math -ffp-contract=off)
  target_compile_options(junction_macro_cli PRIVATE -Wall -Wextra -Wpedantic -fno-fast-math -ffp-contract=off)
endif()

# v0.8 T2: meso LTM library (own yyjson, no junction_core_lib: plan D1, D20) and CLI; `--target junction_meso_cli` builds it alone.
add_library(junction_meso_lib STATIC meso/json.cpp meso/sha256.cpp meso/meso_ltm.cpp meso/meso_case.cpp)
target_compile_features(junction_meso_lib PUBLIC cxx_std_17)
target_include_directories(junction_meso_lib PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}" "${CMAKE_CURRENT_SOURCE_DIR}/third_party/yyjson")
target_link_libraries(junction_meso_lib PUBLIC junction_yyjson)
if(NOT MSVC)
  target_compile_options(junction_meso_lib PRIVATE $<$<COMPILE_LANGUAGE:CXX>:-Wall -Wextra -Wpedantic> -fno-fast-math -ffp-contract=off)
endif()
add_executable(junction_meso_cli cli/meso_cli.cpp)
target_link_libraries(junction_meso_cli PRIVATE junction_meso_lib)
set_target_properties(junction_meso_cli PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")

add_executable(junction_human_body_test world/smoke/human_body_test.cpp)
target_compile_features(junction_human_body_test PRIVATE cxx_std_17)
target_link_libraries(junction_human_body_test PRIVATE junction_core_lib)
set_target_properties(junction_human_body_test PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/$<0:>")
