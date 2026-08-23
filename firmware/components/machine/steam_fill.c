/* Pure steam-water-fill logic — when to dose, for how long, and how much
 * budget is left. No ESP-IDF here; host-tests/ compiles this file directly.
 *
 * PORTED FROM GAGGIUINO (CC BY-NC 4.0) — src/functional/just_do_coffee.cpp,
 * steamCtrl(). See steam_fill.h for the original, the four deviations, and why
 * none of them is optional on this machine. */

#include "steam_fill.h"

void steam_fill_reset(steam_fill_t *s)
{
    s->in_session       = false;
    s->dosing           = false;
    s->phase_started_ms = 0;
    s->spent_ms         = 0;
    s->budget_spent     = false;
}

float steam_fill_spent_s(const steam_fill_t *s)
{
    return (float)s->spent_ms / 1000.0f;
}

uint8_t steam_fill_update(steam_fill_t *s, const philcoino_config_t *cfg,
                          uint32_t now_ms, bool steam_mode,
                          bool pressure_ok, float pressure_bar,
                          float steam_c, float steam_setpoint_c)
{
    /* Leaving steam ends the session, budget and all. machine.c zeroes the
     * pump on every mode change independently of this. */
    if (!steam_mode) {
        steam_fill_reset(s);
        return 0;
    }

    if (!s->in_session) {
        steam_fill_reset(s);
        s->in_session       = true;
        /* Stamping the settle window at entry means the first dose is never
         * fired on a reading taken before the mode even started. */
        s->phase_started_ms = now_ms;
    }

    /* A clock that went backwards would make the unsigned subtraction below
     * look like an eternity and fire a dose immediately. Re-stamp instead and
     * wait one more settle window. The real 32-bit ms wrap costs 2 s once every
     * 49.7 days, which is not worth a wider clock. A clock that has STOPPED is
     * a dead board and the task watchdog owns that case, not this file. */
    if (now_ms < s->phase_started_ms) {
        s->phase_started_ms = now_ms;
    }
    const uint32_t in_phase = now_ms - s->phase_started_ms;

    const uint32_t dose_ms = (uint32_t)(cfg->steam_fill_dose_s * 1000.0f);
    const uint32_t max_ms  = (uint32_t)(cfg->steam_fill_max_s  * 1000.0f);

    if (s->dosing) {
        /* The pressure reading is pump discharge right now (deviation 2), so
         * nothing it says can end a dose. Only the clock and the budget can. */
        const uint32_t used = s->spent_ms + in_phase;

        if (in_phase >= dose_ms || used >= max_ms || cfg->steam_fill_pct == 0) {
            s->spent_ms         = used;
            s->dosing           = false;
            s->phase_started_ms = now_ms;   /* the settle window starts here */
            if (s->spent_ms >= max_ms) {
                s->budget_spent = true;
            }
            return 0;
        }
        return cfg->steam_fill_pct;
    }

    /* ---- settling, or idle ------------------------------------------------ */

    if (cfg->steam_fill_pct == 0 || s->budget_spent) {
        return 0;
    }
    if (max_ms == 0 || dose_ms == 0) {
        /* No budget and no dose length are both "off", spelled differently. */
        s->budget_spent = true;
        return 0;
    }
    if (s->spent_ms >= max_ms) {
        s->budget_spent = true;
        return 0;
    }

    /* No reading, no dose — and when it comes back, make it earn a fresh settle
     * window. machine.c re-primes the Kalman filter on reconnection, so the
     * first sample after an outage is a step, not a measurement. */
    if (!pressure_ok) {
        s->phase_started_ms = now_ms;
        return 0;
    }

    /* Written as a positive test so a NaN fails it. The negated form lets NaN
     * through, which would inject into a boiler of unknown temperature. */
    if (!(steam_c >= steam_setpoint_c - STEAM_FILL_HOT_BAND_C)) {
        return 0;
    }

    if (in_phase < STEAM_FILL_SETTLE_MS) {
        return 0;
    }

    /* Upstream's trigger, on a settled reading. Positive test again: a NaN
     * pressure must not look like a low one. */
    if (!(pressure_bar < cfg->steam_fill_on_bar)) {
        return 0;
    }

    s->dosing           = true;
    s->phase_started_ms = now_ms;
    return cfg->steam_fill_pct;
}
