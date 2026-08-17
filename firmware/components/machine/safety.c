#include "safety.h"

#include <math.h>
#include <stddef.h>

void safety_reset(safety_state_t *s)
{
    s->last_good_ms = 0;
    s->last_brew_c  = 0.0f;
    s->last_steam_c = 0.0f;
    s->have_last    = false;
    s->started      = false;
}

static bool implausible(float t)
{
    return isnan(t)
        || t <= SAFETY_IMPLAUSIBLE_MIN_C
        || t > SAFETY_IMPLAUSIBLE_MAX_C;
}

const char *safety_check(safety_state_t *s, const safety_input_t *in)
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

    /* 3/4. Over-temperature. Checked after plausibility so a garbage reading is
     *      reported as garbage rather than as a boiler about to explode. */
    if (in->brew_c > SAFETY_MAX_BREW_C) {
        return "overtemp_brew";
    }
    if (in->steam_c > SAFETY_MAX_STEAM_C) {
        return "overtemp_steam";
    }

    /* 5. Healthy: this is now the baseline for the next jump and stale check.
     *    Only good samples update it — a sequence of bad reads must not keep
     *    resetting the stale timer. */
    s->last_good_ms = in->now_ms;
    s->last_brew_c  = in->brew_c;
    s->last_steam_c = in->steam_c;
    s->have_last    = true;

    return NULL;
}
