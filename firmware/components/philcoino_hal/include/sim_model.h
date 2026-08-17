/* The simulated machine's physics.
 *
 * Pure C, no ESP-IDF — host-tests/ compiles this directly, the same split as
 * config.c / config_store.c. hal_sim.c is the thin wrapper that supplies real
 * elapsed time.
 *
 * Parameters come from docs/01-hardware.md: 850 W element, ~100 ml water plus
 * ~250 g aluminium, and the ungrounded FTARB03-K probes' response lag.
 */

#ifndef PHILCOINO_SIM_MODEL_H
#define PHILCOINO_SIM_MODEL_H

#include <stdbool.h>
#include <stdint.h>

#define SIM_ELEMENT_W        850.0f
/* MEASURED on the real machine (M2): 46.00 -> 72.25 C in 41.5 s at full duty
 * = 0.63 C/s, so 850 W / 0.63 = ~1350 J/K. The original 644 J/K estimate
 * (0.1 kg water + 0.25 kg aluminium) was half the truth — there is more mass
 * in the boiler than the spec sheet suggested. Keeping the simulator honest
 * matters: the app is developed against it. */
#define SIM_THERMAL_MASS_J_K 1350.0f
#define SIM_LOSS_W_K         0.55f    /* ~40 W standing loss at 73 K above ambient */
#define SIM_AMBIENT_C        20.0f

/* Ungrounded probes are thermally isolated from the sheath and respond slowly.
 * The top probe sits nearer the element, so it is both faster and reads high. */
#define SIM_TAU_BREW_S       4.0f
#define SIM_TAU_STEAM_S      2.5f
#define SIM_STEAM_HOT_BIAS_C 10.0f

/* Free-flow rate at 100 % pump, grams/second. The usable window is 50-90 %. */
#define SIM_FLOW_G_S_AT_FULL 2.5f

typedef struct {
    float t_boiler_c;       /* the metal — what the physics acts on */
    float t_brew_sensor_c;  /* what the bottom probe reports */
    float t_steam_sensor_c; /* what the top probe reports */
    float weight_g;
} sim_state_t;

void sim_model_init(sim_state_t *s);

/* Advance the model by dt_s with the given actuator state held constant.
 *
 * Callers integrate on every actuator CHANGE, not on a fixed tick, so the
 * piecewise-constant input is reproduced exactly and the heater's 1 s PWM
 * pattern survives instead of being averaged away. Internally sub-steps so a
 * long dt stays accurate. */
void sim_model_advance(sim_state_t *s, float dt_s, bool heater_on, uint8_t pump_pct);

#endif /* PHILCOINO_SIM_MODEL_H */
