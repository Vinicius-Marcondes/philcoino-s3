#include "hx711.h"

#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_rom_sys.h"
#include "freertos/FreeRTOS.h"
#include "pins.h"
#include "scale_filter.h"

static const char *TAG = "hx711";

/* Guards the clock burst. Disables interrupts on the calling core only, which
 * is why this driver runs on core 1 — the zero-cross ISR is on core 0. */
static portMUX_TYPE s_mux = portMUX_INITIALIZER_UNLOCKED;

static volatile uint32_t s_conversions;

/* Half-bit delay. The datasheet allows much faster, but the whole read is only
 * ~55 us either way and the margin against the 60 us power-down limit is what
 * matters, not speed. */
#define HALF_BIT_US 1

esp_err_t hx711_init(void)
{
    const gpio_config_t sck = {
        .pin_bit_mask = BIT64(PIN_HX711_SCK),
        .mode         = GPIO_MODE_OUTPUT,
        .intr_type    = GPIO_INTR_DISABLE,
    };
    esp_err_t err = gpio_config(&sck);
    if (err != ESP_OK) {
        return err;
    }

    /* Pull-up so an absent or unpowered module reads high — DOUT high means
     * "not ready", so a missing board simply never produces a conversion
     * rather than delivering noise that looks like a weight. */
    const gpio_config_t dt = {
        .pin_bit_mask = BIT64(PIN_HX711_DT),
        .mode         = GPIO_MODE_INPUT,
        .pull_up_en   = GPIO_PULLUP_ENABLE,
        .intr_type    = GPIO_INTR_DISABLE,
    };
    err = gpio_config(&dt);
    if (err != ESP_OK) {
        return err;
    }

    /* Clock low = chip awake. Held high it powers down. */
    gpio_set_level(PIN_HX711_SCK, 0);
    s_conversions = 0;

    ESP_LOGI(TAG, "HX711 dt=GPIO%d sck=GPIO%d, channel A gain 128",
             PIN_HX711_DT, PIN_HX711_SCK);
    return ESP_OK;
}

bool hx711_ready(void)
{
    return gpio_get_level(PIN_HX711_DT) == 0;
}

esp_err_t hx711_read(int32_t *out)
{
    if (out == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    if (!hx711_ready()) {
        return ESP_ERR_TIMEOUT;
    }

    uint32_t raw = 0;

    /* Everything from here to the exit must complete without a task switch:
     * a single PD_SCK pulse stretched past 60 us powers the chip down
     * mid-read, which corrupts the value AND resets the gain selection. */
    portENTER_CRITICAL(&s_mux);
    for (int i = 0; i < 24; i++) {
        gpio_set_level(PIN_HX711_SCK, 1);
        esp_rom_delay_us(HALF_BIT_US);
        raw = (raw << 1) | (uint32_t)gpio_get_level(PIN_HX711_DT);
        gpio_set_level(PIN_HX711_SCK, 0);
        esp_rom_delay_us(HALF_BIT_US);
    }
    /* Extra pulses beyond 24 select the channel and gain for the next
     * conversion. 25 total = channel A, gain 128. */
    for (int i = 24; i < HX711_PULSES_A128; i++) {
        gpio_set_level(PIN_HX711_SCK, 1);
        esp_rom_delay_us(HALF_BIT_US);
        gpio_set_level(PIN_HX711_SCK, 0);
        esp_rom_delay_us(HALF_BIT_US);
    }
    portEXIT_CRITICAL(&s_mux);

    s_conversions++;
    *out = scale_decode24(raw);
    return ESP_OK;
}

uint32_t hx711_conversions(void)
{
    return s_conversions;
}
