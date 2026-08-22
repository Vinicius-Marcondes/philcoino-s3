#include "sim_model.h"

#include <math.h>

/* Sub-step size. dt/tau must stay small for explicit Euler to be accurate.
 * The fastest time constant is now SIM_TAU_PRESSURE_S = 0.3 s, so 20 ms gives
 * dt/tau = 0.067 — still comfortably inside the stable range, though no longer
 * the 0.008 that the thermal states alone gave. Shorten this if anything
 * faster than ~0.2 s is ever modelled here. */
#define SIM_SUBSTEP_S 0.02f

void sim_model_init(sim_state_t *s)
{
    s->t_boiler_c       = SIM_AMBIENT_C;
    s->t_brew_sensor_c  = SIM_AMBIENT_C;
    s->t_steam_sensor_c = SIM_AMBIENT_C;
    s->weight_g         = 0.0f;
    s->pressure_bar     = 0.0f;
}

static void step(sim_state_t *s, float dt, bool heater_on, uint8_t pump_pct)
{
    /* Boiler body: element power in, ambient loss out. */
    const float p_in  = heater_on ? SIM_ELEMENT_W : 0.0f;
    const float p_out = SIM_LOSS_W_K * (s->t_boiler_c - SIM_AMBIENT_C);
    s->t_boiler_c += (p_in - p_out) / SIM_THERMAL_MASS_J_K * dt;

    /* Probes lag the metal. The top probe also reads high while the element
     * is energised, which is exactly why the two need separate offsets. */
    const float brew_target  = s->t_boiler_c;
    const float steam_target = s->t_boiler_c + (heater_on ? SIM_STEAM_HOT_BIAS_C : 0.0f);

    s->t_brew_sensor_c  += (brew_target - s->t_brew_sensor_c) * dt / SIM_TAU_BREW_S;
    s->t_steam_sensor_c += (steam_target - s->t_steam_sensor_c) * dt / SIM_TAU_STEAM_S;

    /* Pump moves water into the cup. Cold water entering the boiler is not
     * modelled yet — it needs the shot logic from M5 to be meaningful. */
    if (pump_pct > 0) {
        s->weight_g += SIM_FLOW_G_S_AT_FULL * (pump_pct / 100.0f) * dt;
    }

    /* Pressure follows pump power through the same first-order lag in both
     * directions. Symmetric on purpose: a real group bleeds back through the
     * three-way valve at a different rate than it builds, but modelling that
     * asymmetry would be inventing a number nobody has measured. */
    const float p_target = SIM_PRESSURE_BAR_AT_FULL * (pump_pct / 100.0f);
    s->pressure_bar += (p_target - s->pressure_bar) * dt / SIM_TAU_PRESSURE_S;
}

void sim_model_advance(sim_state_t *s, float dt_s, bool heater_on, uint8_t pump_pct)
{
    if (!(dt_s > 0.0f) || isnan(dt_s)) {
        return;
    }
    /* A very long gap (debugger pause, first call after boot) would otherwise
     * cost a lot of sub-steps for no benefit. */
    if (dt_s > 10.0f) {
        dt_s = 10.0f;
    }

    while (dt_s > 0.0f) {
        const float dt = dt_s > SIM_SUBSTEP_S ? SIM_SUBSTEP_S : dt_s;
        step(s, dt, heater_on, pump_pct);
        dt_s -= dt;
    }
}
