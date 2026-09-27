/* The machine: state, control loop, and the only code that touches actuators.
 *
 * Cross-core contract (docs/02-firmware.md):
 *   - the control core owns all state
 *   - readers take a guarded snapshot copy
 *   - writers post a command onto a queue
 *   - NO networking task ever calls a hal_* function or mutates state here
 */

#ifndef PHILCOINO_MACHINE_H
#define PHILCOINO_MACHINE_H

#include <stdbool.h>
#include <stdint.h>

#include "esp_err.h"
#include "safety.h"
#include "recipe.h"
#include "sdkconfig.h"

typedef enum {
    MACHINE_MODE_IDLE = 0,
    MACHINE_MODE_BREW,
    MACHINE_MODE_STEAM,
    /* Pumping cold water through a steam-hot boiler to get back to brew
     * temperature. A real mode rather than a flag, because while cooling the
     * boiler is legitimately above 100 C and needs the relaxed ceiling — run as
     * "idle" it would latch overtemp_brew immediately, which is the very
     * failure cooldown exists to fix. Heater is forced off throughout. */
    MACHINE_MODE_COOLDOWN,
    MACHINE_MODE_FAULT,
    /* Open-loop heater at a fixed duty, for step tests and for driving a known
     * power while exercising interlocks. Time-limited and self-cancelling; the
     * controller is bypassed but the safety layer is NOT. */
    MACHINE_MODE_MANUAL,
} machine_mode_t;

/* An open pump-flow calibration window.
 *
 * The machine never runs the pump for this — it only measures a span of time
 * the operator opens and closes, so the same window works for a bench flush,
 * a run through the bare group, or a slice of a live shot, and it adds no
 * actuator path to reason about.
 *
 * strokes and ml_modelled are what the flow model saw over the window;
 * g_measured is what the scale gained. pump_fit_flow_at_zero() turns the three
 * into the flow-per-click that would have made them agree. See
 * pump_pressure.h for why that inversion is exact at any pressure.
 *
 * suggest is NaN when there is nothing to fit yet — no strokes, or the model
 * was rebuilt underneath the window. */
typedef struct {
    bool     open;
    float    seconds;
    uint32_t strokes;
    float    ml_modelled;
    float    g_measured;
    float    mean_bar;       /* stroke-weighted: where the fit was taken */
    float    suggest;
    /* True when pump_flow_at_zero changed while the window was open, which
     * makes ml_modelled a mixture of two models and the fit meaningless. Its
     * own flag rather than a silent NaN, because the likeliest cause is the
     * operator saving a previous suggestion mid-window. */
    bool     model_changed;
} pump_cal_t;

/* Everything the API layer can observe. Mirrors the telemetry frame in
 * docs/03-api.md field for field. */
