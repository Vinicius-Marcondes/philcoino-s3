/* PID temperature controller.
 *
 * Designed against the plant MEASURED in M2, not against estimates:
 *
 *   dead time    ~18-20 s  (heater on -> brew probe moves)
 *   gain         0.63 C/s per unit duty
 *   thermal mass ~1350 J/K
 *   overshoot    4.5 C from 40% duty, ~7 C from full
 *   sensor noise p95 0.25 C, max 0.50 C  (two quantisation ticks — clean)
 *
 * Two of those dominate every choice here.
 *
 * DEAD TIME. Eighteen seconds is long relative to how fast this boiler heats,
 * so the loop is dead-time dominated. Ziegler-Nichols on this plant gives
 * roughly 25% overshoot; against the 7 C of headroom between a 93 C setpoint
 * and the 100 C cutoff, that faults on every warm-up. So the defaults below are
 * deliberately detuned — slow and boring beats fast and tripping.
 *
 * STORED ENERGY. Cutting from full duty still adds ~7 C. The controller must
 * therefore start backing off long before setpoint, which is what derivative
 * action on the measurement provides — and that derivative MUST be filtered.
 * Sensor quantisation alone is enough to destabilise it otherwise; see
 * PID_DERIV_TAU_S below.
 *
 * Gains live in config, not here, so tuning does not need a reflash.
 * Pure C: no ESP-IDF, so host-tests/ can run it against a plant model.
 */

#include "temp_pid.h"

#include <math.h>
#include <stddef.h>

/* Not just for the vtable below: pid_uncontrolled_limit() is pure and needs the
 * ceilings, so this cannot live inside the ESP_PLATFORM block. safety.h is pure
 * constants and structs — host-tests/ compiles it without ESP-IDF already. */
#include "safety.h"

typedef struct {
    float integral;      /* accumulated, in duty units */
    float last_meas_c;   /* for derivative on measurement */
    float deriv_filt;    /* low-passed derivative, C/s */
    bool  have_last;
    pid_gains_t g;
} pid_state_t;

/* DERIVATIVE FILTER TIME CONSTANT.
 *
 * Without this the controller runs away, and the reason is worth recording.
 * The MAX6675 quantises to 0.25 C. At a 0.25 s control period one quantisation
 * tick looks like 1 C/s of rate, so Kd=0.4 injects +/-0.4 of duty from noise
 * alone. Duty then bounces between 0 and 1 more or less at random, averages
 * about 0.5 regardless of error, and the boiler climbs toward its 50%-duty
 * equilibrium. Simulated against the measured plant it reached 110 C.
 *
 * 3 s of filtering removes that while costing almost nothing: the plant has
 * ~18 s of dead time, so a 3 s lag on the derivative is in the noise by
 * comparison. */
#define PID_DERIV_TAU_S  3.0f

static pid_state_t s_state;

static float clampf(float v, float lo, float hi)
{
    return v < lo ? lo : (v > hi ? hi : v);
}

void pid_set_gains(const pid_gains_t *g)
{
    s_state.g = *g;
}

void pid_reset_state(void)
{
    s_state.integral    = 0.0f;
    s_state.last_meas_c = 0.0f;
    s_state.deriv_filt  = 0.0f;
    s_state.have_last   = false;
}

float pid_step(float setpoint_c, float measured_c, float dt_s, float feed_forward)
{
    return pid_step_limited(setpoint_c, measured_c, dt_s, feed_forward, 1.0f);
}

float pid_step_limited(float setpoint_c, float measured_c, float dt_s,
                       float feed_forward, float out_limit)
{
    const pid_gains_t *g = &s_state.g;

    /* A missing or absurd dt means the caller lost track of time. Skipping the
     * dynamic terms is safer than integrating against a bogus interval. */
    if (!(dt_s > 0.0f) || dt_s > 5.0f || isnan(measured_c) || isnan(setpoint_c)) {
        return clampf(feed_forward, 0.0f, 1.0f);
    }

    const float error = setpoint_c - measured_c;

    /* Derivative ON MEASUREMENT, negated. Differentiating the error instead
     * would kick the output every time the setpoint moves — which is exactly
     * what a temperature profile does continuously (M7). */
    float derivative = 0.0f;
    if (s_state.have_last) {
        const float raw = -(measured_c - s_state.last_meas_c) / dt_s;
        /* First-order low pass. See PID_DERIV_TAU_S — unfiltered, sensor
         * quantisation alone is enough to destabilise the loop. */
        const float a = dt_s / (PID_DERIV_TAU_S + dt_s);
        s_state.deriv_filt += a * (raw - s_state.deriv_filt);
        derivative = s_state.deriv_filt;
    }
    s_state.last_meas_c = measured_c;
    s_state.have_last   = true;

    const float p_term = g->kp * error;
    const float d_term = g->kd * derivative;

    /* Provisional output without the integral, to decide whether integrating
     * would only push us further into a limit we are already against. */
    const float unsaturated = p_term + d_term + s_state.integral + feed_forward;

    /* CONDITIONAL INTEGRATION anti-windup. A cold boiler sits at full duty for
     * over a minute; an unclamped integral would wind up enormously and then
     * hold the element on well past setpoint. Only integrate when doing so does
     * not drive further into saturation. */
    /* Against the REAL ceiling, which the steam override may have pulled well
     * below 1.0. Comparing against 1.0 here is what let the integral wind up
     * through an entire cold start. */
    const bool saturated_high = unsaturated >= out_limit && error > 0.0f;
    const bool saturated_low  = unsaturated <= 0.0f && error < 0.0f;
    if (!saturated_high && !saturated_low) {
        s_state.integral += g->ki * error * dt_s;
        /* Belt and braces: even conditional integration can drift over a long
         * approach, so bound the integral to the actuator range itself. */
        s_state.integral = clampf(s_state.integral, -1.0f, 1.0f);
    }

    return clampf(p_term + s_state.integral + d_term + feed_forward, 0.0f, out_limit);
}

