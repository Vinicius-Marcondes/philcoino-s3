/* Philcoino-S3 — entry point.
 *
 * Storage, then the machine on core 0, then networking on core 1. The machine
 * is started before the network and does not depend on it: a Wi-Fi outage must
 * never stop the boiler being controlled.
 *
 * See docs/02-firmware.md for the task and core allocation.
 */

#include "api.h"
#include "config_store.h"
#include "journal_link_store.h"
#include "esp_app_desc.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "phal.h"
#include "machine.h"
#include "sdkconfig.h"

static const char *TAG = "main";

void app_main(void)
{
    /* What is actually running, first line out of the boot. The serial console
     * is the one place this can be read without a working network, which is
     * exactly the situation you are in when a flash has gone wrong. `version`
     * comes from firmware/version.txt via PROJECT_VER — see scripts/version.sh
     * and docs/08-releases.md for what its parts mean. */
    const esp_app_desc_t *desc = esp_app_get_description();
    ESP_LOGI(TAG, "philcoino-s3 %s starting (built %s %s, idf %s)",
             desc->version, desc->date, desc->time, desc->idf_ver);
#if CONFIG_PHILCOINO_SIM
    ESP_LOGW(TAG, "SIMULATOR BUILD — no peripherals are driven");
#endif

    ESP_ERROR_CHECK(config_store_init());
    ESP_ERROR_CHECK(journal_link_init());
    ESP_ERROR_CHECK(phal_init());
    ESP_ERROR_CHECK(machine_start());

    ESP_ERROR_CHECK(net_start());
    if (!net_wait_connected(30000)) {
        /* Carry on regardless. The machine works without a network; the app
         * just cannot see it until Wi-Fi returns, and the station will keep
         * retrying in the background. */
        ESP_LOGW(TAG, "no wifi yet — continuing, will keep retrying");
    }

    httpd_handle_t server = NULL;
    ESP_ERROR_CHECK(http_api_start(&server));
    ESP_ERROR_CHECK(ws_telemetry_start(server));
    ESP_ERROR_CHECK(ota_register(server));

    /* LAST, and not error-checked, for two separate reasons.
     *
     * Last: it registers a wildcard catch-all, and the server's duplicate
     * check runs the wildcard matcher over the existing table — so anything
     * registered after it comes back ESP_ERR_HTTPD_HANDLER_EXISTS. Any future
     * route goes ABOVE this line.
     *
     * Not checked: the web UI is a convenience. A missing or corrupt `web`
     * partition must not stop a machine that heats water from being
     * controlled. */
    (void)web_ui_start(server);

    ESP_LOGI(TAG, "ready: http://%s.local/", CONFIG_PHILCOINO_HOSTNAME);

    /* Everything above is up, so an image pushed over the air has proved it
     * boots. Confirming here cancels the bootloader's rollback; NOT reaching
     * here — because any ESP_ERROR_CHECK above aborted — is what puts the
     * previous firmware back on the next reset. See ota.c. */
    ota_mark_valid();
}
