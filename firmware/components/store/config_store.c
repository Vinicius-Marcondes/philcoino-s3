#include "config_store.h"

#include <string.h>

#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "nvs.h"
#include "nvs_flash.h"

static const char *TAG = "config";

#define NVS_NAMESPACE "philcoino"
#define NVS_KEY       "cfg"

static philcoino_config_t s_cfg;
static SemaphoreHandle_t  s_lock;

esp_err_t config_store_init(void)
{
    s_lock = xSemaphoreCreateMutex();
    if (s_lock == NULL) {
        return ESP_ERR_NO_MEM;
    }

    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_LOGW(TAG, "nvs needs erasing (%s)", esp_err_to_name(err));
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    if (err != ESP_OK) {
        return err;
    }

    config_set_defaults(&s_cfg);

    nvs_handle_t h;
    err = nvs_open(NVS_NAMESPACE, NVS_READONLY, &h);
    if (err == ESP_OK) {
        size_t size = sizeof(s_cfg);
        philcoino_config_t stored;
        err = nvs_get_blob(h, NVS_KEY, &stored, &size);
        if (err == ESP_OK && size == sizeof(stored)) {
            s_cfg = stored;
            ESP_LOGI(TAG, "loaded config from nvs");
        } else if (err == ESP_ERR_NVS_NOT_FOUND) {
            ESP_LOGI(TAG, "no stored config, using defaults");
        } else {
            /* Wrong size means the struct changed since this was written.
             * Defaults are already in place; the next save rewrites it. */
            ESP_LOGW(TAG, "ignoring stored config (%s, %u bytes)",
                     esp_err_to_name(err), (unsigned)size);
        }
        nvs_close(h);
    } else if (err != ESP_ERR_NVS_NOT_FOUND) {
        ESP_LOGW(TAG, "nvs_open failed: %s", esp_err_to_name(err));
    }

    config_clamp(&s_cfg);
    return ESP_OK;
}

void config_store_get(philcoino_config_t *out)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    *out = s_cfg;
    xSemaphoreGive(s_lock);
}

esp_err_t config_store_save(const philcoino_config_t *cfg)
{
    philcoino_config_t next = *cfg;
    config_clamp(&next);

    xSemaphoreTake(s_lock, portMAX_DELAY);
    s_cfg = next;
    xSemaphoreGive(s_lock);

    nvs_handle_t h;
    esp_err_t err = nvs_open(NVS_NAMESPACE, NVS_READWRITE, &h);
    if (err != ESP_OK) {
        return err;
    }
    err = nvs_set_blob(h, NVS_KEY, &next, sizeof(next));
    if (err == ESP_OK) {
        err = nvs_commit(h);
    }
    nvs_close(h);

    if (err != ESP_OK) {
        ESP_LOGE(TAG, "save failed: %s", esp_err_to_name(err));
    }
    return err;
}
