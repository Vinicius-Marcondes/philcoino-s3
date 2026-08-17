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
    s_last_us   = esp_timer_get_time();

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

esp_err_t phal_read_weight(float *grams)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    advance_locked();
    *grams = s_sim.weight_g - s_tare_g;
    xSemaphoreGive(s_lock);
    return ESP_OK;
}

void phal_scale_tare(void)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    advance_locked();
    s_tare_g = s_sim.weight_g;
    xSemaphoreGive(s_lock);
}
