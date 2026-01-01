cmake_minimum_required(VERSION 3.18)
project(JunctionLibsumo LANGUAGES CXX)

set(SUMO_ROOT "$ENV{SUMO_HOME}" CACHE PATH "SUMO SDK root containing include and bin")
find_path(SUMO_INCLUDE_DIR libsumo/Simulation.h
  HINTS "${SUMO_ROOT}/include" "${SUMO_ROOT}/src" REQUIRED)
find_library(SUMO_LIBRARY NAMES libsumocpp sumocpp
  HINTS "${SUMO_ROOT}/bin" "${SUMO_ROOT}/lib" REQUIRED)

add_executable(junction-libsumo main.cpp)
target_compile_features(junction-libsumo PRIVATE cxx_std_17)
target_include_directories(junction-libsumo PRIVATE "${SUMO_INCLUDE_DIR}")
target_link_libraries(junction-libsumo PRIVATE "${SUMO_LIBRARY}")

if(WIN32)
  target_link_libraries(junction-libsumo PRIVATE psapi)
endif()

if(WIN32 AND IS_DIRECTORY "${SUMO_ROOT}/bin")
  file(GLOB SUMO_RUNTIME_DLLS CONFIGURE_DEPENDS "${SUMO_ROOT}/bin/*.dll")
  if(SUMO_RUNTIME_DLLS)
    add_custom_command(TARGET junction-libsumo POST_BUILD
      COMMAND ${CMAKE_COMMAND} -E copy_if_different ${SUMO_RUNTIME_DLLS} "$<TARGET_FILE_DIR:junction-libsumo>"
      COMMENT "Stage the SUMO SDK runtime DLLs next to the executable"
      VERBATIM)
  endif()
endif()
