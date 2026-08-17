#include "zc_probe.h"

#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "ac_dimmer.h"
#include "pins.h"

static const char *TAG = "zc_probe";

/* Written from the ISR, read after it is removed. volatile because the
 * compiler cannot see the ISR writing them. */
static volatile uint32_t s_rising;
static volatile uint32_t s_falling;
static volatile int64_t  s_last_rise_us;
static volatile int64_t  s_last_any_us;
static volatile uint64_t s_high_sum_us;
static volatile uint32_t s_high_n;
static volatile uint64_t s_gap_sum_us;
static volatile uint32_t s_gap_n;
static volatile uint32_t s_gap_min_us;
static volatile uint32_t s_gap_max_us;

/* IRAM: the probe runs while the rest of the system is live, and an NVS commit
 * would otherwise stall this handler and corrupt the timing it is measuring. */
static void IRAM_ATTR probe_isr(void *arg)
{
    (void)arg;
    const int64_t now = esp_timer_get_time();
    const int lvl = gpio_get_level(PIN_DIMMER_ZC);

    if (lvl) {
        s_rising++;
        if (s_last_rise_us > 0) {
            const uint32_t gap = (uint32_t)(now - s_last_rise_us);
            /* Ignore absurd gaps from the first edge or a missed one. */
            if (gap < 100000u) {
                s_gap_sum_us += gap;
                s_gap_n++;
                if (gap < s_gap_min_us || s_gap_min_us == 0) s_gap_min_us = gap;
                if (gap > s_gap_max_us) s_gap_max_us = gap;
            }
        }
        s_last_rise_us = now;
    } else {
        s_falling++;
        /* Falling right after a rise gives the high-time, i.e. pulse width. */
        if (s_last_rise_us > 0) {
            const uint32_t high = (uint32_t)(now - s_last_rise_us);
            if (high < 100000u) {
                s_high_sum_us += high;
                s_high_n++;
            }
        }
    }
    s_last_any_us = now;
}

esp_err_t zc_probe_run(uint32_t window_ms, zc_stats_t *out)
{
    if (out == NULL) {
        return ESP_ERR_INVALID_ARG;
    }

    const gpio_config_t cfg = {
        .pin_bit_mask = BIT64(PIN_DIMMER_ZC),
        .mode         = GPIO_MODE_INPUT,
        /* No pull needed: this board's ZC output drives both directions, tested
         * with and without. A pull-up also skews the measured pulse width
         * (482 us with, 538 us without), so leave the line alone.
         *
         * If a future probe reports NO edges, the first thing to check is not
         * the wiring but whether the PUMP SWITCH is on — the dimmer's mains
         * sense sits downstream of it, so with the switch off there are simply
         * no zero crossings to detect. That is what a zero reading meant here. */
        .pull_up_en   = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type    = GPIO_INTR_ANYEDGE,
    };
    esp_err_t err = gpio_config(&cfg);
    if (err != ESP_OK) {
        return err;
    }

    s_rising = s_falling = 0;
    s_last_rise_us = s_last_any_us = 0;
    s_high_sum_us = s_gap_sum_us = 0;
    s_high_n = s_gap_n = 0;
    s_gap_min_us = s_gap_max_us = 0;

    /* The service may already exist if the dimmer driver installed it. */
    err = gpio_install_isr_service(ESP_INTR_FLAG_IRAM);
    if (err != ESP_OK && err != ESP_ERR_INVALID_STATE) {
        return err;
    }
    err = gpio_isr_handler_add(PIN_DIMMER_ZC, probe_isr, NULL);
    if (err != ESP_OK) {
        return err;
    }

    vTaskDelay(pdMS_TO_TICKS(window_ms));

    /* Hand the pin back to the dimmer. gpio_isr_handler_remove() alone would
     * leave NO handler on the ZC line: the triac would never fire again and
     * zc_lost would latch the moment anything tried to pump — a diagnostic that
     * silently breaks the pump until reboot. Learned the hard way. */
    gpio_isr_handler_remove(PIN_DIMMER_ZC);
    const esp_err_t rearm = ac_dimmer_zc_rearm();
    if (rearm != ESP_OK) {
        ESP_LOGE(TAG, "FAILED to hand the ZC pin back to the dimmer: %s — "
                      "the pump will not run until reboot", esp_err_to_name(rearm));
        return rearm;
    }

    const uint32_t edges = s_rising + s_falling;
    out->rising       = s_rising;
    out->falling      = s_falling;
    out->edges_per_s  = (float)edges * 1000.0f / (float)window_ms;
    out->high_us_mean = s_high_n ? (uint32_t)(s_high_sum_us / s_high_n) : 0;
    out->gap_us_mean  = s_gap_n  ? (uint32_t)(s_gap_sum_us / s_gap_n)   : 0;
    out->gap_us_min   = s_gap_min_us;
    out->gap_us_max   = s_gap_max_us;
    out->present      = edges > 0;

    ESP_LOGI(TAG, "%.1f edges/s (r=%u f=%u) high=%uus gap=%uus [%u..%u]",
             (double)out->edges_per_s, (unsigned)out->rising, (unsigned)out->falling,
             (unsigned)out->high_us_mean, (unsigned)out->gap_us_mean,
             (unsigned)out->gap_us_min, (unsigned)out->gap_us_max);
    return ESP_OK;
}
