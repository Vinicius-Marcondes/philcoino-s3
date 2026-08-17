#include "safety.h"

#include <math.h>
#include <stddef.h>

void safety_reset(safety_state_t *s)
{
    s->last_good_ms   = 0;
    s->last_brew_c    = 0.0f;
    s->last_steam_c   = 0.0f;
    s->have_last      = false;
    s->started        = false;
    s->hot_since_ms   = 0;
    s->hot_since_c    = 0.0f;
    s->hot_running    = false;
    s->steam_since_ms = 0;
    s->steam_running  = false;
}

static bool implausible(float t)
{
    return isnan(t)
        || t <= SAFETY_IMPLAUSIBLE_MIN_C
        || t > SAFETY_IMPLAUSIBLE_MAX_C;
}

const char *safety_check(safety_state_t *s, const safety_input_t *in,
                         const safety_limits_t *lim)
{
    /* Start the stale clock on the first call rather than at zero, otherwise a
     * board that boots with now_ms already past the threshold faults instantly. */
    if (!s->started) {
        s->started      = true;
        s->last_good_ms = in->now_ms;
    }

    /* 1. Open circuit. Most specific diagnosis, so it wins: if the probe is
     *    unplugged, every other complaint is a downstream symptom. */
    if (in->brew_open) {
        return "tc_open_brew";
    }
    if (in->steam_open) {
        return "tc_open_steam";
    }

    /* A failed transaction tells us nothing about the values, so skip straight
     * to the stale check — briefly losing a read is survivable, losing it for
     * two seconds is not. */
    if (!in->read_ok) {
        if (in->now_ms - s->last_good_ms > SAFETY_STALE_MS) {
            return "tc_stale";
        }
        return NULL;
    }

    /* 2. Implausible absolute values. */
    if (implausible(in->brew_c) || implausible(in->steam_c)) {
        return "tc_implausible";
    }

    /* 2b. Implausible RATE of change. Needs a previous sample, so it is skipped
     *     on the first good reading after boot or after a fault clear —
     *     otherwise every startup would fault against a zeroed baseline. */
    if (s->have_last) {
        if (fabsf(in->brew_c  - s->last_brew_c)  > SAFETY_MAX_JUMP_C ||
            fabsf(in->steam_c - s->last_steam_c) > SAFETY_MAX_JUMP_C) {
            return "tc_implausible";
        }
    }

    /* 3/4. Over-temperature, mode-aware. The bottom probe is legitimately hot
     *      while steaming OR cooling down, so those get the looser ceiling and
     *      brewing keeps the tight one. Checked after plausibility so a garbage
     *      reading is reported as garbage rather than as a boiler about to
     *      explode. */
    const float brew_ceiling = in->boiler_hot ? lim->brew_max_steam_c : lim->brew_max_c;
    if (in->brew_c > brew_ceiling) {
        return "overtemp_brew";
    }
    if (in->steam_c > lim->steam_max_c) {
        return "overtemp_steam";
    }

    /* 5. Runaway. Near-full duty for a long time with almost no rise means the
     *    heat is not reaching the probe: a detached sensor reading a plausible
     *    room temperature while the element cooks. Open-circuit detection
     *    cannot see this, which is exactly why the check exists. */
    if (in->duty >= SAFETY_RUNAWAY_DUTY) {
        if (!s->hot_running) {
            s->hot_running  = true;
            s->hot_since_ms = in->now_ms;
            s->hot_since_c  = in->brew_c;
        } else if (in->now_ms - s->hot_since_ms > SAFETY_RUNAWAY_MS) {
            if (in->brew_c - s->hot_since_c < SAFETY_RUNAWAY_MIN_RISE) {
                return "runaway";
            }
            /* Rising as it should — restart the window rather than latching a
             * pass forever, so a later stall is still caught. */
            s->hot_since_ms = in->now_ms;
            s->hot_since_c  = in->brew_c;
        }
    } else {
        s->hot_running = false;
    }

    /* 5b. Zero-cross lost while pumping. Only meaningful when we are actually
     *     asking for pump power: a machine sitting idle has no zero crossings
     *     to miss, and faulting on that would be noise. The driver has already
     *     forced the gate low by the time this is reported. */
    if (in->pumping && in->zc_lost) {
        return "zc_lost";
    }

    /* 6. Steam left on and forgotten. Tracked on dwell in steam mode, not on
     *    temperature, so it fires even if the thermostat is holding nicely. */
    if (in->steam_mode) {
        if (!s->steam_running) {
            s->steam_running  = true;
            s->steam_since_ms = in->now_ms;
        } else if (in->now_ms - s->steam_since_ms > SAFETY_STEAM_IDLE_MS) {
            return "steam_forgotten";
        }
    } else {
        s->steam_running = false;
    }

    /* Healthy: this is now the baseline for the next jump and stale check.
     * Only good samples update it — a sequence of bad reads must not keep
     * resetting the stale timer. */
    s->last_good_ms = in->now_ms;
    s->last_brew_c  = in->brew_c;
    s->last_steam_c = in->steam_c;
    s->have_last    = true;

    return NULL;
}
