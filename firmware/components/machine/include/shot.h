/* Extraction: fixed or recipe phases, filtered weight stops, and safety guards.
 *
 * PURE C, no ESP-IDF — host-tests/ compiles this file directly. It decides what
 * the pump should be doing and when to stop; machine.c owns the actuator and
 * the clock.
 *
 * Legacy shots stop by weight. Recipes may also end when their final step
 * completes; the scale remains required and the same safety ceiling applies.
 *
 * Weight is the global yield stop, so most of the code below is about not
 * trusting the scale. Two failures were observed on hardware, and
 * both defeated the first design:
 *
 *   1. A DISTURBANCE reads as coffee. Reaching for the scale mid-shot added
 *      ~7 g in one 250 ms tick and the shot reported "target" 2 s early.
 *   2. A DETACHED LOAD CELL is invisible electrically. The HX711 stays powered
 *      and keeps converting a floating input into plausible, jittering numbers
 *      — 113 counts of noise against a live cell's 146. Nothing freezes, no
 *      value is out of range, and the shot simply never reaches target.
 *
 * So the guards here are PHYSICAL, not electrical: reject weight changes faster
 * than the pump can pour, and require the cup to actually gain weight while
 * pumping. Neither depends on the sensor announcing its own failure.
 */

#ifndef PHILCOINO_SHOT_H
#define PHILCOINO_SHOT_H

#include <stdbool.h>
#include <stdint.h>

#include "config.h"
#include "recipe.h"

/* Hard ceiling on a shot. A real espresso is 25-35 s, so this fires only on a
 * genuine fault.
 *
 * Dropping brew-by-time removed a stop MODE, not the need for a time LIMIT:
 * without one, a scale that stops tracking leaves the pump running until the
 * tank empties. At the 4.64 g/s measured at 90%, 60 s is ~275 ml — unpleasant
 * but bounded. */
#define SHOT_MAX_MS  60000u

/* Fastest weight gain that could be real, in g/s.
 *
 * Measured maximum flow is 4.64 g/s at 90% pump. 12 is ~2.6x that, so nothing
 * the machine can actually do gets clipped, while a knock, a lean on the drip
 * tray, or a config change moving the tare mid-shot does.
 *
 * A clipped tick still contributes its plausible share rather than being
 * dropped, and the sign is kept: clamping negatives to zero would let symmetric
 * sensor noise accumulate into phantom progress, which is precisely what would
 * hide failure 2 above. */
#define SHOT_MAX_PLAUSIBLE_GS  12.0f

/* Liveness, for the case where the reading genuinely stops arriving — the data
 * line dying, or the HX711 itself losing power. Exact equality, because a live
 * cell jitters in its low bits every sample.
 *
 * This is a NARROW check. It does NOT catch a detached load cell (failure 2),
 * which was the original and mistaken claim. It is kept because it costs
 * nothing and catches a truly dead sensor in 5 s rather than 15. */
#define SHOT_STALL_MS  5000u

/* The real safety net for a scale that has stopped tracking the pour.
 *
 * Once extraction begins, the cup must gain SHOT_PROGRESS_G within
 * SHOT_PROGRESS_MS, and again within every window after that. Deliberately
 * generous: a fine grind can take several seconds to give up its first drops,
 * and aborting a good shot is a worse failure than pumping a few extra seconds.
 *
 * PREINFUSION AND THE SOAK ARE BOTH EXEMPT — a dry puck absorbing water
 * produces nothing at all, and a soak with the pump off produces less than
 * that. Both are the correct behaviour, not a fault. The exemption is not
 * optional for the soak: soak_s clamps at 30 s against this 15 s window, so
 * without it a long soak would abort its own shot with no_progress. */
#define SHOT_PROGRESS_MS  15000u
#define SHOT_PROGRESS_G   1.0f

/* How far off setpoint the boiler may be before the shot is flagged. It does
 * not block the shot — see shot_state_t.temp_ok. */
#define SHOT_TEMP_TOLERANCE_C  3.0f

/* The shot profile, in order. SOAKING sits between the two because that is
 * where it runs; unlike philcoino_config_t this enum is never persisted, so
 * inserting into the middle costs nothing.
 *
 * Modelled on Gaggiuino's phase list — see the Upstream section in AGENTS.md.
 * These broad categories preserve the existing telemetry/CSV vocabulary. A
 * recipe additionally exposes its actual step index and name; its bounded
 * array remains allocation-free, unlike upstream's std::vector<Phase>. */
typedef enum {
    SHOT_IDLE = 0,
    SHOT_PREINFUSION,
    SHOT_SOAKING,
    SHOT_EXTRACTING,
    SHOT_DONE,
} shot_phase_t;

typedef enum {
    SHOT_END_NONE = 0,
    SHOT_END_RECIPE,
    SHOT_END_SENSOR,
    SHOT_END_TARGET,       /* the cup reached the target */
    SHOT_END_TIMEOUT,      /* SHOT_MAX_MS elapsed */
    SHOT_END_STALLED,      /* the reading stopped arriving at all */
    SHOT_END_NO_PROGRESS,  /* pumping, but the cup is not filling */
    SHOT_END_STOPPED,      /* the operator stopped it */
    SHOT_END_FAULT,        /* an interlock latched */
} shot_end_t;

