/* Pressure setpoint ramps — see pressure_ramp.h for attribution and the two
 * deviations from the original. No ESP-IDF here. */

#include "pressure_ramp.h"

#include <math.h>

#ifndef M_PI
#define M_PI 3.14159265359
#endif

/* Gaggiuino's easing exponent. Not derived from anything — it is the number
 * their curves are drawn with, and matching it is what makes a profile behave
 * the same on both machines. */
#define RAMP_EASE_EXP 1.675f

float ramp_shape(float pct, pressure_curve_t curve)
{
    /* NaN fails both comparisons and falls through to the switch, where it
     * would propagate into the setpoint. Catch it here: a target of NaN
     * disarms the control law silently, because every branch of
     * pump_pct_for_pressure() tests with > and NaN answers false to all of
     * them. Treat it as "no progress" — the start of the ramp. */
    if (isnan(pct) || pct < 0.0f) {
        pct = 0.0f;
    } else if (pct > 1.0f) {
        pct = 1.0f;
    }

    switch (curve) {
        case RAMP_LINEAR:
            return pct;
        case RAMP_EASE_IN:
            return powf(pct, RAMP_EASE_EXP);
        case RAMP_EASE_OUT:
            return 1.0f - powf(1.0f - pct, RAMP_EASE_EXP);
        case RAMP_INSTANT:
            return 1.0f;
        case RAMP_EASE_IN_OUT:
        default:
            /* Upstream's default arm too, reached by any unrecognised value —
             * which is what a corrupt config byte looks like. */
            return 0.5f * (sinf((pct - 0.5f) * (float)M_PI) + 1.0f);
    }
}

float ramp_target(float start, float end, float elapsed_s, float duration_s,
                  pressure_curve_t curve)
{
    /* No ramp to run. Answering `end` rather than `start` matters: this is the
     * path a 0-second ramp takes on every tick, and it has to be the old
     * step behaviour exactly. */
    if (!(duration_s > 0.0f) || curve == RAMP_INSTANT) {
        return end;
    }

    /* Also catches NaN, and means a caller may keep feeding a phase clock that
     * runs past the ramp without special-casing the end. */
    if (!(elapsed_s < duration_s)) {
        return end;
    }

    const float pct = (elapsed_s > 0.0f) ? (elapsed_s / duration_s) : 0.0f;
    return start + (end - start) * ramp_shape(pct, curve);
}

float ramp_setpoint(float anchor, float end, float elapsed_s, float duration_s,
                    pressure_curve_t curve)
{
    /* No target means off, and off must stay exactly 0 — flooring here would
     * arm the loop against a phase that asked for open loop. */
    if (!(end > 0.0f)) {
        return 0.0f;
    }

    /* NaN loses both comparisons and falls through to the floor, which is the
     * safe end of the range. */
    float from = anchor;
    if (!(from > RAMP_MIN_BAR)) { from = RAMP_MIN_BAR; }
    if (from > end)             { from = end; }

    return ramp_target(from, end, elapsed_s, duration_s, curve);
}