float pid_headroom_limit(float probe_c, float ceiling_c, float band_c)
{
    if (isnan(probe_c) || !(band_c > 0.0f)) {
        return 0.0f;              /* no reading, no permission */
    }
    const float headroom = ceiling_c - probe_c;
    if (headroom >= band_c) {
        return 1.0f;
    }
    if (headroom <= 0.0f) {
        return 0.0f;
    }
    return headroom / band_c;
}

float pid_uncontrolled_limit(bool steam_mode,
                             float brew_c,  float brew_ceiling_c,
                             float steam_c, float steam_ceiling_c)
{
    /* Each mode throttles on the probe it is NOT controlling. Steam mode used
     * to return a flat 1.0 here, which left the bottom probe with nothing but a
     * hard latching cutoff — it either passed or faulted, with no easing. */
    if (steam_mode) {
        return pid_headroom_limit(brew_c, brew_ceiling_c, PID_BREW_BAND_C);
    }
    return pid_headroom_limit(steam_c, steam_ceiling_c, PID_STEAM_BAND_C);
}

/* ---- vtable ------------------------------------------------------------- */

#ifdef ESP_PLATFORM

#include "config_store.h"
#include "temp_controller.h"

static esp_err_t pid_init(temp_controller_t *self)
{
    (void)self;
    philcoino_config_t cfg;
    config_store_get(&cfg);
    const pid_gains_t g = { .kp = cfg.pid_kp, .ki = cfg.pid_ki, .kd = cfg.pid_kd };
    pid_set_gains(&g);
    pid_reset_state();
    return ESP_OK;
}

static void pid_reset(temp_controller_t *self)
{
    (void)self;
    /* Re-read gains here too: tuning over the API takes effect on the next mode
     * change rather than needing a reboot. */
    philcoino_config_t cfg;
    config_store_get(&cfg);
    const pid_gains_t g = { .kp = cfg.pid_kp, .ki = cfg.pid_ki, .kd = cfg.pid_kd };
    pid_set_gains(&g);
    pid_reset_state();
}

static float pid_update(temp_controller_t *self, const temp_input_t *in)
{
    (void)self;
    const float measured = in->steam_mode ? in->steam_c : in->brew_c;

    /* Feed-forward from pump power: cold water arriving is a known load, so it
     * need not be discovered through error. Added OUTSIDE the integral so it
     * cannot wind up and then overshoot once the pump stops. */
    philcoino_config_t cfg;
    config_store_get(&cfg);

    /* Gains follow the MODE, and the choice has to be made here rather than in
     * reset(): reset() is where gains were traditionally seeded, but it has no
     * idea which mode it is resetting into. This function does, and it is
     * already reading config every tick for the feed-forward below, so the
     * selection is free.
     *
     * Steam controls on the fast element-side probe; the brew set is detuned
     * for the slow one and turns into a limit cycle when applied to it. */
    const pid_gains_t g = in->steam_mode
        ? (pid_gains_t){ .kp = cfg.pid_steam_kp,
                         .ki = cfg.pid_steam_ki,
                         .kd = cfg.pid_steam_kd }
        : (pid_gains_t){ .kp = cfg.pid_kp, .ki = cfg.pid_ki, .kd = cfg.pid_kd };
    pid_set_gains(&g);

    const float ff = cfg.pid_kff * ((float)in->pump_pct / 100.0f);

    /* Throttle on whichever probe this mode is NOT controlling. The controlled
     * one is the PID's own job — a second limiter over the same variable would
     * fight it. */
    const float limit = pid_uncontrolled_limit(in->steam_mode,
                                               in->brew_c,  in->brew_ceiling_c,
                                               in->steam_c, in->steam_ceiling_c);

    /* The limit goes INTO the controller, not around it, so anti-windup sees
     * the ceiling that will actually be applied. */
    const float duty = pid_step_limited(in->setpoint_c, measured, in->dt_s, ff, limit);
    return duty;
}

static const temp_controller_api_t k_api = {
    .name   = "pid",
    .init   = pid_init,
    .reset  = pid_reset,
    .update = pid_update,
};

static temp_controller_t s_controller = { .api = &k_api, .state = &s_state };

temp_controller_t *temp_controller_pid(void)
{
    return &s_controller;
}

#endif /* ESP_PLATFORM */
