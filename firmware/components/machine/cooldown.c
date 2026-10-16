/* Pure cooldown logic — when the flush has moved enough water. No ESP-IDF here;
 * host-tests/ compiles this file directly. See cooldown.h for the stop law and
 * why it is a prediction rather than a PID. */

#include "cooldown.h"

void cooldown_begin(cooldown_t *c, float brew_c, uint32_t now_ms)
{
    c->started_ms  = now_ms;
    c->progress_ms = now_ms;
    c->best_c      = brew_c;
    c->last_ms     = now_ms;
    c->last_c      = brew_c;
    c->rate_c_s    = 0.0f;
}

float cooldown_rate(const cooldown_t *c)
{
    return c->rate_c_s;
}

float cooldown_predicted_c(const cooldown_t *c, float brew_c, float lead_s)
{
    /* Only a FALLING rate predicts anything. A noisy uptick clamped to zero
     * here means the prediction can only ever be reached early by real
     * cooling, never pushed later by noise into a deeper undershoot. */
    const float r = c->rate_c_s < 0.0f ? c->rate_c_s : 0.0f;
    return brew_c + r * lead_s;
}

cool_result_t cooldown_update(cooldown_t *c, float brew_c, uint32_t now_ms,
                              float target_c, float lead_s)
{
    /* The real dt, not CTRL_PERIOD_MS: a tick that runs late must not read as
     * a faster fall than the boiler is making. */
    const float dt = (float)(now_ms - c->last_ms) / 1000.0f;
    if (dt > 0.0f) {
        const float d     = (brew_c - c->last_c) / dt;
        const float alpha = dt / (COOLDOWN_RATE_TAU_S + dt);
        c->rate_c_s += alpha * (d - c->rate_c_s);
        c->last_ms   = now_ms;
        c->last_c    = brew_c;
    }

    if (brew_c < c->best_c - COOLDOWN_STALL_DROP_C) {
        c->best_c      = brew_c;
        c->progress_ms = now_ms;
    }

    if (brew_c <= target_c) {
        return COOL_REACHED;
    }
    if (now_ms - c->started_ms >= COOLDOWN_ARM_MS &&
        cooldown_predicted_c(c, brew_c, lead_s) <= target_c) {
        return COOL_PREDICTED;
    }
    if (now_ms - c->started_ms >= COOLDOWN_MAX_MS) {
        return COOL_TIMEOUT;
    }
    if (now_ms - c->progress_ms >= COOLDOWN_STALL_MS) {
        return COOL_STALL;
    }
    return COOL_RUNNING;
}

const char *cooldown_result_str(cool_result_t r)
{
    switch (r) {
        case COOL_RUNNING:   return "running";
        case COOL_PREDICTED: return "predicted landing at brew temperature";
        case COOL_REACHED:   return "reached brew temperature";
        case COOL_TIMEOUT:   return "TIMED OUT";
        case COOL_STALL:     return "STALLED — boiler not cooling, check water and pump";
    }
    return "?";
}
