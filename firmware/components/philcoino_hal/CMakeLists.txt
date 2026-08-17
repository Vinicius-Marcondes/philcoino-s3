# CONFIG_PHILCOINO_SIM selects the implementation at build time.
# Pattern follows examples/peripherals/analog_comparator/main/CMakeLists.txt.

set(srcs "")

if(CONFIG_PHILCOINO_SIM)
    list(APPEND srcs "hal_sim.c" "sim_model.c")
else()
    list(APPEND srcs "hal_real.c")
endif()

idf_component_register(
    SRCS "${srcs}"
    INCLUDE_DIRS "include"
    REQUIRES esp_timer
)