typedef struct {
    uint32_t       uptime_ms;
    machine_mode_t mode;
    const char    *fault;        /* NULL when healthy; a stable code otherwise */

    bool           sim;          /* true when the peripherals are simulated */

    float          brew_c;       /* offset applied */
    float          steam_c;      /* offset applied */
    float          brew_raw_c;   /* straight off the sensor, for calibration */
    float          steam_raw_c;
    float          setpoint_c;   /* active target, 0 when idle */
    float          heater_duty;  /* 0.0 .. 1.0 */
    /* The COMMANDED percentage: whatever the current phase, cooldown or a
     * manual command asked for. Under open loop this is also what the pump
     * gets. */
    uint8_t        pump_pct;
    /* What the pump ACTUALLY got: the PEAK duty pump_task applied since the
     * last telemetry tick, after the closed loop, the min/cap window and the
     * overpressure taper.
     *
     * Peak rather than instantaneous because pump_task runs at 100 Hz and this
     * is published at 4 — a point sample shows one tick in 25 and can miss the
     * opening entirely, which is the one thing it exists to show.
     *
     * The two are unrelated under pressure control — pump_pct sits at the
     * phase's configured percentage while the loop modulates freely around it.
     * Reading pump_pct and believing it describes the pump is exactly the
     * mistake that made a full-duty shot start invisible on the graph. */
    uint8_t        pump_applied_pct;

    float          weight_g;
    float          flow_gs;

    /* Pressure transducer (M8).
     *
     * pressure_ok false means the reading cannot have come from a working
     * sensor — disconnected, unpowered, or the divider has failed. That is a
     * STATE, not a fault: the machine keeps running open-loop and telemetry
     * reports pressure_bar as null. pressure_mv is the uncorrected reading,
     * carried for calibration exactly as brew_raw_c is. */
    bool           pressure_ok;
    int            pressure_mv;
    float          pressure_bar;
    /* Target the pump is holding to right now. 0 means open loop — either no
     * shot is running, or that phase has no pressure target set. */
    float          pressure_target_bar;
    /* Millilitres per second, MODELLED from the stroke count and the pressure,
     * not measured. There is no flowmeter. Trustworthy enough to control on,
     * which is what Gaggiuino does with it; do not present it as a gauge. */
    float          pump_flow_mls;

    /* Steam water fill (DreamSteam). steam_fill is true only while the pump is
     * actually dosing, which is a fraction of the time even when the feature is
     * working — see steam_fill.h for the dose/settle cycle. steam_fill_s is the
     * session budget already used, so a client can show how much is left before
     * injection stops helping. Both read 0/false whenever the feature is off,
     * which is the default. */
    bool           steam_fill;
    float          steam_fill_s;

    char recipe_id[RECIPE_TEXT], step_name[RECIPE_TEXT];
    int step_index;
    uint32_t step_elapsed_ms;
    recipe_mode_t recipe_mode;
    float flow_target_mls, prepared_brew_c;
    uint32_t shot_sequence;
    bool           shot_active;
    /* Which phase the shot is in: "idle", "preinfusion", "soak", "extracting"
     * or "done". The only outward sign of the profile — before this existed a
     * client had to infer it from pressure_target_bar, which reads 0 on both
     * sides of the soak whenever pressure control is off. */
    const char    *shot_phase;
    /* The three clocks. shot_preinfusion_ms covers the whole pre-extraction
     * block, soak included, so the two halves sum to shot_elapsed_ms exactly.
     *
     * All three FREEZE at the ending and stay published until the next shot
     * begins, like shot_net_g below. 0 only before the first shot. */
    uint32_t       shot_elapsed_ms;
    uint32_t       shot_preinfusion_ms;
    uint32_t       shot_extraction_ms;
    const char    *shot_by;      /* always "weight" — see shot.h */
    float          shot_target;  /* grams asked for, not the early-stop point */
    /* What the stop decision runs on: per-tick gains, each limited to what the
     * pump could actually pour. A knock cannot push this to target. */
    float          shot_delivered_g;
    /* What the scale literally says, relative to the shot's zero. Keeps
     * updating AFTER the shot ends, on purpose: watching the drip land is how
     * stop_lead_g gets tuned. Reads negative once the cup is lifted.
     *
     * Equal to shot_delivered_g on a clean shot; the GAP between them is the
     * size of whatever disturbed the cell. */
    float          shot_net_g;
    /* True if any tick had to be clipped as physically impossible. */
    bool           shot_disturbed;
    /* False when the boiler was more than SHOT_TEMP_TOLERANCE_C off setpoint at
     * the moment the shot started. Advisory: it never blocks a shot. */
    bool           shot_temp_ok;
    /* Why the last shot ended — "target", "timeout", "scale_stalled",
     * "stopped", "fault", or "none" before the first shot. Survives the shot so
     * the app can report an outcome rather than just watching active go false. */
    const char    *shot_last_end;

    /* The calibration window, live. open is false whenever none is running,
     * which is nearly always — telemetry omits the object entirely then. */
    pump_cal_t     pump_cal;
} machine_snapshot_t;

typedef enum {
    MACHINE_CMD_SET_MODE = 0,
    MACHINE_CMD_SET_PUMP,
    MACHINE_CMD_CLEAR_FAULT,
    MACHINE_CMD_TARE,
    MACHINE_CMD_MANUAL_DUTY,
    MACHINE_CMD_SHOT_START,
    MACHINE_CMD_RECIPE_START,
    MACHINE_CMD_PREPARE,
    MACHINE_CMD_SHOT_STOP,
    MACHINE_CMD_COOLDOWN,      /* start; any mode command cancels it */
} machine_cmd_type_t;

