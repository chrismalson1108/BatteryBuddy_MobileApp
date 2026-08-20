/*
 * BatteryBuddy firmware — entry point.
 *
 * Flash this to a DevKitC with nothing else attached and the phone app will
 * find it, connect, read device info and config, stream telemetry, and pull
 * crank events. That is deliberate: it proves the whole link before the sensor
 * board exists. Attach the real board and the same firmware switches to real
 * measurements with no code change.
 */

#include "bb_ble.h"
#include "bb_sensors.h"
#include "bb_state.h"

#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "batterybuddy";

/* Telemetry notify rate. 5 Hz is comfortable for a human watching a gauge and
 * leaves the radio idle most of the time; the app can change it with
 * BB_CMD_SET_STREAM_RATE. */
#define TELEMETRY_PERIOD_MS 200

void app_main(void)
{
    ESP_LOGI(TAG, "BatteryBuddy firmware 0.9.0, contract v%d", BB_CONTRACT_VERSION);

    bb_state_init();
    bb_sensors_start();
    bb_ble_start();

    ESP_LOGI(TAG, "%s — waiting for a phone",
             bb_sensors_hardware_present() ? "sensor board attached" : "SIMULATED sensors");

    TickType_t next = xTaskGetTickCount();
    for (;;) {
        vTaskDelayUntil(&next, pdMS_TO_TICKS(TELEMETRY_PERIOD_MS));
        if (bb_ble_connected()) bb_ble_notify_telemetry();
    }
}
