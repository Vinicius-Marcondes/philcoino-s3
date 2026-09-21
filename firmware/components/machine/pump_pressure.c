/* Pressure-controlled pump — see pump_pressure.h for attribution and the four
 * deviations from the original. No ESP-IDF here. */

#include "pump_pressure.h"

#include <math.h>

/* ---- Kalman (MIT, denyssene/SimpleKalmanFilter) --------------------------- */

void kalman1_init(kalman1_t *k, float err_measure, float err_estimate, float q)
{
    k->err_measure  = err_measure;
    k->err_estimate = err_estimate;
    k->q            = q;
    k->last_estimate = 0.0f;
    k->primed        = false;
}

float kalman1_update(kalman1_t *k, float measurement)
{
    /* The original starts from an estimate of 0 and walks to the true value
     * over several samples. Here the first sample IS the estimate: this filter
     * gets primed at the start of a shot, and spending the first tenth of a
     * second climbing from a fictional zero would read as a pressure ramp that
     * never happened — straight into pressure_change_bar_s. */
    if (!k->primed) {
        k->primed        = true;
        k->last_estimate = measurement;
        return measurement;
    }

    const float gain    = k->err_estimate / (k->err_estimate + k->err_measure);
    const float current = k->last_estimate + gain * (measurement - k->last_estimate);

    k->err_estimate = (1.0f - gain) * k->err_estimate
                      + fabsf(k->last_estimate - current) * k->q;
    k->last_estimate = current;
    return current;
}

/* ---- the pump model ------------------------------------------------------- */

/* Gaggiuino's empirical ULKA curve. Plotted at
 * https://www.desmos.com/calculator/eqynzclagu — a compromise between the
 * CEME E5 datasheet and their own measurements. */
static const float k_ineff[7] = {
    0.045f, 0.015f, 0.0033f, 0.000685f, 0.000045f, 0.009f, -0.0018f,
};

/* Below this a stroke is delivering nothing useful. Not a physical constant —
 * a floor that stops the polynomial going negative past full scale and
 * inverting the sign of the whole control loop. */
#define FPC_FLOOR_ML 0.001f

void pump_model_init(pump_model_t *m, int mains_hz, float flow_at_zero)
{
    /* The ULKA has a series diode and strokes once per FULL mains cycle, so
     * the ceiling is the mains frequency, not the zero-cross rate. 60 here. */
    m->max_clicks_per_second  = mains_hz > 0 ? mains_hz : 60;
    m->flow_per_click_at_zero = flow_at_zero;
    m->fpc_multiplier         = 60.0f / (float)m->max_clicks_per_second;
}

float pump_flow_per_click(const pump_model_t *m, float p)
{
    if (isnan(p)) {
        return FPC_FLOOR_ML;
    }
    if (p < 0.0f) {
        p = 0.0f;      /* a slightly negative zero is calibration, not suction */
    }

    /* The original writes the leading term as
     *
     *     (k[5] / p + k[6]) * (-p * p)
     *
     * which is NaN at exactly p = 0 and only survives because sensor noise
     * keeps p off zero. Expanding it removes the singularity outright rather
     * than papering over it with a clamp:
     *
     *     (k5/p + k6) * (-p^2)  =  -k5*p - k6*p^2
     *
     * Algebraically identical everywhere p != 0, and defined at p = 0. Same
     * numbers as Gaggiuino, no division. */
    const float lead = -k_ineff[5] * p - k_ineff[6] * p * p;

    const float poly = (k_ineff[1]
                        + (k_ineff[2] - (k_ineff[3] - k_ineff[4] * p) * p) * p) * p;

    const float fpc = (lead + (m->flow_per_click_at_zero - k_ineff[0]) - poly)
                      * m->fpc_multiplier;

    return fpc > FPC_FLOOR_ML ? fpc : FPC_FLOOR_ML;
}

float pump_flow(const pump_model_t *m, float cps, float pressure_bar)
{
    return cps * pump_flow_per_click(m, pressure_bar);
}

