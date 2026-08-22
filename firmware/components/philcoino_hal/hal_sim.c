/* Simulated peripherals — CONFIG_PHILCOINO_SIM.
 *
 * Lets the whole firmware run on a bare ESP32-S3 with nothing wired to it.
 *
 * The integration strategy is the interesting part. Advancing the model when
 * sensors are read (every 250 ms) would average away the heater's 1 s PWM
 * pattern entirely. Instead the model is advanced on every actuator CHANGE,
 * using the state that was in force over the interval just ended — an exact
 * piecewise integration of a piecewise-constant input, with no simulator task.
 */

#include "phal.h"
#include "pressure_decode.h"
#include "sim_model.h"

#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

static const char *TAG = "hal_sim";

static sim_state_t       s_sim;
static bool              s_heater_on;
static uint8_t           s_pump_pct;
static float             s_tare_g;
static int64_t           s_last_us;
static int64_t           s_last_clicks_us;
static SemaphoreHandle_t s_lock;

/* Bring the model up to now, using the actuator state that applied over the
 * interval just ended. Caller must hold s_lock. */
static void advance_locked(void)
{
    const int64_t now = esp_timer_get_time();
    const float dt = (float)(now - s_last_us) / 1e6f;
    s_last_us = now;
    sim_model_advance(&s_sim, dt, s_heater_on, s_pump_pct);
}

esp_err_t phal_init(void)
{
    s_lock = xSemaphoreCreateMutex();
    if (s_lock == NULL) {
        return ESP_ERR_NO_MEM;
    }
    sim_model_init(&s_sim);
    s_heater_on = false;
    s_pump_pct  = 0;
    s_tare_g    = 0.0f;
    s_last_us         = esp_timer_get_time();
    s_last_clicks_us  = s_last_us;

    ESP_LOGW(TAG, "SIMULATED hardware — no peripherals are driven");
    return ESP_OK;
}

esp_err_t phal_read_temps(float *brew_raw_c, float *steam_raw_c,
                         bool *brew_fault, bool *steam_fault)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    advance_locked();
    *brew_raw_c  = s_sim.t_brew_sensor_c;
    *steam_raw_c = s_sim.t_steam_sensor_c;
    xSemaphoreGive(s_lock);

    /* The simulator never fails a thermocouple. Fault injection belongs with
     * the safety work in M2, where there is something to exercise. */
    *brew_fault  = false;
    *steam_fault = false;
    return ESP_OK;
}

void phal_heater_set(bool on)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    if (on != s_heater_on) {
        advance_locked();     /* close out the interval at the OLD state first */
        s_heater_on = on;
    }
    xSemaphoreGive(s_lock);
}

void phal_pump_set_pct(uint8_t pct)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    if (pct != s_pump_pct) {
        advance_locked();
        s_pump_pct = pct;
    }
    xSemaphoreGive(s_lock);
}

/* The simulated sensor is perfectly calibrated, so the nominal constants are
 * the right ones to invert here — the sim has no divider and no zero drift to
 * reproduce. This deliberately goes the long way round through millivolts
 * rather than handing back bar directly, so the sim exercises the same decode
 * path the real driver uses. */
esp_err_t phal_read_pressure_mv(int *mv)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    advance_locked();
    const float bar = s_sim.pressure_bar;
    xSemaphoreGive(s_lock);

    *mv = (int)(PRESSURE_NOMINAL_OFFSET_MV + bar * PRESSURE_NOMINAL_SCALE_MV_BAR + 0.5f);
    return ESP_OK;
}

esp_err_t phal_read_weight(float *grams)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    advance_locked();
    *grams = s_sim.weight_g - s_tare_g;
    xSemaphoreGive(s_lock);
    return ESP_OK;
}

/* --- boundary calls the simulator had never implemented -------------------
 *
 * PRE-EXISTING GAP, found when the sim build was first exercised for M8: M3
 * added phal_pump_zc_lost() and M4 added the three scale-plumbing calls, and
 * both times only hal_real.c was updated. The sim build has not linked since.
 * Nothing caught it because sdkconfig here has CONFIG_PHILCOINO_SIM off, so
 * the only build anyone runs is the real one. */

bool phal_pump_zc_lost(void)
{
    /* There is no mains in a simulator, so there is nothing to lose. Returning
     * false rather than "unknown" is right: the interlock exists to catch a
     * gate held high with no zero crossings, and a simulated triac cannot do
     * that. */
    return false;
}

uint32_t phal_pump_take_clicks(void)
{
    /* No triac and no zero-cross ISR, so strokes are inferred from the
     * commanded percentage and the time since the last call. Same arithmetic
     * the real counter would produce for a perfect PSM accumulator. */
    xSemaphoreTake(s_lock, portMAX_DELAY);
    const int64_t now = esp_timer_get_time();
    const float   dt  = (float)(now - s_last_clicks_us) / 1e6f;
    s_last_clicks_us  = now;
    const uint8_t pct = s_pump_pct;
    xSemaphoreGive(s_lock);

    if (!(dt > 0.0f) || dt > 5.0f) {
        return 0;
    }
    return (uint32_t)(SIM_MAINS_HZ * (pct / 100.0f) * dt + 0.5f);
}

void phal_scale_publish_raw(int32_t raw)
{
    /* No HX711 and no scale task in the sim — weight comes straight from the
     * model — so there is nothing to publish. */
    (void)raw;
}

int32_t phal_scale_raw(void)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    advance_locked();
    const float grams = s_sim.weight_g;
    xSemaphoreGive(s_lock);

    /* Synthesised from the model rather than stored, so tare and calibrate
     * read something coherent. Note the sim offers no way to PUT a mass on the
     * cell, so /api/scale/calibrate will correctly refuse with "reading
     * unchanged from tare" — a clean answer, not a crash. */
    return (int32_t)(grams * SIM_SCALE_COUNTS_PER_G);
}

bool phal_scale_present(void)
{
    return true;      /* the simulated cell is never unplugged */
}

void phal_scale_tare(void)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    advance_locked();
    s_tare_g = s_sim.weight_g;
    xSemaphoreGive(s_lock);
}
