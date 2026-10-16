idf_component_register(
    SRCS "machine.c" "temp_bangbang.c" "temp_pid.c" "safety.c" "shot.c" "recipe.c" "pump_pressure.c" "pressure_ramp.c" "steam_fill.c" "cooldown.c"
    INCLUDE_DIRS "include"
    REQUIRES store philcoino_hal esp_timer esp_system
)
