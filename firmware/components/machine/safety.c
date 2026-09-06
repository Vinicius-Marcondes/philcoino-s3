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
    s->over_since_ms  = 0;
    s->over_running   = false;
}

/* Every field above is cleared explicitly, and adding one here is easy to
 * forget — over_running was missed once and left as stack garbage, which can
 * latch a fault on the first tick after boot. If this list grows again,
 * consider *s = (safety_state_t){0} instead. */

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
    const bool first_call = !s->started;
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

    /* 2. Implausible absolute values.
     *
     *    Not on the FIRST call. The MAX6675 needs ~220 ms from power-up before
     *    its first conversion is available, and ctrl_task reads it as soon as
     *    machine_start() creates the task — a few hundred ms after the same
     *    power rail came up. Read before that conversion the part returns a
     *    framing-valid word whose temperature bits are all zero, which
     *    max6675_decode() accepts (it only rejects 0x0000 and 0xFFFF outright)
     *    with the open-circuit bit clear. That reaches here as a clean,
     *    confident 0.00 C — at SAFETY_IMPLAUSIBLE_MIN_C — so every cold boot
     *    latched tc_implausible against a number the probes had not said yet.
     *
     *    One tick, 250 ms, and only this verdict. Open circuit, both
     *    over-temperature ceilings and the stale clock stay armed from tick
     *    one, because each of those is a claim the sensor chain is making
     *    rather than a value it has not produced yet: the part is talking when
     *    it reports an open probe, and a boiler genuinely at 140 C on the first
     *    tick must still fault. The heater is commanded off in idle throughout
     *    that window, so nothing that could do damage is unguarded.
     *
     *    Returning NULL rather than falling through matters: a sensor stuck at
     *    500 C would otherwise be reported as overtemp_brew on the first tick,
     *    which is the exact misdiagnosis the ordering below exists to prevent.
     *    Suppressed here, it reports tc_implausible on the second tick instead.
     *
     *    safety_reset() also runs on MACHINE_CMD_CLEAR_FAULT, so clearing a
     *    fault whose cause is still present now re-latches on the second tick,
     *    500 ms rather than 250 ms. Deliberate — it is what makes a clear
     *    behave exactly like a boot. */
    if (implausible(in->brew_c) || implausible(in->steam_c)) {
        if (first_call) {
            return NULL;
        }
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

    /* 5c. Over-pressure, sustained. Checked after the temperature ceilings
     *     because a boiler about to boil dry is the more urgent diagnosis, and
     *     before the forgotten-steam dwell because that one is a convenience
     *     rather than a hazard.
     *
     *     Skipped entirely without a reading: no transducer is a state, not a
     *     fault. See pressure_ok in safety_input_t.
     *
     *     Dwell rather than instant, because wetting a dry puck spikes
     *     legitimately. Meanwhile the pump-side taper has been easing power
     *     off for this whole window — reaching here means the taper is losing,
     *     which is when latching is the right answer. */
    if (in->pressure_ok && in->pressure_bar > lim->pressure_max_bar) {
        if (!s->over_running) {
            s->over_running  = true;
            s->over_since_ms = in->now_ms;
        } else if (in->now_ms - s->over_since_ms > SAFETY_OVERPRESSURE_MS) {
            return "overpressure";
        }
    } else {
        s->over_running = false;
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
