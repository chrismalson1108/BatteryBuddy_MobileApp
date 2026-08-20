idf_component_register(
    SRCS "main.c" "bb_crc.c" "bb_state.c" "bb_ble.c" "bb_sensors.c"
    INCLUDE_DIRS "."
    REQUIRES bt nvs_flash driver esp_timer esp_hw_support
)
