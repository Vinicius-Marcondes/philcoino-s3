/* Wi-Fi station and mDNS.
 *
 * The event handlers here are deliberately trivial. esp_event_loop_create_default()
 * hardcodes task_core_id = 0 with no Kconfig escape, so these callbacks run on
 * the machine-control core no matter what CONFIG_ESP_WIFI_TASK_PINNED_TO_CORE_1
 * says. Anything expensive would steal time from the control loop.
 */

#include "api.h"

#include <string.h>

#include "esp_app_desc.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "mdns.h"
#include "sdkconfig.h"

/* Wi-Fi transmit power, in 0.25 dBm units: 40 == 10 dBm. Range [8, 84].
 * See the rationale where it is applied in net_start(). */
#define WIFI_TX_POWER_QDBM 40

static const char *TAG = "net";

#define CONNECTED_BIT BIT0

static EventGroupHandle_t s_events;

static void on_wifi_event(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    (void)arg; (void)base; (void)data;

    if (id == WIFI_EVENT_STA_START || id == WIFI_EVENT_STA_DISCONNECTED) {
        if (id == WIFI_EVENT_STA_DISCONNECTED) {
            xEventGroupClearBits(s_events, CONNECTED_BIT);
        }
        esp_wifi_connect();
    }
}

static void on_ip_event(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    (void)arg; (void)base;

    if (id == IP_EVENT_STA_GOT_IP) {
        const ip_event_got_ip_t *e = (const ip_event_got_ip_t *)data;
        ESP_LOGI(TAG, "got ip " IPSTR, IP2STR(&e->ip_info.ip));
        xEventGroupSetBits(s_events, CONNECTED_BIT);
    }
}

static esp_err_t start_mdns(void)
{
    esp_err_t err = mdns_init();
    if (err != ESP_OK) {
        return err;
    }
    ESP_ERROR_CHECK(mdns_hostname_set(CONFIG_PHILCOINO_HOSTNAME));
    ESP_ERROR_CHECK(mdns_instance_name_set("Philcoino Espresso"));

    /* `fw` has been in docs/03-api.md's mDNS section since it was written and
     * was never actually published — harmless while every build reported a bare
     * git hash, worth closing now that a version means something. A browser
     * does not read this; a bench script deciding whether a machine on the
     * network is worth talking to does. */
    const esp_app_desc_t *desc = esp_app_get_description();
    mdns_txt_item_t txt[] = {
        {"dev", "philcoino-s3"},
        {"fw", desc->version},
    };
    ESP_ERROR_CHECK(mdns_service_add(NULL, "_http", "_tcp", 80,
                                     txt, sizeof(txt) / sizeof(txt[0])));

    ESP_LOGI(TAG, "mdns up: %s.local", CONFIG_PHILCOINO_HOSTNAME);
    return ESP_OK;
}

esp_err_t net_start(void)
{
    s_events = xEventGroupCreate();
    if (s_events == NULL) {
        return ESP_ERR_NO_MEM;
    }

    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_netif_create_default_wifi_sta();

    wifi_init_config_t init = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&init));

    ESP_ERROR_CHECK(esp_event_handler_instance_register(
        WIFI_EVENT, ESP_EVENT_ANY_ID, &on_wifi_event, NULL, NULL));
    ESP_ERROR_CHECK(esp_event_handler_instance_register(
        IP_EVENT, IP_EVENT_STA_GOT_IP, &on_ip_event, NULL, NULL));

    wifi_config_t cfg = { 0 };
    strlcpy((char *)cfg.sta.ssid, CONFIG_PHILCOINO_WIFI_SSID, sizeof(cfg.sta.ssid));
    strlcpy((char *)cfg.sta.password, CONFIG_PHILCOINO_WIFI_PASSWORD, sizeof(cfg.sta.password));

    if (cfg.sta.ssid[0] == '\0') {
        ESP_LOGE(TAG, "no SSID configured — run 'idf.py menuconfig' -> Philcoino");
    }

    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &cfg));
    ESP_ERROR_CHECK(esp_wifi_start());

    /* Turn the radio down. The board sits beside the router, so the default
     * 20 dBm is ~10x more power than the link needs, and every dB of it is paid
     * for in TX current spikes on a rail shared with the control electronics,
     * a few centimetres from an SSR and mains wiring.
     *
     * Units are 0.25 dBm, range [8, 84] == 2 to 20 dBm. Must come AFTER
     * esp_wifi_start(); called before it, the driver has no PHY to configure
     * and the value is silently discarded.
     *
     * The driver quantises to the levels the PHY actually supports, so the
     * readback is logged rather than assumed — raise WIFI_TX_POWER_QDBM if the
     * machine is ever moved away from the router. Not error-checked: a radio at
     * the wrong power still works, and this must not stop the machine coming
     * up. */
    if (esp_wifi_set_max_tx_power(WIFI_TX_POWER_QDBM) == ESP_OK) {
        int8_t got = 0;
        if (esp_wifi_get_max_tx_power(&got) == ESP_OK) {
            ESP_LOGI(TAG, "tx power set to %.2f dBm (asked %.2f)",
                     got / 4.0, WIFI_TX_POWER_QDBM / 4.0);
        }
    } else {
        ESP_LOGW(TAG, "could not set tx power — running at the default");
    }

    /* Power save OFF, and it has to be asked for. The docs long said this
     * firmware avoided power save by never calling esp_wifi_set_ps() — but the
     * IDF's station default is WIFI_PS_MIN_MODEM, so it was on all along. A
     * ping to a board beside the router ran 35-116 ms, the radio sleeping
     * between DTIM beacons. That is latency on every telemetry frame, and a
     * slower drain of every send the httpd task blocks on. Costs tens of mA
     * on a mains-powered machine. Not error-checked, like the tx power above:
     * a radio that dozes still works. */
    if (esp_wifi_set_ps(WIFI_PS_NONE) == ESP_OK) {
        ESP_LOGI(TAG, "wifi power save off");
    } else {
        ESP_LOGW(TAG, "could not disable wifi power save");
    }

    return start_mdns();
}

bool net_wait_connected(int timeout_ms)
{
    const EventBits_t bits = xEventGroupWaitBits(
        s_events, CONNECTED_BIT, pdFALSE, pdTRUE, pdMS_TO_TICKS(timeout_ms));
    return (bits & CONNECTED_BIT) != 0;
}
