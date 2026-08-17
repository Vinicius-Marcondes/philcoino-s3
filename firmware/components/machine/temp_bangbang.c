/* Bang-bang placeholder controller — M0 only.
 *
 * Full power below setpoint, off above, with a small hysteresis band so the
 * SSR is not asked to chatter on sensor noise.
 *
 * This is deliberately not good. On a 100 ml boiler with 850 W and several
 * seconds of probe lag it will overshoot and oscillate by a degree or more.
 * That is fine for M0, whose job is to prove the plumbing, and it gives M2 an
 * honest baseline to measure the PID against.
 */

#include "temp_controller.h"

#define BANGBANG_HYSTERESIS_C 0.5f

typedef struct {
    bool heating;    /* latched, so the band actually produces hysteresis */
} bangbang_state_t;

static bangbang_state_t s_state;

static esp_err_t bangbang_init(temp_controller_t *self)
{
    (void)self;
    s_state.heating = false;
    return ESP_OK;
}

static void bangbang_reset(temp_controller_t *self)
{
    (void)self;
    s_state.heating = false;
}

static float bangbang_update(temp_controller_t *self, const temp_input_t *in)
{
    (void)self;

    const float measured = in->steam_mode ? in->steam_c : in->brew_c;

    if (s_state.heating) {
        if (measured >= in->setpoint_c) {
            s_state.heating = false;
        }
    } else {
        if (measured < in->setpoint_c - BANGBANG_HYSTERESIS_C) {
            s_state.heating = true;
        }
    }

    return s_state.heating ? 1.0f : 0.0f;
}

static const temp_controller_api_t k_api = {
    .name   = "bangbang",
    .init   = bangbang_init,
    .reset  = bangbang_reset,
    .update = bangbang_update,
};

static temp_controller_t s_controller = {
    .api   = &k_api,
    .state = &s_state,
};

temp_controller_t *temp_controller_bangbang(void)
{
    return &s_controller;
}
