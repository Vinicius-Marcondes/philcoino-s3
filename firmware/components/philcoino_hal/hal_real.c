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
#include "config_store.h"
#include "esp_log.h"
#include "ac_dimmer.h"
#include "heater_ssr.h"
#include "hx711.h"
#include "scale_filter.h"
#include "max6675.h"
#include "pins.h"
#include "pressure_adc.h"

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
     * Nothing had ever configured GPIO41, so it sat in the S3's reset default —
     * input, no pull — feeding the dimmer's opto-coupler. That is the same
     * hazard as an unconfigured GPIO21 and costs nothing to close early.
     *
     * (Defensive, not diagnostic: a buzzing noise during M2 testing turned out
     * to be a half-open steam valve, not this pin. The fix stands on its own
     * merits regardless.) A 10 kohm pull-down at the DIM input would cover the
     * pre-boot window, as fitted on the SSR. */
    /* The dimmer driver drives DIM low before arming its interrupt. */
    err = ac_dimmer_init();
    if (err != ESP_OK) {
        return err;
    }

    err = hx711_init();
    if (err != ESP_OK) {
        return err;
    }

    /* Last, and non-fatal. The transducer is the only peripheral here that can
     * simply be absent — it arrived after the machine was already working — and
     * refusing to boot without it would make every earlier milestone depend on
     * the newest wiring. A failed init leaves reads returning an error, which
     * surfaces as pressure_ok false. */
    err = pressure_adc_init();
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "pressure ADC unavailable (%s) — running without it",
                 esp_err_to_name(err));
    }

    ESP_LOGI(TAG, "real hardware: thermocouples + heater SSR + pump dimmer + scale"
                  " + pressure");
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
    ac_dimmer_set_pct(pct);
}

esp_err_t phal_read_pressure_mv(int *mv)
{
    return pressure_adc_read_mv(mv);
}

bool phal_pump_zc_lost(void)
{
    return ac_dimmer_zc_lost();
}

uint32_t phal_pump_take_clicks(void)
{
    return ac_dimmer_take_clicks();
}

/* Latest filtered raw reading, published by the scale task on core 1 and read
 * by the control loop on core 0. int32 writes are atomic on this target, so a
 * plain volatile is enough — no lock needed for a single word. */
static volatile int32_t s_scale_raw;
static volatile bool    s_scale_seen;

void phal_scale_publish_raw(int32_t raw)
{
    s_scale_raw  = raw;
    s_scale_seen = true;
}

int32_t phal_scale_raw(void)
{
    return s_scale_raw;
}

bool phal_scale_present(void)
{
    return s_scale_seen;
}

esp_err_t phal_read_weight(float *grams)
{
    if (!s_scale_seen) {
        *grams = 0.0f;
        return ESP_ERR_NOT_FOUND;      /* no conversion yet: absent or unpowered */
    }
    philcoino_config_t cfg;
    config_store_get(&cfg);
    *grams = scale_to_grams(s_scale_raw, cfg.scale_offset, cfg.scale_factor);
    return ESP_OK;
}

void phal_scale_tare(void)
{
    /* Handled by the API layer, which averages several readings. A tare taken
     * from one sample would bake in whatever noise that sample carried. */
}
