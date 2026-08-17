idf_component_register(
    SRCS "config.c" "config_store.c"
    INCLUDE_DIRS "include"
    REQUIRES nvs_flash
)
