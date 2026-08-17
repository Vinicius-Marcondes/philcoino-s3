# CONFIG_PHILCOINO_SIM selects the implementation at build time.
# Pattern follows examples/peripherals/analog_comparator/main/CMakeLists.txt.
#
# max6675_decode.c is pure and builds either way — host-tests/ compiles it too.

set(srcs "max6675_decode.c" "psm.c" "scale_filter.c")

if(CONFIG_PHILCOINO_SIM)
    list(APPEND srcs "hal_sim.c" "sim_model.c")
else()
    list(APPEND srcs "hal_real.c" "max6675.c" "heater_ssr.c" "ac_dimmer.c" "hx711.c")
    if(CONFIG_PHILCOINO_FAULT_INJECT)
        list(APPEND srcs "zc_probe.c")     # commissioning diagnostic only
    endif()
endif()

idf_component_register(
    SRCS "${srcs}"
    INCLUDE_DIRS "include"
    REQUIRES esp_timer esp_driver_gpio store
)
