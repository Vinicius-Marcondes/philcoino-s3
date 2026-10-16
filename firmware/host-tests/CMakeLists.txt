# Native tests for the pure logic in the firmware — no ESP-IDF, no hardware.
#
#   cmake -B build && cmake --build build && ctest --test-dir build --output-on-failure
#
# Only files that are genuinely free of ESP-IDF dependencies can be listed here.
# That constraint is why config.c is split from config_store.c.

cmake_minimum_required(VERSION 3.16)
project(philcoino_host_tests C)

set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)

add_compile_options(-Wall -Wextra -Werror)

enable_testing()

set(STORE_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../components/store)
set(HAL_DIR   ${CMAKE_CURRENT_SOURCE_DIR}/../components/philcoino_hal)

add_executable(test_config
    test_config.c
    ${STORE_DIR}/config.c
)
target_include_directories(test_config PRIVATE ${STORE_DIR}/include)
target_link_libraries(test_config PRIVATE m)
add_test(NAME config COMMAND test_config)

add_executable(test_journal_link
    test_journal_link.c
    ${STORE_DIR}/journal_link.c
)
target_include_directories(test_journal_link PRIVATE ${STORE_DIR}/include)
add_test(NAME journal_link COMMAND test_journal_link)

add_executable(test_boiler
    test_boiler.c
    ${HAL_DIR}/sim_model.c
)
target_include_directories(test_boiler PRIVATE ${HAL_DIR}/include)
target_link_libraries(test_boiler PRIVATE m)
add_test(NAME boiler COMMAND test_boiler)

set(MACHINE_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../components/machine)

add_executable(test_max6675
    test_max6675.c
    ${HAL_DIR}/max6675_decode.c
)
target_include_directories(test_max6675 PRIVATE ${HAL_DIR}/include)
target_link_libraries(test_max6675 PRIVATE m)
add_test(NAME max6675 COMMAND test_max6675)

add_executable(test_safety
    test_safety.c
    ${MACHINE_DIR}/safety.c
)
# config.h too: the ceilings must be checked against the setpoint clamps
target_include_directories(test_safety PRIVATE ${MACHINE_DIR}/include ${STORE_DIR}/include)
target_link_libraries(test_safety PRIVATE m)
add_test(NAME safety COMMAND test_safety)

add_executable(test_steam_fill
    test_steam_fill.c
    ${MACHINE_DIR}/steam_fill.c
    ${STORE_DIR}/config.c
)
target_include_directories(test_steam_fill PRIVATE ${MACHINE_DIR}/include ${STORE_DIR}/include)
target_link_libraries(test_steam_fill PRIVATE m)
add_test(NAME steam_fill COMMAND test_steam_fill)

add_executable(test_cooldown
    test_cooldown.c
    ${MACHINE_DIR}/cooldown.c
)
target_include_directories(test_cooldown PRIVATE ${MACHINE_DIR}/include)
target_link_libraries(test_cooldown PRIVATE m)
add_test(NAME cooldown COMMAND test_cooldown)

add_executable(test_pid
    test_pid.c
    ${MACHINE_DIR}/temp_pid.c
    ${STORE_DIR}/config.c
)
target_include_directories(test_pid PRIVATE ${MACHINE_DIR}/include ${STORE_DIR}/include)
target_link_libraries(test_pid PRIVATE m)
add_test(NAME pid COMMAND test_pid)

add_executable(test_psm
    test_psm.c
    ${HAL_DIR}/psm.c
)
target_include_directories(test_psm PRIVATE ${HAL_DIR}/include)
add_test(NAME psm COMMAND test_psm)

add_executable(test_shot
    test_shot.c
    ${MACHINE_DIR}/shot.c
    ${MACHINE_DIR}/recipe.c
    ${MACHINE_DIR}/pressure_ramp.c
    ${STORE_DIR}/config.c
)
target_include_directories(test_shot PRIVATE ${MACHINE_DIR}/include ${STORE_DIR}/include)
target_link_libraries(test_shot PRIVATE m)
add_test(NAME shot COMMAND test_shot)

add_executable(test_pump_pressure
    test_pump_pressure.c
    ${MACHINE_DIR}/pump_pressure.c
)
target_include_directories(test_pump_pressure PRIVATE ${MACHINE_DIR}/include)
target_link_libraries(test_pump_pressure PRIVATE m)
add_test(NAME pump_pressure COMMAND test_pump_pressure)

add_executable(test_pressure_ramp
    test_pressure_ramp.c
    ${MACHINE_DIR}/pressure_ramp.c
)
target_include_directories(test_pressure_ramp PRIVATE ${MACHINE_DIR}/include)
target_link_libraries(test_pressure_ramp PRIVATE m)
add_test(NAME pressure_ramp COMMAND test_pressure_ramp)

add_executable(test_pressure
    test_pressure.c
    ${HAL_DIR}/pressure_decode.c
)
target_include_directories(test_pressure PRIVATE ${HAL_DIR}/include)
target_link_libraries(test_pressure PRIVATE m)
add_test(NAME pressure COMMAND test_pressure)

add_executable(test_scale
    test_scale.c
    ${HAL_DIR}/scale_filter.c
)
target_include_directories(test_scale PRIVATE ${HAL_DIR}/include)
target_link_libraries(test_scale PRIVATE m)
add_test(NAME scale COMMAND test_scale)

add_executable(test_recipe
    test_recipe.c
    ${MACHINE_DIR}/recipe.c
    ${MACHINE_DIR}/pressure_ramp.c
    ${MACHINE_DIR}/pump_pressure.c
    ${MACHINE_DIR}/shot.c
    ${STORE_DIR}/config.c
)
target_include_directories(test_recipe PRIVATE ${MACHINE_DIR}/include ${STORE_DIR}/include)
target_link_libraries(test_recipe PRIVATE m)
add_test(NAME recipe COMMAND test_recipe)
