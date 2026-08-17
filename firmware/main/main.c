/* Philcoino-S3 — entry point.
 *
 * Storage first, then the machine on core 0. Networking (core 1) is added in
 * the next step; the machine is deliberately able to run without it.
 * See docs/02-firmware.md for the task and core allocation.
 */

#include "config_store.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "hal.h"
#include "machine.h"
#include "sdkconfig.h"

static const char *TAG = "main";

void app_main(void)
{
    ESP_LOGI(TAG, "philcoino-s3 starting");

    ESP_ERROR_CHECK(config_store_init());
    ESP_ERROR_CHECK(hal_init());
    ESP_ERROR_CHECK(machine_start());

    /* Temporary: prove the control loop and simulator work over the USB
     * console before any networking exists. Removed once telemetry is live. */
    for (;;) {
        machine_snapshot_t s;
        machine_get_snapshot(&s);
        ESP_LOGI(TAG, "%-5s brew=%6.2f steam=%6.2f set=%6.2f duty=%.2f pump=%3u w=%6.2f",
                 machine_mode_str(s.mode), s.brew_c, s.steam_c, s.setpoint_c,
                 s.heater_duty, s.pump_pct, s.weight_g);
        vTaskDelay(pdMS_TO_TICKS(1000));
    }
}
