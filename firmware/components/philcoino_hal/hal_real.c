/* Real peripheral drivers — built when CONFIG_PHILCOINO_SIM is off.
 *
 * Stubs until M1. The pin map is in docs/01-hardware.md; the driver approaches
 * (shared-clock bit-bang for the MAX6675 pair, PSM cycle-skipping for the
 * dimmer, critical-section bit-bang for the HX711) are in docs/02-firmware.md.
 *
 * Building with CONFIG_PHILCOINO_SIM=n compiles, but the machine will fault on
 * the first sensor read — which is the correct behaviour for a controller with
 * no working thermocouples.
 */

#include "phal.h"

#include "esp_log.h"

static const char *TAG = "hal_real";

esp_err_t phal_init(void)
{
    ESP_LOGE(TAG, "real drivers are not implemented yet (M1) — build with CONFIG_PHILCOINO_SIM=y");
    return ESP_ERR_NOT_SUPPORTED;
}

esp_err_t phal_read_temps(float *brew_raw_c, float *steam_raw_c,
                         bool *brew_fault, bool *steam_fault)
{
    *brew_raw_c  = 0.0f;
    *steam_raw_c = 0.0f;
    /* Report both sensors as faulted rather than handing back plausible
     * zeroes — a controller must never mistake "no driver" for "cold boiler". */
    *brew_fault  = true;
    *steam_fault = true;
    return ESP_ERR_NOT_SUPPORTED;
}

void phal_heater_set(bool on)
{
    (void)on;
}

void phal_pump_set_pct(uint8_t pct)
{
    (void)pct;
}

esp_err_t phal_read_weight(float *grams)
{
    *grams = 0.0f;
    return ESP_ERR_NOT_SUPPORTED;
}

void phal_scale_tare(void)
{
}
