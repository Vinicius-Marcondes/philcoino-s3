idf_component_register(
    SRCS "machine.c" "temp_bangbang.c" "safety.c"
    INCLUDE_DIRS "include"
    REQUIRES store philcoino_hal esp_timer esp_system
)
