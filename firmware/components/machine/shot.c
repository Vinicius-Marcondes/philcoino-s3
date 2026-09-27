/* Pure extraction logic — phases, the stop decision, the aborts.
 * No ESP-IDF here; host-tests/ compiles this file directly. */

#include "shot.h"

#include <math.h>
#include <stddef.h>

bool shot_active(const shot_state_t *s)
{
    /* SOAKING is active even though the pump is off. Leaving it out ends the
     * shot the moment it starts soaking — machine.c stops calling
     * shot_update(), so nothing ever advances it to extraction. */
    return s->phase == SHOT_PREINFUSION ||
           s->phase == SHOT_SOAKING ||
           s->phase == SHOT_EXTRACTING;
}

void shot_begin(shot_state_t *s, uint32_t now_ms, float weight_g,
                float target_g, float brew_c, float setpoint_c)
{
    s->recipe = NULL;
    recipe_reset(&s->recipe_run);
    s->recipe_previous_ms = now_ms;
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
    s->extract_started    = false;
    s->extract_started_ms = now_ms;
    s->ended_ms           = now_ms;
}

void shot_abort(shot_state_t *s, shot_end_t why, uint32_t now_ms)
{
    if (!shot_active(s)) {
        return;                 /* stopping a finished shot is a no-op, not an error */
    }
    s->phase    = SHOT_DONE;
    s->ended    = why;
    s->ended_ms = now_ms;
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

/* The clock the three accessors below read. It stops at the ending rather than
 * at "now", so a finished shot keeps reporting what it took — the app shows the
 * split until the next shot begins, the same way it already keeps showing the
 * final weight. */
static uint32_t shot_now(const shot_state_t *s, uint32_t now_ms)
{
    return (s->phase == SHOT_DONE) ? s->ended_ms : now_ms;
}

uint32_t shot_elapsed_ms(const shot_state_t *s, uint32_t now_ms)
{
    if (s->phase == SHOT_IDLE) {
        return 0;
    }
    return shot_now(s, now_ms) - s->started_ms;
}

uint32_t shot_extraction_ms(const shot_state_t *s, uint32_t now_ms)
{
    if (s->phase == SHOT_IDLE || !s->extract_started) {
        return 0;
    }
    return shot_now(s, now_ms) - s->extract_started_ms;
}

uint32_t shot_preinfusion_ms(const shot_state_t *s, uint32_t now_ms)
{
    if (s->phase == SHOT_IDLE) {
        return 0;
    }
    /* Still in the block, so it is simply everything so far. Derived by
     * subtraction once extraction has started, which keeps the two halves
     * summing to the total exactly — deriving both from the config clock
     * instead would let rounding put a stray millisecond on screen. */
    if (!s->extract_started) {
        return shot_elapsed_ms(s, now_ms);
    }
    return s->extract_started_ms - s->started_ms;
}

const char *shot_phase_str(shot_phase_t phase)
{
    switch (phase) {
        case SHOT_PREINFUSION: return "preinfusion";
        case SHOT_SOAKING:     return "soak";
        case SHOT_EXTRACTING:  return "extracting";
        case SHOT_DONE:        return "done";
        default:               return "idle";
    }
}

const char *shot_end_str(shot_end_t why)
{
    switch (why) {
        case SHOT_END_RECIPE:      return "recipe_complete";
        case SHOT_END_SENSOR:      return "sensor_lost";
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
        s->phase    = SHOT_DONE;
        s->ended    = SHOT_END_TARGET;
        s->ended_ms = now_ms;
        return 0;
    }

    if (elapsed >= SHOT_MAX_MS) {
        s->phase    = SHOT_DONE;
        s->ended    = SHOT_END_TIMEOUT;
        s->ended_ms = now_ms;
        return 0;
    }

    if (now_ms - s->last_change_ms >= SHOT_STALL_MS) {
        s->phase    = SHOT_DONE;
        s->ended    = SHOT_END_STALLED;
        s->ended_ms = now_ms;
        return 0;
    }

    if (s->recipe) {
        if (!s->recipe_sensor_ok) {
            shot_abort(s, SHOT_END_SENSOR, now_ms);
            return 0;
        }
        const uint32_t dt = now_ms - s->recipe_previous_ms;
        s->recipe_previous_ms = now_ms;
        const bool was_soak = s->recipe_run.entered &&
            s->recipe->steps[s->recipe_run.index].mode == RECIPE_SOAK;
        recipe_tick(&s->recipe_run, s->recipe, now_ms, s->recipe_pressure,
                    s->recipe_flow, s->delivered_g, s->recipe_volume);
        if (s->recipe_run.finished) {
            shot_abort(s, SHOT_END_RECIPE, now_ms);
            return 0;
        }
        const recipe_step_t *step = &s->recipe->steps[s->recipe_run.index];
        bool extracting = s->recipe_run.index >= s->recipe->extraction_step;
        if (!s->extract_started && extracting) {
            s->extract_started = true;
            s->extract_started_ms = now_ms;
            s->last_progress_ms = now_ms;
        }
        /* Soak pauses the remaining window, never grants a fresh one. Splitting
         * a stalled extraction into many steps must not defeat the guard. */
        if (!extracting) s->last_progress_ms = now_ms;
        else if (was_soak && s->last_progress_ms != now_ms) s->last_progress_ms += dt;
        if (extracting && now_ms - s->last_progress_ms >= SHOT_PROGRESS_MS) {
            shot_abort(s, SHOT_END_NO_PROGRESS, now_ms);
            return 0;
        }
        s->phase = step->mode == RECIPE_SOAK ? SHOT_SOAKING :
                   extracting ? SHOT_EXTRACTING : SHOT_PREINFUSION;
        return 0; /* recipe pressure/flow commands are resolved by machine.c */
    }

    /* The profile, off one clock. Either duration at 0 collapses its phase away:
     * soak_s of 0 restores the old two-phase shot exactly, and preinfusion_s of
     * 0 falls straight through to extraction on the first tick.
     *
     * Note the second term. THE SOAK IS A DWELL AFTER PREINFUSION, so with no
     * preinfusion to dwell after there is nothing to soak — it would just be a
     * delayed start against a dry puck. Turning preinfusion off has to turn the
     * whole block off, or "off" leaves the pump silent for four seconds and the
     * operator watching a machine that looks broken. The app already gates the
     * soak field on the preinfusion toggle; this is the same rule enforced
     * where it cannot be bypassed by a PATCH. */
    const uint32_t preinfusion_ms = (uint32_t)(cfg->preinfusion_s * 1000.0f);
    const uint32_t soak_end_ms    =
        (preinfusion_ms == 0) ? 0
                              : preinfusion_ms + (uint32_t)(cfg->soak_s * 1000.0f);

    shot_phase_t phase;
    if (elapsed < preinfusion_ms) {
        phase = SHOT_PREINFUSION;
    } else if (elapsed < soak_end_ms) {
        phase = SHOT_SOAKING;
    } else {
        phase = SHOT_EXTRACTING;
    }

    /* Extraction only. A dry puck gives up nothing during preinfusion, and a
     * soak with the pump off gives up less than that — both are correct
     * behaviour rather than a fault, so the clock does not start until there is
     * something to expect.
     *
     * The soak exemption is load-bearing, not tidiness: soak_s clamps at 30 s
     * against a 15 s SHOT_PROGRESS_MS window, so a long soak would otherwise
     * abort its own shot with no_progress before it ever reached the puck. */
    if (phase != SHOT_EXTRACTING) {
        s->last_progress_ms = now_ms;
    } else if (now_ms - s->last_progress_ms >= SHOT_PROGRESS_MS) {
        s->phase    = SHOT_DONE;
        s->ended    = SHOT_END_NO_PROGRESS;
        s->ended_ms = now_ms;
        return 0;
    }

    /* Latch the boundary the first time we cross it, rather than recomputing it
     * from config. config can be PATCHed mid-shot, and editing soak_s while the
     * pump is running would otherwise move a boundary already gone past. */
    if (phase == SHOT_EXTRACTING && !s->extract_started) {
        s->extract_started    = true;
        s->extract_started_ms = now_ms;
    }

    s->phase = phase;

    switch (phase) {
        case SHOT_PREINFUSION:
            return config_resolve_pump_pct(cfg, cfg->preinfusion_pct);

        case SHOT_SOAKING:
            /* Literal 0, deliberately not routed through
             * config_resolve_pump_pct() — there is no percentage to resolve.
             *
             * This is the OPEN-LOOP command, so it is also what runs if the
             * transducer is not reporting. With soak_bar set and a live sensor,
             * machine.c hands the pressure loop the target and it overrides
             * this; with no sensor the pump simply stays off. Falling back to
             * pumping blind through a dwell the operator asked to be quiet is
             * the wrong way to degrade. */
            return 0;

        default:
            return config_resolve_pump_pct(cfg, cfg->extract_pct);
    }
}
