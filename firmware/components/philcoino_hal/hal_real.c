/* Real peripheral drivers — built when CONFIG_PHILCOINO_SIM is off.
 *
 * M1 implements the thermocouples. The dimmer (M3), scale (M4) and heater SSR
 * (M2) are not wired yet, so they no-op rather than erroring: a build with only
 * the thermocouples connected must run, otherwise there is no way to bring the
 * hardware up one subsystem at a time.
 *
 * Pin map: pins.h. Driver rationale: docs/02-firmware.md.
 */

#include "phal.h"

#include "driver/gpio.h"
#include "esp_log.h"
#include "heater_ssr.h"
#include "max6675.h"
#include "pins.h"

static const char *TAG = "hal_real";

esp_err_t phal_init(void)
{
    /* The SSR first, before any other peripheral and before the network comes
     * up. It is the only output that can boil a machine dry, so the window in
     * which GPIO21 is undefined must be as short as software can make it. */
    esp_err_t err = heater_ssr_init();
    if (err != ESP_OK) {
        return err;
    }

    /* The dimmer is M3, but its DIM pin should not be left floating until then.
     * Nothing had ever configured GPIO10, so it sat in the S3's reset default —
     * input, no pull — feeding the dimmer's opto-coupler. That is the same
     * hazard as an unconfigured GPIO21 and costs nothing to close early.
     *
     * (Defensive, not diagnostic: a buzzing noise during M2 testing turned out
     * to be a half-open steam valve, not this pin. The fix stands on its own
     * merits regardless.) A 10 kohm pull-down at the DIM input would cover the
     * pre-boot window, as fitted on the SSR. */
    const gpio_config_t dim_off = {
        .pin_bit_mask = BIT64(PIN_DIMMER_OUT),
        .mode         = GPIO_MODE_OUTPUT,
        .pull_down_en = GPIO_PULLDOWN_ENABLE,
        .pull_up_en   = GPIO_PULLUP_DISABLE,
        .intr_type    = GPIO_INTR_DISABLE,
    };
    err = gpio_config(&dim_off);
    if (err != ESP_OK) {
        return err;
    }
    gpio_set_level(PIN_DIMMER_OUT, 0);
    ESP_LOGI(TAG, "dimmer DIM (GPIO%d) driven LOW — pump stays off until M3", PIN_DIMMER_OUT);

    ESP_LOGI(TAG, "real hardware: thermocouples + heater SSR (pump/scale land in M3-M4)");
    return max6675_init();
}

esp_err_t phal_read_temps(float *brew_raw_c, float *steam_raw_c,
                          bool *brew_fault, bool *steam_fault)
{
    max6675_reading_t b, s;
    const esp_err_t err = max6675_read_pair(&b, &s);
    if (err != ESP_OK) {
        *brew_raw_c = *steam_raw_c = 0.0f;
        *brew_fault = *steam_fault = true;
        return err;
    }

    /* An unreadable word and an open thermocouple are different faults, but
     * both mean "this channel's temperature cannot be trusted", which is what
     * the flag communicates upward. max6675.c logs the raw word so the two can
     * still be told apart when diagnosing. */
    *brew_fault  = !b.valid || b.open_circuit;
    *steam_fault = !s.valid || s.open_circuit;

    *brew_raw_c  = b.valid ? b.temp_c : 0.0f;
    *steam_raw_c = s.valid ? s.temp_c : 0.0f;

    return ESP_OK;
}

/* --- not yet wired ------------------------------------------------------- */

void phal_heater_set(bool on)
{
    heater_ssr_set(on);
}

void phal_pump_set_pct(uint8_t pct)
{
    (void)pct;  /* M3 */
}

esp_err_t phal_read_weight(float *grams)
{
    *grams = 0.0f;   /* M4 */
    return ESP_OK;
}

void phal_scale_tare(void)
{
    /* M4 */
}
