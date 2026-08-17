/* The swappable temperature controller.
 *
 * machine.c holds a temp_controller_t* and never learns which implementation
 * it has. Changing the algorithm means changing which constructor is called —
 * nothing else moves, and neither the API nor the app is affected.
 *
 * M0 ships a bang-bang placeholder. M2 replaces it with a PID; a later
 * profile-following implementation can shape a curve over the shot using
 * shot_elapsed_ms. See docs/05-control.md.
 */

#ifndef PHILCOINO_TEMP_CONTROLLER_H
#define PHILCOINO_TEMP_CONTROLLER_H

#include <stdbool.h>
#include <stdint.h>

#include "esp_err.h"

typedef struct {
    float    setpoint_c;      /* target for the active mode                  */
    float    brew_c;          /* bottom sensor, offset already applied       */
    float    steam_c;         /* top sensor, offset already applied          */
    float    dt_s;            /* measured elapsed time since the last tick,
                                 never assumed — a controller that assumes a
                                 fixed rate mistunes itself when it changes  */
    bool     steam_mode;
    /* The over-temperature ceilings ACTUALLY ARMED for this mode, not the
       compiled-in defaults. The override selector throttles against these, so
       if they disagree with what safety.c will enforce the throttle eases
       toward a limit that is not the one that trips — which is exactly what
       happened with a commissioning set armed at 125 and a selector still
       aiming at 140. */
    float    brew_ceiling_c;
    float    steam_ceiling_c;
    uint8_t  pump_pct;        /* commanded pump power. Feed-forward input:
                                 flow is a known incoming cold-water load,
                                 so it need not be discovered via error.     */
    uint32_t shot_elapsed_ms; /* 0 when not extracting                       */
} temp_input_t;

typedef struct temp_controller_s temp_controller_t;

typedef struct {
    const char *name;
    esp_err_t (*init)(temp_controller_t *self);
    void      (*reset)(temp_controller_t *self);
    /* Returns heater duty, 0.0 to 1.0. Returning the actuator value rather
     * than a setpoint keeps the interface honest for bang-bang, PID and
     * curve-following alike. */
    float     (*update)(temp_controller_t *self, const temp_input_t *in);
} temp_controller_api_t;

struct temp_controller_s {
    const temp_controller_api_t *api;
    void *state;
};

/* The real controller (M2). Gains come from config, so tuning does not need a
 * reflash. See temp_pid.h and docs/05-control.md. */
temp_controller_t *temp_controller_pid(void);

/* M0/M1 placeholder, kept for bring-up and for A/B comparison during tuning.
 *
 * NOT usable at production limits: it runs full duty right up to setpoint and
 * then cuts, and this boiler coasts ~7 C on stored element energy. From a 93 C
 * setpoint that lands on the 100 C cutoff and faults on every warm-up. */
temp_controller_t *temp_controller_bangbang(void);

#endif /* PHILCOINO_TEMP_CONTROLLER_H */
