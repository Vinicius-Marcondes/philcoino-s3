/* Pure settings logic — defaults, clamping, pump resolution.
 * No ESP-IDF here; host-tests/ compiles this file directly. */

#include "config.h"

#include <math.h>

static float clampf(float v, float lo, float hi)
{
    if (isnan(v)) {
        return lo;
    }
    return v < lo ? lo : (v > hi ? hi : v);
}

static uint8_t clampu8(int v, int lo, int hi)
{
    return (uint8_t)(v < lo ? lo : (v > hi ? hi : v));
}

void config_set_defaults(philcoino_config_t *cfg)
{
    cfg->brew_setpoint_c  = 93.0f;
    cfg->steam_setpoint_c = 135.0f;

    /* Uncalibrated. Both sensors read boiler metal rather than water, so these
     * need measuring against a thermometer in the basket — see docs/05-control.md.
     * Shipping someone else's offsets would be worse than shipping none. */
    cfg->brew_offset_c  = 0.0f;
    cfg->steam_offset_c = 0.0f;

    cfg->pump_cap_pct = PHILCOINO_PUMP_CAP_MAX_PCT;
    cfg->pump_min_pct = 50;   /* measured: the ULKA does not move water below this */

    cfg->preinfusion_pct = 55;
    cfg->preinfusion_s   = 6.0f;
    cfg->extract_pct     = 80;

    cfg->shot_target_g = 36.0f;
    cfg->shot_target_s = 30.0f;

    cfg->scale_factor = 1.0f;   /* uncalibrated; 1.0 rather than 0 so nothing divides by zero */
    cfg->stop_lead_g  = 0.0f;   /* unmeasured until a few real shots exist (M5) */
}

void config_clamp(philcoino_config_t *cfg)
{
    cfg->brew_setpoint_c = clampf(cfg->brew_setpoint_c,
                                  PHILCOINO_BREW_SETPOINT_MIN,
                                  PHILCOINO_BREW_SETPOINT_MAX);
    cfg->steam_setpoint_c = clampf(cfg->steam_setpoint_c,
                                   PHILCOINO_STEAM_SETPOINT_MIN,
                                   PHILCOINO_STEAM_SETPOINT_MAX);

    cfg->brew_offset_c  = clampf(cfg->brew_offset_c,
                                 -PHILCOINO_OFFSET_ABS_MAX, PHILCOINO_OFFSET_ABS_MAX);
    cfg->steam_offset_c = clampf(cfg->steam_offset_c,
                                 -PHILCOINO_OFFSET_ABS_MAX, PHILCOINO_OFFSET_ABS_MAX);

    /* The cap can never be raised past the hard limit, whatever the request. */
    cfg->pump_cap_pct = clampu8(cfg->pump_cap_pct, 0, PHILCOINO_PUMP_CAP_MAX_PCT);
    /* A minimum above the cap would leave no usable range at all. */
    cfg->pump_min_pct = clampu8(cfg->pump_min_pct, 0, cfg->pump_cap_pct);

    /* Profile powers are either off, or inside the usable window. */
    cfg->preinfusion_pct = config_resolve_pump_pct(cfg, cfg->preinfusion_pct);
    cfg->extract_pct     = config_resolve_pump_pct(cfg, cfg->extract_pct);

    cfg->preinfusion_s = clampf(cfg->preinfusion_s, 0.0f, 60.0f);
    cfg->shot_target_g = clampf(cfg->shot_target_g, 1.0f, 200.0f);
    cfg->shot_target_s = clampf(cfg->shot_target_s, 1.0f, 120.0f);

    /* Never zero — weight is derived by dividing by this. Sign is allowed:
     * a load cell wired the other way round gives a legitimate negative factor. */
    if (isnan(cfg->scale_factor) || fabsf(cfg->scale_factor) < 1e-6f) {
        cfg->scale_factor = 1.0f;
    }

    cfg->stop_lead_g = clampf(cfg->stop_lead_g, 0.0f, 20.0f);
}

uint8_t config_resolve_pump_pct(const philcoino_config_t *cfg, int pct)
{
    if (pct <= 0) {
        return 0;               /* off is off — not "very slow" */
    }
    if (pct > cfg->pump_cap_pct) {
        return cfg->pump_cap_pct;
    }
    if (pct < cfg->pump_min_pct) {
        return cfg->pump_min_pct;
    }
    return (uint8_t)pct;
}
