/* Pure extraction logic — phases, the stop decision, the aborts.
 * No ESP-IDF here; host-tests/ compiles this file directly. */

#include "shot.h"

#include <math.h>

bool shot_active(const shot_state_t *s)
{
    return s->phase == SHOT_PREINFUSION || s->phase == SHOT_EXTRACTING;
}

void shot_begin(shot_state_t *s, uint32_t now_ms, float weight_g,
                float target_g, float brew_c, float setpoint_c)
{
    s->phase            = SHOT_PREINFUSION;
    s->started_ms       = now_ms;
    s->target_g         = target_g;
    s->ended            = SHOT_END_NONE;
    s->primed           = false;
    s->start_weight_g   = weight_g;   /* provisional — re-taken on the first tick */
    s->delivered_g      = 0.0f;
    s->disturbed        = false;
    s->last_weight_g    = weight_g;
    s->last_update_ms   = now_ms;
    s->last_change_ms   = now_ms;
    s->max_delivered_g  = 0.0f;
    s->last_progress_ms = now_ms;
    s->temp_ok          = fabsf(brew_c - setpoint_c) <= SHOT_TEMP_TOLERANCE_C;
}

void shot_abort(shot_state_t *s, shot_end_t why)
{
    if (!shot_active(s)) {
        return;                 /* stopping a finished shot is a no-op, not an error */
    }
    s->phase = SHOT_DONE;
    s->ended = why;
}

float shot_net_g(const shot_state_t *s, float weight_g)
{
    return weight_g - s->start_weight_g;
}

float shot_cut_weight_g(const philcoino_config_t *cfg, float target_g)
{
    float lead = cfg->stop_lead_g;

    /* The allowance can never eat more than half the target. Both fields are
     * independently settable, so a 20 g lead against a 5 g target is reachable
     * through the API — and would stop the pump before anything came out. */
    const float half = target_g * 0.5f;
    if (lead > half) {
        lead = half;
    }
    return target_g - lead;
}

float shot_stop_at_g(const shot_state_t *s, const philcoino_config_t *cfg)
{
    return shot_cut_weight_g(cfg, s->target_g);
}

uint32_t shot_elapsed_ms(const shot_state_t *s, uint32_t now_ms)
{
    if (s->phase == SHOT_IDLE) {
        return 0;
    }
    return now_ms - s->started_ms;
}

const char *shot_end_str(shot_end_t why)
{
    switch (why) {
        case SHOT_END_TARGET:      return "target";
        case SHOT_END_TIMEOUT:     return "timeout";
        case SHOT_END_STALLED:     return "scale_stalled";
        case SHOT_END_NO_PROGRESS: return "no_progress";
        case SHOT_END_STOPPED:     return "stopped";
        case SHOT_END_FAULT:       return "fault";
        default:                   return "none";
    }
}

/* Fold one reading into delivered_g, rejecting anything the pump could not have
 * produced. Returns the interval, so the caller knows whether time moved. */
static float accumulate(shot_state_t *s, uint32_t now_ms, float weight_g)
{
    /* First real sample: this is the zero, and the clock starts here. Anything
     * derived from the provisional values in shot_begin() would be comparing a
     * fresh reading against a stale one across an interval of a millisecond or
     * two, which is not a rate. */
    if (!s->primed) {
        s->primed         = true;
        s->start_weight_g = weight_g;
        s->last_weight_g  = weight_g;
        s->last_update_ms = now_ms;
        return 0.0f;
    }

    const float dt_s = (float)(now_ms - s->last_update_ms) / 1000.0f;
    s->last_update_ms = now_ms;

    /* Two calls in the same millisecond carry no rate information, so there is
     * no plausible step to compare against. Take the reading, credit nothing. */
    if (dt_s <= 0.0f) {
        s->last_weight_g = weight_g;
        return 0.0f;
    }

    float delta = weight_g - s->last_weight_g;
    s->last_weight_g = weight_g;

    const float max_step = SHOT_MAX_PLAUSIBLE_GS * dt_s;
    if (fabsf(delta) > max_step) {
        /* Keep the sign. Clamping negatives to zero would let symmetric noise
         * ratchet delivered_g upward and manufacture progress that never
         * happened — exactly what must not be hidden. */
        delta = (delta > 0.0f) ? max_step : -max_step;
        s->disturbed = true;
    }

    s->delivered_g += delta;
    return dt_s;
}

uint8_t shot_update(shot_state_t *s, const philcoino_config_t *cfg,
                    uint32_t now_ms, float weight_g)
{
    if (!shot_active(s)) {
        return 0;
    }

    const uint32_t elapsed = now_ms - s->started_ms;

    /* Liveness before accumulation, so the timestamp is maintained on every
     * path. Narrow: it only catches a reading that stops arriving entirely. */
    if (weight_g != s->last_weight_g) {
        s->last_change_ms = now_ms;
    }

    accumulate(s, now_ms, weight_g);

    if (s->delivered_g > s->max_delivered_g + SHOT_PROGRESS_G) {
        s->max_delivered_g  = s->delivered_g;
        s->last_progress_ms = now_ms;
    }

    /* Order below is priority order, as in safety.c.
     *
     * Target wins over every abort: if the cup is full, reporting anything else
     * sends whoever reads it hunting a fault that is not there. */
    if (s->delivered_g >= shot_stop_at_g(s, cfg)) {
        s->phase = SHOT_DONE;
        s->ended = SHOT_END_TARGET;
        return 0;
    }

    if (elapsed >= SHOT_MAX_MS) {
        s->phase = SHOT_DONE;
        s->ended = SHOT_END_TIMEOUT;
        return 0;
    }

    if (now_ms - s->last_change_ms >= SHOT_STALL_MS) {
        s->phase = SHOT_DONE;
        s->ended = SHOT_END_STALLED;
        return 0;
    }

    /* preinfusion_s of 0 falls straight through to extraction on the first
     * tick, which is how preinfusion gets disabled. */
    const uint32_t preinfusion_ms = (uint32_t)(cfg->preinfusion_s * 1000.0f);
    const bool preinfusing = elapsed < preinfusion_ms;

    /* Extraction only. A dry puck gives up nothing during preinfusion, and that
     * is correct behaviour rather than a fault — so the clock does not start
     * until there is something to expect. */
    if (preinfusing) {
        s->last_progress_ms = now_ms;
    } else if (now_ms - s->last_progress_ms >= SHOT_PROGRESS_MS) {
        s->phase = SHOT_DONE;
        s->ended = SHOT_END_NO_PROGRESS;
        return 0;
    }

    s->phase = preinfusing ? SHOT_PREINFUSION : SHOT_EXTRACTING;

    /* Both go through config_resolve_pump_pct(), so the 90% cap and the 50%
     * floor apply to a shot exactly as they do to manual control. */
    return config_resolve_pump_pct(
        cfg, preinfusing ? cfg->preinfusion_pct : cfg->extract_pct);
}
