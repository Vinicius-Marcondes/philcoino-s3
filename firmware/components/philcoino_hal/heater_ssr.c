#include "heater_ssr.h"

#include "driver/gpio.h"
#include "esp_log.h"
#include "pins.h"

static const char *TAG = "heater";

static bool s_on;

esp_err_t heater_ssr_init(void)
{
    /* Order matters. Configure with a pull-down so the pad is defined the
     * instant the peripheral takes it over, then drive low explicitly, then
     * log. Nothing between those steps can turn the element on. */
    const gpio_config_t cfg = {
        .pin_bit_mask = BIT64(PIN_HEATER_SSR),
        .mode         = GPIO_MODE_OUTPUT,
        .pull_down_en = GPIO_PULLDOWN_ENABLE,
        .pull_up_en   = GPIO_PULLUP_DISABLE,
        .intr_type    = GPIO_INTR_DISABLE,
    };
    const esp_err_t err = gpio_config(&cfg);
    if (err != ESP_OK) {
        return err;
    }

    gpio_set_level(PIN_HEATER_SSR, 0);
    s_on = false;

    ESP_LOGI(TAG, "SSR on GPIO%d, driven LOW", PIN_HEATER_SSR);
    return ESP_OK;
}

void heater_ssr_set(bool on)
{
    /* Written unconditionally rather than only on change. The cost is one
     * register write per 10 ms tick, and the benefit is that a fault path
     * re-asserting "off" every pass actually re-asserts it — even if some
     * other code path has corrupted the pin state behind our back. */
    gpio_set_level(PIN_HEATER_SSR, on ? 1 : 0);
    s_on = on;
}

bool heater_ssr_get(void)
{
    return s_on;
}