typedef struct {
    machine_cmd_type_t type;
    union {
        machine_mode_t mode;
        int            pump_pct;   /* pre-resolution; clamped by the machine */
        struct {
            float    duty;         /* 0.0 .. 1.0 */
            uint32_t seconds;      /* clamped; 0 cancels */
        } manual;
        float          target_g;   /* shot target, in the cup */
    };
} machine_cmd_t;

/* Starts the control and heater tasks pinned to core 0. Call after
 * config_store_init(). */
esp_err_t machine_start(void);
bool machine_get_recipe(recipe_t *out, uint32_t *sequence);

/* Stage a recipe and queue MACHINE_CMD_RECIPE_START for it.
 *
 * A recipe_t is ~2.2 KB, and it used to ride in machine_cmd_t's union. That
 * made EVERY command that size: the eight-deep command queue reserved ~18 KB of
 * internal DRAM at boot for a payload one command in ten carries, and each
 * mode, pump or tare post memcpy'd 2.2 KB to send eight bytes. The recipe
 * travels through a single staging slot instead, so the queue item is back to a
 * type and a scalar.
 *
 * Returns ESP_ERR_INVALID_STATE if a recipe is already staged and not yet
 * consumed -- one start at a time is all the machine can run anyway -- and
 * ESP_ERR_TIMEOUT if the queue is full. */
esp_err_t machine_post_recipe(const recipe_t *r);

/* Guarded copy of current state. Cheap, safe from any task or core. */
void machine_get_snapshot(machine_snapshot_t *out);

/* Queue a command for the control task. Returns ESP_ERR_TIMEOUT if the queue
 * is full, which should not happen at API rates. */
esp_err_t machine_post_command(const machine_cmd_t *cmd);

/* Re-read settings from the config store. Called after a successful PATCH so
 * a new setpoint takes effect without a reboot. */
void machine_config_changed(void);

/* The over-temperature cutoffs currently ARMED.
 *
 * Which limit set is compiled in is a one-line edit that is easy to forget to
 * revert, and the difference between a commissioning set and the production one
 * is invisible from outside until something faults — or fails to. Exposed so it
 * can be read back rather than assumed. */
void machine_get_limits(safety_limits_t *out);

/* Open a pump-flow calibration window, discarding any window already open.
 * Zeroes the accumulators and records the scale reading as the window's start.
 * Bookkeeping only: it commands nothing, so it is legal during a shot — which
 * is what makes a 9 bar fit possible on a machine that cannot free-flow.
 *
 * Not queued, unlike the actuator commands: there is nothing here for
 * ctrl_task to decide, and stop() has to hand its numbers straight back. */
void machine_pump_cal_start(void);

/* Close the window and return what it measured. ESP_ERR_INVALID_STATE when no
 * window was open. The suggestion is NOT saved — the caller PATCHes the config
 * with it after a human has looked at the numbers it came from. */
esp_err_t machine_pump_cal_stop(pump_cal_t *out);

#if CONFIG_PHILCOINO_FAULT_INJECT
/* TESTING ONLY — see CONFIG_PHILCOINO_FAULT_INJECT. Deliberately breaks the
 * control task so the deadman, watchdog and stale paths can be proven. */
typedef enum {
    MACHINE_INJECT_NONE = 0,
    MACHINE_INJECT_STALL,      /* ctrl keeps running but stops stamping the duty */
    MACHINE_INJECT_HANG,       /* ctrl blocks forever — the watchdog must reset us */
    MACHINE_INJECT_READ_FAIL,  /* sensor reads report failure — trips tc_stale */
} machine_inject_t;

void machine_inject(machine_inject_t what);
bool machine_inject_from_str(const char *s, machine_inject_t *out);
#endif

const char *machine_mode_str(machine_mode_t mode);
bool        machine_mode_from_str(const char *s, machine_mode_t *out);

#endif /* PHILCOINO_MACHINE_H */