float pump_clicks_for_flow(const pump_model_t *m, float flow_mls, float pressure_bar)
{
    if (!(flow_mls > 0.0f)) {
        return 0.0f;                  /* also catches NaN */
    }
    const float cps = flow_mls / pump_flow_per_click(m, pressure_bar);
    const float max = (float)m->max_clicks_per_second;
    return cps < max ? cps : max;
}

float pump_fit_flow_at_zero(const pump_model_t *m, uint32_t strokes,
                            float ml_modelled, float ml_measured)
{
    /* No strokes means no information: every F0 explains a run that moved
     * nothing equally well. Say so rather than dividing by zero. */
    if (strokes == 0 || !(m->fpc_multiplier > 0.0f)) {
        return NAN;
    }

    /* The whole derivation is in the header. Note what is NOT here: no
     * pressure, no polynomial, no window length. The pressure-dependent half
     * of the model is already inside ml_modelled and cancels. */
    const float sensitivity = (float)strokes * m->fpc_multiplier;
    return m->flow_per_click_at_zero + (ml_measured - ml_modelled) / sensitivity;
}

/* ---- the controller -------------------------------------------------------- */

static float fminf_local(float a, float b) { return a < b ? a : b; }

float pump_pct_for_pressure(const pump_model_t *m, float target_bar,
                            float flow_restriction_mls, const pump_sensor_t *st)
{
    if (!(target_bar > 0.0f)) {
        return 0.0f;                  /* off is off; also catches NaN */
    }

    const float max_cps = (float)m->max_clicks_per_second;
    const float diff    = target_bar - st->pressure_bar;

    const float max_pct = (flow_restriction_mls <= 0.0f)
        ? 1.0f
        : pump_clicks_for_flow(m, flow_restriction_mls, st->pressure_bar) / max_cps;

    /* The feed-forward term: the stroke rate that would sustain the flow the
     * pump is ALREADY delivering, expressed as a fraction of full rate. Every
     * branch below is a correction on top of this rather than a demand built
     * from error alone, which is what keeps the loop from having to discover
     * the operating point through integral action. */
    const float hold_pct =
        pump_clicks_for_flow(m, st->flow_mls, st->pressure_bar) / max_cps;

    /* Far below target: ignore the model and just push. 0.25 + 0.2*diff hits
     * full pump around 3.75 bar of error, which is the shot-start ramp. */
    if (diff > 2.0f) {
        return fminf_local(max_pct, 0.25f + 0.2f * diff);
    }

    /* Closing in: hold the current flow, minus a touch, plus a proportional
     * nudge. The 0.95 is what keeps it from overshooting into the target. */
    if (diff > 0.0f) {
        return fminf_local(max_pct, hold_pct * 0.95f + 0.1f + 0.2f * diff);
    }

    /* At or over target AND still falling — coast at a fifth of holding rate.
     * Cutting to zero here would make the pump chatter on and off across the
     * setpoint for the whole extraction. */
    if (st->pressure_change_bar_s < 0.0f) {
        return fminf_local(max_pct, hold_pct * 0.2f);
    }

    /* At or over target and not falling: nothing to do. */
    return 0.0f;
}

/* Gaggiuino setPumpFlow(), same branch point and pressure-loop handover.
 * CC BY-NC 4.0, https://github.com/Zer0-bit/gaggiuino (release/stm32-blackpill).
 * The pressure loop with a flow restriction avoids chasing the pressure cap
 * with two independent controllers. Zero flow explicitly means pump off. */
float pump_pct_for_flow(const pump_model_t *m, float target_flow,
                        float pressure_limit, const pump_sensor_t *st) {
    if (!(target_flow > 0)) return 0;
    if (pressure_limit > 0 && st->pressure_bar > pressure_limit * 0.5f)
        return pump_pct_for_pressure(m, pressure_limit, target_flow, st);
    return pump_clicks_for_flow(m, target_flow, st->pressure_bar) / m->max_clicks_per_second;
}
