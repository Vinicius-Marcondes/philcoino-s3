/* MAX6675 pair on a shared clock.
 *
 * ESP-IDF's SPI master binds one MISO per bus, and the GPIO output matrix lets
 * only one peripheral drive a pad, so two hardware SPI hosts cannot share the
 * clock either. Bit-banging is not a workaround here — it is the better fit:
 * the MAX6675 is read-only with no minimum clock rate and no internal timeout,
 * so both shift registers can be clocked in lock-step and both data lines
 * sampled in the same loop iteration. One pass yields both temperatures.
 */

#include "max6675.h"

#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_rom_sys.h"
#include "pins.h"

static const char *TAG = "max6675";

/* Half-bit delay. Nowhere near the 4.3 MHz ceiling; the part has no minimum
 * clock rate, so slow and comfortable costs us nothing at a 250 ms cadence. */
#define HALF_BIT_US 2
/* CS setup before the first sample. */
#define CS_SETUP_US 10

esp_err_t max6675_init(void)
{
    gpio_config_t out = {
        .pin_bit_mask = BIT64(PIN_TC_SCK) | BIT64(PIN_TC_CS_BREW) | BIT64(PIN_TC_CS_STEAM),
        .mode         = GPIO_MODE_OUTPUT,
        .intr_type    = GPIO_INTR_DISABLE,
    };
    esp_err_t err = gpio_config(&out);
    if (err != ESP_OK) {
        return err;
    }

    /* Pull-ups matter: with nothing driving the line an unconfigured input
     * floats and reads noise, which looks like a working sensor. Pulled high,
     * an absent module reads 0xFFFF and max6675_decode() rejects it. */
    gpio_config_t in = {
        .pin_bit_mask = BIT64(PIN_TC_SO_BREW) | BIT64(PIN_TC_SO_STEAM),
        .mode         = GPIO_MODE_INPUT,
        .pull_up_en   = GPIO_PULLUP_ENABLE,
        .intr_type    = GPIO_INTR_DISABLE,
    };
    err = gpio_config(&in);
    if (err != ESP_OK) {
        return err;
    }

    /* Idle: clock low, both chips deselected. */
    gpio_set_level(PIN_TC_SCK, 0);
    gpio_set_level(PIN_TC_CS_BREW, 1);
    gpio_set_level(PIN_TC_CS_STEAM, 1);

    ESP_LOGI(TAG, "dual MAX6675 on shared clock: sck=%d brew(so=%d cs=%d) steam(so=%d cs=%d)",
             PIN_TC_SCK, PIN_TC_SO_BREW, PIN_TC_CS_BREW, PIN_TC_SO_STEAM, PIN_TC_CS_STEAM);
    return ESP_OK;
}

esp_err_t max6675_read_pair(max6675_reading_t *brew, max6675_reading_t *steam)
{
    if (brew == NULL || steam == NULL) {
        return ESP_ERR_INVALID_ARG;
    }

    uint16_t wb = 0, ws = 0;

    /* Both chips selected together — separate CS pins, separate data lines,
     * so there is no bus contention and one clock drives both. */
    gpio_set_level(PIN_TC_CS_BREW, 0);
    gpio_set_level(PIN_TC_CS_STEAM, 0);
    esp_rom_delay_us(CS_SETUP_US);

    /* Sample while the clock is LOW, before any rising edge — CS going low
     * presents D15, and each subsequent FALLING edge shifts the next bit out.
     * This ordering matches Adafruit's and RobTillaart's drivers; sampling on
     * the other side of the clock is the classic MAX6675 bug and produces a
     * value that looks fine at room temperature and is wrong when hot.
     *
     * No critical section. The part has no internal timeout and holds data
     * stable between falling edges, so preemption here is harmless — which
     * matters from M3 onward, when the zero-cross ISR shares this core and
     * must not be blocked by a sensor read. */
    for (int i = 15; i >= 0; i--) {
        gpio_set_level(PIN_TC_SCK, 0);
        esp_rom_delay_us(HALF_BIT_US);

        wb |= (uint16_t)gpio_get_level(PIN_TC_SO_BREW)  << i;
        ws |= (uint16_t)gpio_get_level(PIN_TC_SO_STEAM) << i;

        gpio_set_level(PIN_TC_SCK, 1);
        esp_rom_delay_us(HALF_BIT_US);
    }

    gpio_set_level(PIN_TC_SCK, 0);
    gpio_set_level(PIN_TC_CS_BREW, 1);
    gpio_set_level(PIN_TC_CS_STEAM, 1);

    *brew  = max6675_decode(wb);
    *steam = max6675_decode(ws);

    /* Log the raw words when framing fails — the word itself is the diagnostic
     * (0xFFFF absent, 0x0000 held low, anything else a clocking problem). */
    if (!brew->valid || !steam->valid) {
        ESP_LOGW(TAG, "invalid word(s): brew=0x%04X steam=0x%04X", wb, ws);
    }

    return ESP_OK;
}
