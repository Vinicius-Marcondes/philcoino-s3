idf_component_register(
    SRCS "net.c" "json.c" "http_api.c" "ws_telemetry.c" "web_ui.c" "ota.c"
    INCLUDE_DIRS "include"
    REQUIRES store machine philcoino_hal esp_wifi esp_netif esp_event esp_http_server spiffs app_update esp_partition esp_timer
)
