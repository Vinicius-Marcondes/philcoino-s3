/* The NVS half of the journal link — see journal_link.h.
 *
 * Two strings under their own keys in the config namespace. Written only on
 * PUT /api/journal, which is rare: an NVS write disables the flash cache, and
 * that is safe only because the zero-cross ISR is IRAM-resident. */

#include "journal_link_store.h"

#include <string.h>

#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "nvs.h"

static const char *TAG = "journal";

#define NVS_NAMESPACE "philcoino"
#define KEY_URL       "journal_url"
#define KEY_TOKEN     "journal_token"

static journal_link_t    s_link;
static SemaphoreHandle_t s_lock;

static void read_str(nvs_handle_t h, const char *key, char *out, size_t cap)
{
    size_t len = cap;
    if (nvs_get_str(h, key, out, &len) != ESP_OK) out[0] = '\0';
}

esp_err_t journal_link_init(void)
{
    s_lock = xSemaphoreCreateMutex();
    if (s_lock == NULL) return ESP_ERR_NO_MEM;

    memset(&s_link, 0, sizeof(s_link));
    nvs_handle_t h;
    if (nvs_open(NVS_NAMESPACE, NVS_READONLY, &h) == ESP_OK) {
        journal_link_t stored = { 0 };
        read_str(h, KEY_URL, stored.url, sizeof(stored.url));
        read_str(h, KEY_TOKEN, stored.token, sizeof(stored.token));
        nvs_close(h);
        /* Re-validated on the way in: an entry this build cannot use reads as
         * unlinked rather than being handed to every page that asks. */
        if (journal_link_normalise(&stored)) {
            s_link = stored;
        } else {
            ESP_LOGW(TAG, "stored journal link is malformed; ignoring it");
        }
    }
    ESP_LOGI(TAG, "journal %s", s_link.url[0] ? s_link.url : "not linked");
    return ESP_OK;
}

void journal_link_get(journal_link_t *out)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    *out = s_link;
    xSemaphoreGive(s_lock);
}

esp_err_t journal_link_save(const journal_link_t *l)
{
    nvs_handle_t h;
    esp_err_t err = nvs_open(NVS_NAMESPACE, NVS_READWRITE, &h);
    if (err != ESP_OK) return err;
    err = nvs_set_str(h, KEY_URL, l->url);
    if (err == ESP_OK) err = nvs_set_str(h, KEY_TOKEN, l->token);
    if (err == ESP_OK) err = nvs_commit(h);
    nvs_close(h);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "save failed: %s", esp_err_to_name(err));
        return err;
    }
    /* RAM follows only a write that landed, so GET never reports a link the
     * next boot will not have. */
    xSemaphoreTake(s_lock, portMAX_DELAY);
    s_link = *l;
    xSemaphoreGive(s_lock);
    return ESP_OK;
}