typedef struct {
    const recipe_t *recipe; /* owned by control task, immutable until next start */
    recipe_run_t recipe_run;
    float recipe_pressure, recipe_flow, recipe_volume;
    bool recipe_sensor_ok;
    uint32_t recipe_previous_ms;
    shot_phase_t phase;
    uint32_t     started_ms;
    float        target_g;
    shot_end_t   ended;

    /* Shot-local zero. Deliberately NOT a real tare: a tare writes scale_offset
     * to NVS, and an NVS commit disables the flash cache for tens of
     * milliseconds. Nothing here needs to outlive the shot. */
    float        start_weight_g;

    /* What the stop decision runs on: the sum of per-tick changes, each limited
     * to SHOT_MAX_PLAUSIBLE_GS. NOT simply (weight - start_weight), so that a
     * single disturbance cannot hand the shot a finished verdict. */
    float        delivered_g;
    /* True once any tick had to be clipped. Surfaced in telemetry, because a
     * shot that was knocked is worth knowing about even though it completed. */
    bool         disturbed;

    /* False until the first shot_update() has run. shot_begin() is called from
     * the command queue, which is drained BEFORE the sensors are read, so the
     * weight it is handed is a control period old and its timestamp is a few
     * milliseconds off the first update. Seeding the rate limiter from that
     * pair made the first tick look like an enormous g/s and flagged every
     * single shot as disturbed. The first update establishes the zero and the
     * timebase instead, and credits nothing. */
    bool         primed;
    float        last_weight_g;
    uint32_t     last_update_ms;
    uint32_t     last_change_ms;    /* liveness */
    float        max_delivered_g;   /* progress */
    uint32_t     last_progress_ms;

    /* Captured once at the start rather than sampled live, so the app can say
     * "this shot was pulled cold" after the fact. */
    bool         temp_ok;

    /* When extraction actually began, latched on the tick the phase first
     * becomes SHOT_EXTRACTING rather than recomputed from config. Config can be
     * PATCHed mid-shot, and a soak_s edited while the pump is running would
     * otherwise retroactively move the boundary under a timer someone is
     * watching.
     *
     * The bool is not redundant: now_ms wraps, so 0 is a legal timestamp and
     * cannot serve as "not yet". */
    bool         extract_started;
    uint32_t     extract_started_ms;

    /* Stamped on every ending, so the three times freeze at what the shot
     * actually took instead of running on while SHOT_DONE sits in telemetry. */
    uint32_t     ended_ms;
} shot_state_t;

/* True while the shot owns the pump. */
bool shot_active(const shot_state_t *s);

/* Begin. target_g is the weight wanted IN THE CUP; the drip allowance in
 * cfg->stop_lead_g is subtracted later, not here, so telemetry reports what was
 * asked for.
 *
 * brew_c/setpoint_c only set temp_ok. An off-temperature shot is flagged, never
 * refused — during commissioning, refusing is the more annoying failure. */
void shot_begin(shot_state_t *s, uint32_t now_ms, float weight_g,
                float target_g, float brew_c, float setpoint_c);

/* One tick. Returns the pump percentage to apply — 0 once the shot has ended.
 * Sets s->ended and moves to SHOT_DONE on any ending.
 *
 * Must be called at a roughly regular cadence: the plausibility limit is a
 * rate, so it needs the interval between calls to mean something. */
uint8_t shot_update(shot_state_t *s, const philcoino_config_t *cfg,
                    uint32_t now_ms, float weight_g);

/* End it from outside — the operator asked, or an interlock latched. now_ms
 * stamps the ending so the times freeze where the shot actually stopped; every
 * caller is already holding it. */
void shot_abort(shot_state_t *s, shot_end_t why, uint32_t now_ms);

/* What the scale literally says, relative to the shot's zero. Differs from
 * delivered_g exactly when something disturbed the cell, which makes the gap
 * between the two worth showing. */
float shot_net_g(const shot_state_t *s, float weight_g);

/* The weight at which the pump cuts out: target minus the drip allowance.
 * Exposed because it is the number worth arguing about — a test or an API
 * response that re-derives it is not checking what the machine does.
 *
 * Takes the target directly so the API can answer "where will this stop?"
 * before a shot exists. */
float shot_cut_weight_g(const philcoino_config_t *cfg, float target_g);
float shot_stop_at_g(const shot_state_t *s, const philcoino_config_t *cfg);

/* The three clocks the app shows. All are 0 before a shot, live during one,
 * and FROZEN at the final value afterwards — a shot timer that resets itself
 * the instant the pump stops is the one moment it is useless.
 *
 * preinfusion_ms covers the whole pre-extraction block, soak included: the two
 * are one operation from the operator's side, and splitting them on screen
 * buys nothing that the phase name does not already say. */
uint32_t    shot_elapsed_ms(const shot_state_t *s, uint32_t now_ms);
uint32_t    shot_preinfusion_ms(const shot_state_t *s, uint32_t now_ms);
uint32_t    shot_extraction_ms(const shot_state_t *s, uint32_t now_ms);

const char *shot_end_str(shot_end_t why);
const char *shot_phase_str(shot_phase_t phase);

#endif /* PHILCOINO_SHOT_H */
