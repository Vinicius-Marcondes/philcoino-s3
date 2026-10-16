#include "machine.h"

#include <math.h>      /* NAN — the calibration fit has no answer without strokes */
#include <string.h>

#include "config_store.h"
#include "sdkconfig.h"
#include "esp_log.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "phal.h"
#include "pressure_decode.h"
#include "pressure_ramp.h"
#include "pump_pressure.h"
#include "hx711.h"
#include "safety.h"
#include "scale_filter.h"
#include "shot.h"
#include "cooldown.h"
#include "steam_fill.h"
#include "temp_controller.h"
#include "temp_pid.h"   /* pid_headroom_limit() — the pressure taper reuses it */

/* config.h duplicates the curve enum as plain numbers, because store may not
 * include a machine header. This is the seam where both are visible, so it is
 * where they get checked. */
_Static_assert(PHILCOINO_RAMP_CURVE_MAX == RAMP_CURVE_MAX,
               "config.h curve ceiling has drifted from pressure_ramp.h");
_Static_assert(PHILCOINO_RAMP_CURVE_DEFAULT == RAMP_LINEAR,
               "config.h curve default has drifted from pressure_ramp.h");

static const char *TAG = "machine";

/* Timing — docs/02-firmware.md. The control period is set by the MAX6675's
 * 220 ms worst-case conversion: polling faster returns a stale repeat, which
 * a PID would read as zero derivative. */
#define CTRL_PERIOD_MS      250
#define HEATER_TICK_MS       10
#define HEATER_WINDOW_MS   1000
#define HEATER_MIN_ON_MS     20   /* ~2.4 mains half-cycles; below this a
                                     zero-cross SSR reproduces pulses badly */

/* Pump loop. 100 Hz, matching Gaggiuino's GET_PRESSURE_READ_EVERY of 10 ms —
 * the control law was tuned at that rate and the pressure signal it filters
 * carries 60 Hz stroke ripple. ctrl_task's 250 ms is set by the MAX6675 and is
 * nowhere near fast enough to host this. */
#define PUMP_TICK_MS         10
/* Stroke rate is counted over a longer window than one tick: at 60 strokes/s a
 * 10 ms window sees zero or one, which quantises flow into uselessness.
 * Gaggiuino's REFRESH_FLOW_EVERY, same reasoning. */
#define PUMP_FLOW_REFRESH_MS 50
/* Mains frequency, which is also the maximum stroke rate — the ULKA strokes
 * once per full cycle. */
#define PUMP_MAINS_HZ        60

/* Grams per millilitre, for turning a calibration window's weight gain back
 * into the volume the pump displaced.
 *
 * COLD water, deliberately, however hot the output was: the pump moves cold
 * millilitres and mass is conserved on the way through the boiler, so the
 * scale's grams convert at the density of what went IN. The only way
 * temperature enters is mass that escapes as vapour instead of landing in the
 * jug — which is why a 0 bar run through the steam wand has to be done on a
 * cold boiler, and why that is a real constraint rather than fussiness. */
#define WATER_G_PER_ML       0.998f

/* Overpressure taper. Duty is eased linearly to zero over this band below the
 * armed ceiling, so the pump backs off before the interlock has to latch.
 * Two bar puts the taper's start at 10 with the production ceiling, which is
 * also why config clamps any target to 10 — a target inside the taper would
 * mean fighting the limiter all shot. */
#define PUMP_PRESSURE_BAND_BAR 2.0f

/* The heater task refuses to act on a duty older than this. Four control
 * periods: long enough that a single missed tick is not a fault, short enough
 * that a dead control task cannot leave the element on. */
#define HEATER_DEADMAN_MS  1000
/* Same contract for the pump. Note this stacks with the dimmer driver's own
 * 1 s deadman: that one catches PUMP_TASK dying, this one catches CTRL_TASK
 * dying while pump_task keeps running. Neither covers the other. */
#define PUMP_DEADMAN_MS    1000

/* Open-loop manual duty is a deliberate hole in the control loop, so it is
 * fenced: it expires on its own, and it cannot be asked for a long run. */
#define MANUAL_MAX_SECONDS  300u

/* After a cooldown stops, how long to keep watching for the lowest reading.
 * That minimum is the whole measurement cooldown_lead_s is tuned from — the
 * stop law lives in cooldown.h, and the coast it predicts is only visible
 * after the pump has stopped. 30 s comfortably outlasts the probe's lag. */
#define COOLDOWN_WATCH_MS    30000u

/* A boiler that has been steaming stays hot for minutes after the mode ends,
 * and the relaxed ceiling has to outlive the mode or EVERY exit from steam
 * latches overtemp_brew on the first tick — including simply switching off.
 *
 * So the relaxed ceiling is held until the boiler has genuinely come down,
 * 5 C below the brew cutoff. This does not weaken the protection it looks like
 * it weakens: the idle brew ceiling exists to catch an SSR stuck closed, and
 * with the heater commanded off a stuck SSR pushes temperature UP into the
 * 140 C steam ceiling — on the faster-responding probe — while a boiler merely
 * recovering from steam only ever falls. */
#define HOT_LATCH_CLEAR_C  (SAFETY_BREW_MAX_BREW_C - 5.0f)

#define CTRL_CORE             0
/* The scale lives on the OTHER core. Its HX711 read sits in a critical
 * section, and portENTER_CRITICAL() disables interrupts on the calling core
 * only — so keeping it off core 0 means it can never delay the zero-cross
 * ISR. At 10 SPS the read is ~0.55 ms/s, so this is cheap insurance rather
 * than a necessity, but it removes the interaction instead of bounding it. */
#define SCALE_CORE            1
#define SCALE_PRIO            3
/* HX711 at 10 SPS: poll faster than that so no conversion waits long, but not
 * so fast that we spin. */
#define SCALE_POLL_MS        20
#define CTRL_PRIO            10
#define HEATER_PRIO           9
/* Same priority as the heater: both are actuator tasks driven by ctrl_task,
 * and neither should be able to starve the other. */
#define PUMP_PRIO             9
#define CMD_QUEUE_LEN         8

static portMUX_TYPE       s_lock = portMUX_INITIALIZER_UNLOCKED;
static machine_snapshot_t s_snap;
static recipe_t s_execution;
/* Seqlock over s_execution. Even means settled, odd means ctrl_task is mid-copy.
 *
 * The obvious guard was s_lock, and it was wrong for the same reason line ~1328
 * computes fpc before taking it: the zero-cross ISR contends for that spinlock,
 * and holding it across a ~560-word copy makes the ISR spin on the other core.
 * The reader is an HTTP GET that chart.ts fires on the SHOT START EDGE, so it
 * lands exactly while the pump is ramping. A seqlock takes the copy out of the
 * critical section entirely: the writer brackets it with two one-line sections
 * and the reader takes no lock at all.
 *
 * ctrl_task itself already reads s_execution unlocked on every tick through
 * shot->recipe; the cross-core read was always the only hazard here. */
static volatile uint32_t s_recipe_gen;
/* The single staging slot machine_post_recipe() fills, drained by apply_command.
 * See machine.h for why the recipe does not ride in the command union. */
static recipe_t s_staged;
static bool s_staged_full;
static bool s_has_recipe;
static uint32_t s_shot_sequence;
static float s_prepared_brew_c;
static float s_volume_ml;
static bool s_recipe_sensor_lost; /* latched by the fast pump task until the next start */
bool machine_get_recipe(recipe_t *out, uint32_t *sequence) {
    /* Called from the HTTP task only, which is what makes the yield legal. The
     * write window is a single copy once per shot start, so the first attempt
     * wins in all but the one case that matters -- chart.ts fetches this ON the
     * start edge -- and that case waits a tick rather than reporting the recipe
     * missing. s_recipe_gen is volatile and the writer's critical sections are
     * full barriers, so the two reads of it cannot be folded into one. */
    for (int attempt = 0; attempt < 6; attempt++) {
        if (attempt) vTaskDelay(1);
        uint32_t before = s_recipe_gen;
        if (before & 1u) continue;          /* mid-write */
        /* The bracketing barriers are the other half of the seqlock. Volatile
         * orders the two generation reads against each other but not against
         * these plain ones, so without them the compiler is free to hoist the
         * copy outside the window it is being checked against. */
        __asm__ volatile("" ::: "memory");
        bool present = s_has_recipe;
        if (present) *out = s_execution;
        *sequence = s_shot_sequence;
        __asm__ volatile("" ::: "memory");
        if (s_recipe_gen == before) return present;
    }
    /* Unreachable in practice, and 0 is a real sequence number, so do not invent
     * one: take the word under the lock, which is what the lock is cheap for. */
    portENTER_CRITICAL(&s_lock);
    *sequence = s_shot_sequence;
    portEXIT_CRITICAL(&s_lock);
    return false;
}

esp_err_t machine_post_recipe(const recipe_t *r) {
    portENTER_CRITICAL(&s_lock);
    bool taken = s_staged_full;
    if (!taken) s_staged_full = true;
    portEXIT_CRITICAL(&s_lock);
    if (taken) return ESP_ERR_INVALID_STATE;

    /* The claim above is what makes this copy safe outside the lock: no second
     * poster can be here, and ctrl_task does not read the slot until the command
     * it is about to queue arrives. */
    s_staged = *r;

    const machine_cmd_t cmd = { .type = MACHINE_CMD_RECIPE_START };
    esp_err_t err = machine_post_command(&cmd);
    if (err != ESP_OK) {
        portENTER_CRITICAL(&s_lock);
        s_staged_full = false;              /* nothing will drain it */
        portEXIT_CRITICAL(&s_lock);
    }
    return err;
}
static float              s_heater_duty;      /* written by ctrl, read by heater */
/* Stamped every time s_heater_duty is written. The heater task treats a stale
 * stamp as proof the control task is gone and forces the element off. This is
 * a deadman, not an interlock: interlocks live in ctrl_task and die with it. */
static uint32_t           s_heater_duty_ms;
/* Published by ctrl_task, consumed by pump_task — the pump's exact analogue of
 * s_heater_duty. The calibration and window fields ride along rather than
 * pump_task reading s_cfg, because s_cfg is ctrl_task's and copying a whole
 * config struct out of a 100 Hz loop would be both racy and wasteful. */
typedef struct {
    uint8_t pct;            /* already resolved; applied when target_bar == 0 */
    uint8_t min_pct;
    uint8_t cap_pct;
    bool recipe_control, flow_control;
    float   target_bar;     /* 0 == open loop, the off sentinel               */
    float   flow_mls;       /* 0 == unrestricted; caps the loop's stroke rate  */
    float   offset_mv;
    float   scale_mv_bar;
    float   offset_bar;     /* applied after pressure conversion and filtering */
    float   flow_at_zero;
} pump_cmd_t;

static pump_cmd_t         s_pump_cmd;
static uint32_t           s_pump_cmd_ms;    /* deadman stamp */

/* Published by pump_task, consumed by ctrl_task for telemetry and safety. */
static bool               s_pressure_ok;
/* Debounced: true only after PRESSURE_LOST_TICKS implausible samples in a row.
 * s_pressure_ok is per sample and goes false on a single stroke-ripple trough;
 * this is what a recipe shot is allowed to end on. See pressure_decode.h. */
static bool               s_pressure_lost;
static int                s_pressure_mv;
static float              s_pressure_bar;   /* smoothed, pressure offset applied */
static float              s_pump_flow_mls;  /* modelled from stroke count */
static uint8_t            s_pump_applied_pct;

/* ---- the pump-flow calibration window ------------------------------------
 *
 * Accumulated by pump_task, ZEROED when a window opens rather than kept
 * monotonic since boot. A window then needs no differences, has no wrap to
 * reason about, and cannot lose millilitres to float precision behind a large
 * running total. Only one window exists at a time, which is the whole design.
 *
 * f0 is the flow_at_zero the modelled millilitres were built with. Recorded
 * because the fit is only valid against the model that produced them — see
 * model_changed, whose likeliest cause is the operator saving a suggestion
 * while a second window is still open. */
typedef struct {
    bool     open;
    uint32_t started_ms;
    float    w0_g;
    float    f0;
    uint32_t strokes;
    float    ml;             /* modelled millilitres over the window */
    float    bar_clicks;     /* sum of pressure x clicks, for the mean */
    bool     model_changed;
} cal_state_t;

static cal_state_t        s_cal;

static QueueHandle_t      s_cmds;
static philcoino_config_t s_cfg;
static temp_controller_t *s_ctrl;
static safety_state_t     s_safety;
/* Swap to SAFETY_LIMITS_TEST while commissioning, so every cutoff can be
 * proven on a barely-warm boiler rather than by overheating one.
 *
 * Production. The 115 C characterisation ran under
 * SAFETY_LIMITS_STEAM_COMMISSION (125 C backstop) and measured +1.5 C overshoot
 * at a 105 C setpoint and +3.25 C at 115 C — growing faster than linearly, so a
 * 130 C setpoint is expected to peak somewhere between 136 and 140.
 *
 * That is deliberately being tested rather than assumed, and it is safe to do:
 * the worst outcome is overtemp_steam latching at 140, which cuts the heater
 * and is recoverable. The thermal fuse and mechanical thermostat sit behind it
 * either way. */
static const safety_limits_t s_limits = SAFETY_LIMITS_DEFAULT;
static volatile bool      s_cfg_dirty;
static float              s_manual_duty;
static uint32_t           s_manual_until_ms;

/* Cooldown progress, kept file-static alongside the manual-duty state above for
 * the same reason: it is owned by ctrl_task but seeded when a command lands. */
static cooldown_t         s_cool;
/* The mode the cooldown was started from. Only brew and steam hand over to
 * brew on landing; from idle it returns to idle rather than leaving the heater
 * holding a boiler nobody asked to heat. */
static machine_mode_t     s_cool_from_mode;
/* The post-stop watch: lowest reading until s_cool_watch_until_ms, then one log
 * line. 0 means not watching. */
static uint32_t           s_cool_watch_until_ms;
static float              s_cool_watch_min_c;
static float              s_cool_watch_pred_c;

/* hot_latch has to be seeded from a reading, and the first PLAUSIBLE one rather
 * than the first one — see the seeding block in ctrl_task. File-static because
 * MACHINE_CMD_CLEAR_FAULT re-arms it from apply_command(). */
static bool               s_hot_seed_pending = true;
/* Whether the heater was commanded OFF when the current fault latched. Gates the
 * re-seed on clear — see MACHINE_CMD_CLEAR_FAULT. */
static bool               s_fault_heater_off;

#if CONFIG_PHILCOINO_FAULT_INJECT
static volatile machine_inject_t s_inject = MACHINE_INJECT_NONE;

void machine_inject(machine_inject_t what) { s_inject = what; }

bool machine_inject_from_str(const char *str, machine_inject_t *out)
{
    if (str == NULL) return false;
    if (strcmp(str, "none")      == 0) { *out = MACHINE_INJECT_NONE;      return true; }
    if (strcmp(str, "stall")     == 0) { *out = MACHINE_INJECT_STALL;     return true; }
    if (strcmp(str, "hang")      == 0) { *out = MACHINE_INJECT_HANG;      return true; }
    if (strcmp(str, "read_fail") == 0) { *out = MACHINE_INJECT_READ_FAIL; return true; }
    return false;
}
#endif

const char *machine_mode_str(machine_mode_t mode)
{
    switch (mode) {
        case MACHINE_MODE_IDLE:  return "idle";
        case MACHINE_MODE_BREW:  return "brew";
        case MACHINE_MODE_STEAM: return "steam";
        case MACHINE_MODE_COOLDOWN: return "cooldown";
        case MACHINE_MODE_MANUAL: return "manual";
        case MACHINE_MODE_FAULT: return "fault";
        default:                 return "idle";
    }
}

bool machine_mode_from_str(const char *s, machine_mode_t *out)
{
    if (s == NULL) {
        return false;
    }
    if (strcmp(s, "idle") == 0)  { *out = MACHINE_MODE_IDLE;  return true; }
    if (strcmp(s, "brew") == 0)  { *out = MACHINE_MODE_BREW;  return true; }
    if (strcmp(s, "steam") == 0) { *out = MACHINE_MODE_STEAM; return true; }
    /* "fault", "manual" and "cooldown" are deliberately not settable here.
     * Manual and cooldown each have their own endpoint — cooldown runs the pump
     * and must be asked for explicitly, not arrived at by a mode change — and a
     * fault must be cleared rather than mode-switched away from. */
    return false;
}

void machine_get_snapshot(machine_snapshot_t *out)
{
    portENTER_CRITICAL(&s_lock);
    *out = s_snap;
    portEXIT_CRITICAL(&s_lock);
}

esp_err_t machine_post_command(const machine_cmd_t *cmd)
{
    if (xQueueSend(s_cmds, cmd, pdMS_TO_TICKS(100)) != pdTRUE) {
        return ESP_ERR_TIMEOUT;
    }
    return ESP_OK;
}

void machine_config_changed(void)
{
    s_cfg_dirty = true;
}

void machine_get_limits(safety_limits_t *out)
{
    *out = s_limits;
}

/* Turn the window's raw accumulators into the answer. Pure — no lock held, and
 * no reads of anything mutable — so the spinlock covers only the struct copy.
 *
 * The caller owns `open`: a window that has just been closed still reports
 * everything it measured. */
static void cal_result(const cal_state_t *c, uint32_t now_ms, float weight_g,
                       pump_cal_t *out)
{
    out->seconds       = (float)(now_ms - c->started_ms) / 1000.0f;
    out->strokes       = c->strokes;
    out->ml_modelled   = c->ml;
    out->g_measured    = weight_g - c->w0_g;
    out->mean_bar      = (c->strokes > 0) ? c->bar_clicks / (float)c->strokes : 0.0f;
    out->model_changed = c->model_changed;

    /* A window whose model moved under it holds millilitres from two different
     * models, and no single flow_at_zero explains the mixture. NaN, and the
     * flag says which of the two reasons it is. */
    if (c->model_changed || !(c->f0 > 0.0f)) {
        out->suggest = NAN;
        return;
    }

    pump_model_t m;
    pump_model_init(&m, PUMP_MAINS_HZ, c->f0);
    out->suggest = pump_fit_flow_at_zero(&m, c->strokes, c->ml,
                                         out->g_measured / WATER_G_PER_ML);
}

/* The live window, for telemetry. All zeroes and open == false when none is
 * running, which is nearly always. */
static void cal_read(pump_cal_t *out, uint32_t now_ms, float weight_g)
{
    cal_state_t c;
    portENTER_CRITICAL(&s_lock);
    c = s_cal;
    portEXIT_CRITICAL(&s_lock);

    *out = (pump_cal_t){ .suggest = NAN };
    if (!c.open) {
        return;
    }
    out->open = true;
    cal_result(&c, now_ms, weight_g, out);
}

void machine_pump_cal_start(void)
{
    const uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000);

    portENTER_CRITICAL(&s_lock);
    /* s_pump_cmd.flow_at_zero rather than s_cfg: it is the value pump_task is
     * actually modelling with this instant, and ctrl_task may not have pushed a
     * fresh config down yet. */
    s_cal = (cal_state_t){
        .open       = true,
        .started_ms = now_ms,
        .w0_g       = s_snap.weight_g,
        .f0         = s_pump_cmd.flow_at_zero,
    };
    const float w0 = s_cal.w0_g;
    const float f0 = s_cal.f0;
    portEXIT_CRITICAL(&s_lock);

    ESP_LOGI(TAG, "pump calibration window open: scale at %.2f g, F0 %.4f",
             (double)w0, (double)f0);
}

esp_err_t machine_pump_cal_stop(pump_cal_t *out)
{
    const uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000);

    cal_state_t c;
    float       weight;
    portENTER_CRITICAL(&s_lock);
    c          = s_cal;
    weight     = s_snap.weight_g;
    s_cal.open = false;          /* closed in the same section it is read in,
                                    so no stroke can land between the two */
    portEXIT_CRITICAL(&s_lock);

    if (!c.open) {
        return ESP_ERR_INVALID_STATE;
    }

    *out = (pump_cal_t){ .suggest = NAN };
    cal_result(&c, now_ms, weight, out);

    ESP_LOGI(TAG, "pump calibration: %.1f s, %u strokes, %.2f ml modelled, "
                  "%.2f g measured, %.2f bar mean -> F0 %.4f",
             (double)out->seconds, (unsigned)out->strokes,
             (double)out->ml_modelled, (double)out->g_measured,
             (double)out->mean_bar, (double)out->suggest);
    return ESP_OK;
}

static float active_setpoint(machine_mode_t mode, const philcoino_config_t *cfg)
{
    switch (mode) {
        case MACHINE_MODE_BREW:  return s_prepared_brew_c > 0 ? s_prepared_brew_c : cfg->brew_setpoint_c;
        case MACHINE_MODE_STEAM: return cfg->steam_setpoint_c;
        default:                 return 0.0f;
    }
}

static void apply_command(const machine_cmd_t *cmd, machine_mode_t *mode,
                          uint8_t *pump_pct, const char **fault,
                          shot_state_t *shot, uint32_t now_ms, float weight_g,
                          float brew_c)
{
    switch (cmd->type) {
        case MACHINE_CMD_SET_MODE:
            if (*mode == MACHINE_MODE_FAULT) {
                break;              /* a latched fault must be cleared explicitly */
            }
            if (*mode != cmd->mode) {
                /* Leaving brew ends any shot. A shot outliving the mode that
                 * justifies it would keep the pump running with the boiler no
                 * longer being held at temperature. */
                shot_abort(shot, SHOT_END_STOPPED, now_ms);
                *mode = cmd->mode;
                s_prepared_brew_c = 0;
                /* Integral state from brew must not carry into steam. */
                s_ctrl->api->reset(s_ctrl);
                /* Zero the pump on EVERY mode change, not just into idle. A
                 * manual pump percentage set in brew used to survive the switch
                 * into steam and keep pushing water through a boiler that was
                 * being driven to steam temperature. */
                *pump_pct = 0;
                ESP_LOGI(TAG, "mode -> %s", machine_mode_str(*mode));
            }
            break;

        case MACHINE_CMD_SET_PUMP:
            if (*mode == MACHINE_MODE_FAULT) {
                break;
            }
            /* The shot owns the pump while it runs — docs/03-api.md. Ignored
             * here rather than rejected at the API, so a request that races the
             * end of a shot cannot land between the two checks. */
            if (shot_active(shot)) {
                ESP_LOGW(TAG, "pump command ignored: shot in progress");
                break;
            }
            /* Cooldown owns the pump for the same reason a shot does — it is
             * re-asserted every tick, so accepting the command here would only
             * look like it worked. */
            if (*mode == MACHINE_MODE_COOLDOWN) {
                ESP_LOGW(TAG, "pump command ignored: cooling down");
                break;
            }
            /* And steam owns it too, once the water fill is enabled — the dose
             * cycle re-asserts every tick, so a manual percentage would be
             * overwritten within 250 ms and only look like it worked. With the
             * feature off (the default) manual pumping in steam still works,
             * which is what commissioning the thresholds needs. */
            if (*mode == MACHINE_MODE_STEAM && s_cfg.steam_fill_pct > 0) {
                ESP_LOGW(TAG, "pump command ignored: steam water fill owns the pump");
                break;
            }
            *pump_pct = config_resolve_pump_pct(&s_cfg, cmd->pump_pct);
            break;

        case MACHINE_CMD_COOLDOWN:
            if (*mode == MACHINE_MODE_FAULT || *mode == MACHINE_MODE_COOLDOWN) {
                break;
            }
            shot_abort(shot, SHOT_END_STOPPED, now_ms);
            s_ctrl->api->reset(s_ctrl);
            s_cool_from_mode = *mode;
            *mode = MACHINE_MODE_COOLDOWN;
            cooldown_begin(&s_cool, brew_c, now_ms);
            s_cool_watch_until_ms = 0;
            ESP_LOGI(TAG, "cooldown from %.2f C, target %.2f C, lead %.1f s",
                     (double)brew_c, (double)s_cfg.brew_setpoint_c,
                     (double)s_cfg.cooldown_lead_s);
            break;

        case MACHINE_CMD_PREPARE:
            if (*mode == MACHINE_MODE_BREW && !shot_active(shot))
                s_prepared_brew_c = cmd->target_g;
            break;
        case MACHINE_CMD_RECIPE_START:
        case MACHINE_CMD_SHOT_START: {
            const bool is_recipe = cmd->type == MACHINE_CMD_RECIPE_START;
            /* Drain the staging slot BEFORE any of the rejections below. Every
             * path out of this case has to release it: a start refused with the
             * slot still claimed would turn every later recipe into a silent
             * ESP_ERR_INVALID_STATE with nothing to say why. */
            bool staged_ok = false;
            if (is_recipe) {
                staged_ok = recipe_valid(&s_staged);
                portENTER_CRITICAL(&s_lock);
                s_staged_full = false;
                portEXIT_CRITICAL(&s_lock);
            }
            if (*mode != MACHINE_MODE_BREW) {
                break;              /* the API rejects this; belt and braces */
            }
            if (shot_active(shot)) {
                break;              /* already running — starting again would
                                       move the zero mid-pour */
            }
            if (is_recipe && (!staged_ok || !s_pressure_ok || !phal_scale_present())) break;
            if (is_recipe) {
                /* Seqlock write. The copy itself is outside the lock; see
                 * s_recipe_gen for why it may not be inside it. */
                portENTER_CRITICAL(&s_lock);
                s_recipe_gen++;                 /* odd — mid-write */
                portEXIT_CRITICAL(&s_lock);
                s_execution = s_staged;
                portENTER_CRITICAL(&s_lock);
                s_recipe_gen++;                 /* even — settled */
            } else {
                portENTER_CRITICAL(&s_lock);
            }
            s_has_recipe = is_recipe;
            s_shot_sequence++;
            s_recipe_sensor_lost = false;
            s_volume_ml = 0; /* bound float precision to one shot, not months of uptime */
            portEXIT_CRITICAL(&s_lock);
            if (s_has_recipe) s_prepared_brew_c = s_execution.brew_c;
            else s_prepared_brew_c = 0;
            shot_begin(shot, now_ms, weight_g,
                       s_has_recipe ? s_execution.target_g : cmd->target_g,
                       brew_c, active_setpoint(*mode, &s_cfg));
            if (s_has_recipe) shot->recipe = &s_execution;
            ESP_LOGI(TAG, "shot start: target %.1f g, cut at %.1f g, brew %.2f C%s",
                     (double)shot->target_g,
                     (double)shot_stop_at_g(shot, &s_cfg),
                     (double)brew_c, shot->temp_ok ? "" : "  (OFF TEMPERATURE)");
            break;
        }

        case MACHINE_CMD_SHOT_STOP:
            if (shot_active(shot)) {
                shot_abort(shot, SHOT_END_STOPPED, now_ms);
                *pump_pct = 0;
                /* The ending is logged and published by ctrl_task's edge
                 * detector, which has the clock and the fresh weight. */
                ESP_LOGI(TAG, "shot stop requested at %.2f g",
                         (double)shot_net_g(shot, weight_g));
            }
            break;

        case MACHINE_CMD_CLEAR_FAULT:
            if (*mode == MACHINE_MODE_FAULT) {
                /* If the condition is still present the next sensor read
                 * re-latches immediately, which is the correct behaviour —
                 * the operator learns the fault is real rather than stale. */
                *mode  = MACHINE_MODE_IDLE;
                *fault = NULL;
                /* Drop the stale baseline too, or the jump check compares
                 * against a reading from before the fault and re-trips. */
                safety_reset(&s_safety);
                /* And re-seed the hot ceiling, so a clear behaves like a boot
                 * here too. Without it a fault latched by a hot boiler could
                 * never be cleared: hot_latch is only ever SET by steam,
                 * cooldown or the seed, so after the clear the boiler was
                 * judged against the 100 C idle ceiling again and re-latched
                 * 500 ms later, forever.
                 *
                 * ONLY when the heater was off as the fault latched. The boot
                 * argument — a hot reading with the heater off is residual heat
                 * — holds for exactly that case and no other. Unconditionally,
                 * a brew PID overshoot or a stuck SSR to 101 C would latch
                 * overtemp_brew, the clear would read ~100 C, seed the 140 C
                 * ceiling, and the operator selecting brew again would be
                 * heating with the brew interlock 40 C looser than before the
                 * fault. A fault latched while heating keeps the 100 C ceiling
                 * through the clear, as it always did. */
                if (s_fault_heater_off) {
                    s_hot_seed_pending = true;
                }
                *pump_pct = 0;
                s_ctrl->api->reset(s_ctrl);
                ESP_LOGI(TAG, "fault cleared");
            }
            break;

        case MACHINE_CMD_TARE:
            phal_scale_tare();
            break;

        case MACHINE_CMD_MANUAL_DUTY:
            if (*mode == MACHINE_MODE_FAULT) {
                break;
            }
            if (cmd->manual.seconds == 0 || cmd->manual.duty <= 0.0f) {
                if (*mode == MACHINE_MODE_MANUAL) {
                    *mode = MACHINE_MODE_IDLE;
                    ESP_LOGI(TAG, "manual duty cancelled");
                }
                break;
            }
            /* The API only allows this from idle, so a shot cannot normally be
             * running. Abort it anyway rather than leaving two things fighting
             * over the pump every tick. */
            shot_abort(shot, SHOT_END_STOPPED, now_ms);
            s_manual_duty = cmd->manual.duty > 1.0f ? 1.0f : cmd->manual.duty;
            s_manual_until_ms = (uint32_t)(esp_timer_get_time() / 1000)
                              + (cmd->manual.seconds > MANUAL_MAX_SECONDS
                                     ? MANUAL_MAX_SECONDS : cmd->manual.seconds) * 1000u;
            *mode = MACHINE_MODE_MANUAL;
            *pump_pct = 0;
            ESP_LOGW(TAG, "MANUAL duty %.2f for %us — open loop, interlocks still active",
                     (double)s_manual_duty, (unsigned)cmd->manual.seconds);
            break;
    }
}

/* Core 0. Reads sensors, ticks the controller, drives the pump, publishes
 * the snapshot. The only place actuators are commanded. */
static void ctrl_task(void *arg)
{
    (void)arg;

    machine_mode_t mode      = MACHINE_MODE_IDLE;
    uint8_t        pump_pct  = 0;
    float          last_weight = 0.0f;
    float          duty      = 0.0f;   /* persists: safety inspects last pass's value */
    int64_t        last_us   = esp_timer_get_time();
    /* Persist across iterations so a command arriving at the top of the loop
     * can be judged against the last known temperature — 250 ms stale, which is
     * fine for an advisory flag and avoids reordering the sensor read. */
    float          brew_c    = 0.0f, steam_c = 0.0f;

    /* temp_ok starts true so telemetry does not report "off temperature"
     * before any shot has ever been pulled. */
    /* See HOT_LATCH_CLEAR_C. Outlives the mode that set it, and is seeded from
     * the first plausible reading so a reboot with a hot boiler does not fault
     * — see s_hot_seed_pending. */
    bool           hot_latch     = false;
    bool           first_tick    = true;
    /* Set by a cooldown landing: re-arm the brew ceiling at the brew setpoint
     * instead of waiting for HOT_LATCH_CLEAR_C. See the cooldown block. */
    bool           hot_rearm_at_setpoint = false;

    /* Steam water fill. Local to this task, like the shot: nothing outside it
     * may advance a dose. */
    steam_fill_t   fill;
    steam_fill_reset(&fill);

    shot_state_t   shot          = { .phase = SHOT_IDLE, .temp_ok = true };
    const char    *shot_last_end = "none";
    /* Endings arrive from three places — shot_update(), the fault path, and
     * apply_command() for an operator stop. Only this edge detector reports
     * them, so none can be missed and none reported twice. */
    shot_end_t     shot_reported = SHOT_END_NONE;

    /* Where the current phase's pressure ramp starts from, and the phase it was
     * captured for. Held here rather than in shot_state_t: it is a control-loop
     * detail, and shot.c is the pure logic the host tests pin. */
    shot_phase_t   ramp_phase     = SHOT_IDLE;
    float          ramp_start_bar = 0.0f;
    /* Latched: survives the condition clearing, so it must persist across
     * iterations rather than being recomputed each pass. Cleared only by
     * MACHINE_CMD_CLEAR_FAULT. */
    const char    *fault     = NULL;

    /* Both core-0 tasks subscribe: if either hangs, the board resets, and a
     * reset drives GPIO21 low. A hung control task with a live heater is the
     * failure this exists to bound. */
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));

    TickType_t wake = xTaskGetTickCount();

    for (;;) {
        esp_task_wdt_reset();

        const uint32_t cmd_now_ms = (uint32_t)(esp_timer_get_time() / 1000);

        static machine_cmd_t cmd; /* bounded recipe payload must not occupy task stack */
        while (xQueueReceive(s_cmds, &cmd, 0) == pdTRUE) {
            apply_command(&cmd, &mode, &pump_pct, &fault, &shot,
                          cmd_now_ms, last_weight, brew_c);
        }

        if (s_cfg_dirty) {
            s_cfg_dirty = false;
            config_store_get(&s_cfg);
        }

        const int64_t now = esp_timer_get_time();
        const float   dt  = (float)(now - last_us) / 1e6f;
        last_us = now;

        float brew_raw = 0.0f, steam_raw = 0.0f;
        bool  brew_fault = false, steam_fault = false;
        esp_err_t rerr = phal_read_temps(&brew_raw, &steam_raw, &brew_fault, &steam_fault);
#if CONFIG_PHILCOINO_FAULT_INJECT
        if (s_inject == MACHINE_INJECT_READ_FAIL) {
            /* Pretend the transaction failed but the probes are fine, which is
             * the only way to reach tc_stale: a real dead module reads 0xFFFF
             * and trips tc_open first. */
            rerr = ESP_FAIL;
            brew_fault = steam_fault = false;
        }
#endif

        /* Offsets are applied here, once, so a single corrected number
         * circulates through the controller, telemetry and the app. */
        brew_c  = brew_raw  - s_cfg.brew_offset_c;
        steam_c = steam_raw - s_cfg.steam_offset_c;

        float weight = last_weight;
        phal_read_weight(&weight);
        const float flow = (dt > 0.0f) ? (weight - last_weight) / dt : 0.0f;
        last_weight = weight;

        /* Pressure is sampled and filtered by pump_task at 100 Hz; ctrl_task
         * only reads what it published. Two readers of one ADC would be a
         * race, and a 4 Hz sample of a 60 Hz-rippled signal would alias. */
        portENTER_CRITICAL(&s_lock);
        const bool  pressure_ok  = s_pressure_ok;
        const bool  pressure_lost = s_pressure_lost;
        const bool recipe_sensor_lost = s_recipe_sensor_lost;
        const int   pressure_mv  = s_pressure_mv;
        const float pressure_bar = s_pressure_bar;
        const float pump_flow    = s_pump_flow_mls;
        /* Drained, not just read: this is a peak-hold accumulated by pump_task
         * since the last drain, so leaving it would latch the highest duty of
         * the whole shot on screen forever. */
        const uint8_t applied_pct = s_pump_applied_pct;
        s_pump_applied_pct        = 0;
        portEXIT_CRITICAL(&s_lock);

        /* The relaxed ceiling follows the BOILER, not the mode — a hot boiler
         * is hot whichever mode the operator has selected.
         *
         * Seed it from a reading, because a reboot has no idea what the
         * machine was doing a moment ago. Power-cycling (or reflashing) a
         * machine that has just been steaming used to latch overtemp_brew on
         * the first tick: the boiler was at 107 C, hot_latch started false, and
         * idle applies the 100 C ceiling.
         *
         * The first PLAUSIBLE reading, not the first reading. This seeded from
         * tick one, and then 8490077 established that tick one is very often a
         * clean 0.00 C — the MAX6675 has not finished its first conversion. A
         * 0.00 seed left the latch off, tick two read the real 115 C against
         * the 100 C ceiling, and the hot-boot fault came back. Each fix was
         * right alone; together they undid the earlier one, and because clear
         * did not re-seed, the fault could never be dismissed either.
         *
         * Granting the relaxed ceiling here does not hide a stuck SSR. The
         * heater is commanded off in idle, so a stuck SSR drives temperature UP
         * into the 140 C steam ceiling — on the faster probe — while a boiler
         * merely recovering from steam only falls, and clears the latch below.
         * The same holds after a fault clear, which re-arms this seed. */
        if (s_hot_seed_pending && rerr == ESP_OK && !brew_fault &&
            brew_c > SAFETY_IMPLAUSIBLE_MIN_C && brew_c <= SAFETY_IMPLAUSIBLE_MAX_C) {
            s_hot_seed_pending = false;
            if (brew_c >= HOT_LATCH_CLEAR_C && !hot_latch) {
                hot_latch = true;
                ESP_LOGW(TAG, "hot boiler at %.2f C — relaxed ceiling "
                              "until it drops under %.0f C",
                         (double)brew_c, (double)HOT_LATCH_CLEAR_C);
            }
        }
        if (first_tick) {
            first_tick = false;
            /* The first reading, always, not only when it is interesting. The
             * cold-boot tc_implausible fault was diagnosed blind because
             * nothing recorded what the probes actually said on tick one — and
             * safety.c now discards that sample, so a bad one leaves no trace
             * at all unless it is logged here. max6675.c logs the raw word when
             * framing fails; between the two, tick one is fully diagnosable. */
            ESP_LOGI(TAG, "first reading: brew=%.2f steam=%.2f  "
                          "(raw %.2f/%.2f, open %d/%d, read %s)",
                     (double)brew_c, (double)steam_c,
                     (double)brew_raw, (double)steam_raw,
                     (int)brew_fault, (int)steam_fault,
                     (rerr == ESP_OK) ? "ok" : esp_err_to_name(rerr));
        }

        if (mode == MACHINE_MODE_STEAM || mode == MACHINE_MODE_COOLDOWN) {
            hot_latch = true;
        } else if (hot_latch &&
                   (brew_c < HOT_LATCH_CLEAR_C ||
                    (hot_rearm_at_setpoint && brew_c <= s_cfg.brew_setpoint_c))) {
            hot_latch = false;
            ESP_LOGI(TAG, "boiler back under %.1f C — brew ceiling re-armed",
                     (double)(brew_c < HOT_LATCH_CLEAR_C ? HOT_LATCH_CLEAR_C
                                                         : s_cfg.brew_setpoint_c));
        }
        if (!hot_latch || mode == MACHINE_MODE_STEAM || mode == MACHINE_MODE_FAULT) {
            /* Spent, or overtaken: steam heats past it again, and a fault must
             * not carry a cooldown's early re-arm through the clear. */
            hot_rearm_at_setpoint = false;
        }

        /* safety.c decides; we latch. Faults LATCH deliberately: once set, the
         * code stays until cleared explicitly, even if the condition goes away.
         * An interlock that self-clears oscillates and hides the real problem.
         *
         * Because safety_check() reports on every call while a condition
         * persists, clearing a fault that is still present re-latches on the
         * very next tick — which is what we want. */
        if (fault == NULL) {
            const safety_input_t sin = {
                .brew_c     = brew_c,
                .steam_c    = steam_c,
                .brew_open  = brew_fault,
                .steam_open = steam_fault,
                .read_ok    = (rerr == ESP_OK),
                .zc_lost    = phal_pump_zc_lost(),
                .pumping    = (pump_pct > 0),
                /* Two different questions that used to share one field.
                 * boiler_hot selects the relaxed brew ceiling and outlives the
                 * mode; steam_mode drives only the forgotten-steam dwell, so
                 * cooling down must not advance that clock. */
                .boiler_hot = hot_latch,
                .steam_mode = (mode == MACHINE_MODE_STEAM),
                /* The duty we have BEEN applying, not the one about to be
                 * computed — runaway asks "has the heat we already commanded
                 * shown up at the probe?", which is a question about the past. */
                .heating    = (duty > 0.0f),
                .duty       = duty,
                .pressure_ok  = pressure_ok,
                .pressure_bar = pressure_bar,
                .now_ms     = (uint32_t)(now / 1000),
            };
            fault = safety_check(&s_safety, &sin, &s_limits);
            if (fault != NULL) {
                /* Before mode is overwritten: was anything asking for heat? */
                s_fault_heater_off = mode != MACHINE_MODE_BREW &&
                                     mode != MACHINE_MODE_STEAM &&
                                     mode != MACHINE_MODE_MANUAL &&
                                     duty <= 0.0f;
                mode = MACHINE_MODE_FAULT;
                ESP_LOGE(TAG, "FAULT: %s  (brew=%.2f steam=%.2f duty=%.2f)",
                         fault, brew_c, steam_c, duty);
            }
        }

        /* The shot drives the pump, so it must be resolved before the PID runs
         * — pump_pct feeds the cold-water feedforward term. */
        const uint32_t now_ms = (uint32_t)(now / 1000);
        /* Pressure target for whichever phase the shot is in. 0 everywhere
         * else, and 0 is the off sentinel — so manual pumping, cooldown and
         * idle all stay open-loop, which is what they should be.
         *
         * The phase is read straight off shot_state_t rather than being
         * returned from shot_update(), so the shot module needs no change at
         * all to gain pressure profiling. */
        if (mode != MACHINE_MODE_BREW) s_prepared_brew_c = 0;
        float target_bar = 0.0f;
        bool recipe_control = false, flow_control = false;
        float flow_mls   = 0.0f;
        if (shot_active(&shot)) {
            if (mode == MACHINE_MODE_FAULT) {
                shot_abort(&shot, SHOT_END_FAULT, now_ms);
            } else {
                shot.recipe_pressure = pressure_bar;
                shot.recipe_flow = pump_flow;
                portENTER_CRITICAL(&s_lock);
                shot.recipe_volume = s_volume_ml;
                portEXIT_CRITICAL(&s_lock);
                /* pressure_lost, not !pressure_ok: a 4 Hz look at a per-sample
                 * flag ended every recipe shot on whichever ripple trough it
                 * happened to land on. */
                shot.recipe_sensor_ok = !pressure_lost && !recipe_sensor_lost &&
                                        phal_scale_present();
                pump_pct = shot_update(&shot, &s_cfg, now_ms, weight);
                if (shot.recipe) {
                    if (shot_active(&shot)) {
                        const recipe_step_t *step = &shot.recipe->steps[shot.recipe_run.index];
                        const float target = recipe_target(&shot.recipe_run, shot.recipe, now_ms);
                        recipe_control = true;
                        flow_control = step->mode == RECIPE_FLOW;
                        target_bar = step->mode == RECIPE_PRESSURE ? target :
                                     flow_control ? step->limit : 0;
                        flow_mls = flow_control ? target : step->limit;
                    }
                } else {
                /* One target per phase. soak_bar is 0 by default, and 0 is the
                 * same off sentinel as everywhere else — so a default soak
                 * lands on open loop with shot_update()'s 0%, which is the pump
                 * switched off. No new mechanism, just the existing one asked a
                 * third question. */
                switch (shot.phase) {
                    case SHOT_PREINFUSION:
                        target_bar = s_cfg.preinfusion_bar;
                        flow_mls   = s_cfg.preinfusion_flow_mls;
                        break;
                    case SHOT_SOAKING:
                        target_bar = s_cfg.soak_bar;
                        flow_mls   = s_cfg.soak_flow_mls;
                        break;
                    case SHOT_EXTRACTING:
                        target_bar = s_cfg.extract_bar;
                        flow_mls   = s_cfg.extract_flow_mls;
                        break;
                    default:
                        /* SHOT_DONE, reachable because shot_update() can end
                         * the shot inside this very call. It used to fall
                         * through the extraction arm, which armed the pressure
                         * loop toward extract_bar for one tick AFTER the shot
                         * stopped — pump_pct is forced to 0 just below, but
                         * closed loop ignores it entirely. Harmless in
                         * practice, since the pressure is at or above target by
                         * then and the law coasts, but the loop has no business
                         * being armed at all on that tick. */
                        break;
                }

                /* ---- ramp the target into the phase ----------------------
                 *
                 * Only the two boundaries that step UPWARD get one. The soak
                 * is a dwell, and ramping into a target of 0 is a slow spin-
                 * down of a pump that should simply stop.
                 *
                 * Each ramp starts from the pressure that was actually in the
                 * group when the phase began, not from zero — that is
                 * upstream's Transition.start < 0 sentinel, resolved from
                 * stateAtStart.pressure. It is what makes the soak-to-
                 * extraction ramp continuous: by then the group has decayed to
                 * somewhere near the preinfusion pressure, and ramping from 0
                 * would command a drop before the climb.
                 *
                 * The two anchors are captured on the tick the phase is first
                 * seen and held in ctrl_task locals rather than recomputed,
                 * for the same reason shot.c latches extract_started_ms: config
                 * can be PATCHed mid-shot, and a ramp whose origin moves under
                 * it is a setpoint that jumps. */
                const bool ramping_in = (shot.phase == SHOT_PREINFUSION)
                                        || (shot.phase == SHOT_EXTRACTING);
                if (shot.phase != ramp_phase) {
                    ramp_phase   = shot.phase;
                    ramp_start_bar = pressure_ok ? pressure_bar : 0.0f;
                }
                if (ramping_in && target_bar > 0.0f) {
                    const float ramp_s = (shot.phase == SHOT_PREINFUSION)
                                             ? s_cfg.preinfusion_ramp_s
                                             : s_cfg.extract_ramp_s;
                    /* Time in THIS phase. Both accessors already stop at the
                     * ending and are latched against mid-shot config edits. */
                    const uint32_t in_phase_ms =
                        (shot.phase == SHOT_PREINFUSION)
                            ? shot_preinfusion_ms(&shot, now_ms)
                            : shot_extraction_ms(&shot, now_ms);

                    /* ramp_setpoint(), not ramp_target(): it owns both clamps
                     * this call site needs. It will not ramp DOWNWARD from an
                     * anchor above the target, and — the one that bit — it
                     * never returns a setpoint at or below 0, which the
                     * closed_loop test below reads as the open-loop sentinel.
                     * A stock machine reaches a non-positive anchor easily:
                     * pressure_offset_bar defaults to -1.0. */
                    target_bar = ramp_setpoint(ramp_start_bar, target_bar,
                                               (float)in_phase_ms / 1000.0f,
                                               ramp_s,
                                               (pressure_curve_t)s_cfg.ramp_curve);
                }
                } /* legacy profile */
            }
        } else {
            /* Nothing running: forget the anchor so the next shot captures a
             * fresh one rather than ramping from the last shot's group. */
            ramp_phase = SHOT_IDLE;
        }

        /* Every ending is reported here, whatever ended it. apply_command()
         * cannot do this itself: it runs before the sensors are read, so it has
         * neither the weight nor a meaningful elapsed time. An earlier version
         * reported only endings produced by shot_update(), which left an
         * operator stop showing the PREVIOUS shot's outcome in telemetry. */
        if (shot.ended != shot_reported) {
            shot_reported = shot.ended;
            if (shot.ended != SHOT_END_NONE) {
                shot_last_end = shot_end_str(shot.ended);
                pump_pct      = 0;
                ESP_LOGI(TAG, "shot ended (%s): %.2f g delivered, %.2f g net, "
                              "%.1f s (%.1f s preinfusion + %.1f s extraction)%s",
                         shot_last_end, (double)shot.delivered_g,
                         (double)shot_net_g(&shot, weight),
                         (double)shot_elapsed_ms(&shot, now_ms) / 1000.0,
                         (double)shot_preinfusion_ms(&shot, now_ms) / 1000.0,
                         (double)shot_extraction_ms(&shot, now_ms) / 1000.0,
                         shot.disturbed ? "  (DISTURBED — scale was knocked)" : "");
            }
        }

        /* Cooldown owns the pump and forces the heater off. Resolved before the
         * controller block so the mode may already have handed over to brew,
         * and the PID takes the boiler on this same tick. */
        if (mode == MACHINE_MODE_COOLDOWN) {
            /* A bad read says nothing about the boiler, so it neither advances
             * the rate estimate nor ends the flush. The pump keeps running;
             * the cap and the stall clock are both wall-clock, so the next good
             * tick still bounds it, and a persistent bad read is a fault that
             * stops the pump on its own. */
            const bool reading_ok = (rerr == ESP_OK) && !brew_fault;
            const cool_result_t r = reading_ok
                ? cooldown_update(&s_cool, brew_c, now_ms, s_cfg.brew_setpoint_c,
                                  s_cfg.cooldown_lead_s)
                : COOL_RUNNING;
            if (r != COOL_RUNNING) {
                const float pred = cooldown_predicted_c(&s_cool, brew_c,
                                                        s_cfg.cooldown_lead_s);
                ESP_LOGI(TAG, "cooldown ended (%s) at %.2f C after %.1f s, "
                              "rate %.2f C/s, predicted landing %.2f C",
                         cooldown_result_str(r), (double)brew_c,
                         (double)(now_ms - s_cool.started_ms) / 1000.0,
                         (double)cooldown_rate(&s_cool), (double)pred);
                pump_pct = 0;
                if (r == COOL_PREDICTED || r == COOL_REACHED) {
                    /* Re-arm the brew ceiling once the probe reaches setpoint
                     * (at most 100 C), not at the usual 95 C: with a setpoint
                     * of 95-100 the PID would hold the boiler above 95 forever
                     * and brew would run all session on the 140 C ceiling.
                     * Not right here either — a predicted stop happens with
                     * the probe still a few degrees above setpoint, and at a
                     * 100 C setpoint re-arming now would fault on the spot. */
                    hot_rearm_at_setpoint = true;
                    if (s_cool_from_mode == MACHINE_MODE_BREW ||
                        s_cool_from_mode == MACHINE_MODE_STEAM) {
                        /* Pressed from brew or steam, it was pressed in order
                         * to brew: hand straight over and let the PID hold
                         * the setpoint, so an undershoot costs a short reheat
                         * instead of a trip to the mode switch. The PID is
                         * already clean — every non-heating tick resets it. */
                        mode = MACHINE_MODE_BREW;
                        ESP_LOGI(TAG, "mode -> brew (cooldown handoff)");
                    } else {
                        mode = MACHINE_MODE_IDLE;
                    }
                    s_cool_watch_until_ms = now_ms + COOLDOWN_WATCH_MS;
                    s_cool_watch_min_c    = brew_c;
                    s_cool_watch_pred_c   = pred;
                } else {
                    /* Timed out or stalled: something is wrong with the water
                     * path, so do not arm the heater on top of it. */
                    mode = MACHINE_MODE_IDLE;
                }
            } else {
                pump_pct = config_resolve_pump_pct(&s_cfg, s_cfg.extract_pct);
            }
        }

        /* How far the probe actually coasted after the pump stopped. This line
         * is how cooldown_lead_s gets tuned: a minimum under the setpoint
         * means raise the lead, a minimum still well above means lower it.
         *
         * Abandoned, silently, the moment anything else moves water or heat:
         * a shot, a switch to steam, a fault. The minimum would then be that
         * thing's, and a wrong number in the line the lead is tuned from is
         * worse than no line. Idle and brew are the two modes a landing can
         * leave the machine in, and neither disturbs the coast by itself. */
        if (s_cool_watch_until_ms != 0) {
            if ((mode != MACHINE_MODE_BREW && mode != MACHINE_MODE_IDLE) ||
                shot_active(&shot)) {
                s_cool_watch_until_ms = 0;
            } else {
                if (brew_c < s_cool_watch_min_c) s_cool_watch_min_c = brew_c;
                if ((int32_t)(now_ms - s_cool_watch_until_ms) >= 0) {
                    ESP_LOGI(TAG, "cooldown coast: probe bottomed at %.2f C "
                                  "(predicted %.2f, setpoint %.2f, lead %.1f s)",
                             (double)s_cool_watch_min_c, (double)s_cool_watch_pred_c,
                             (double)s_cfg.brew_setpoint_c,
                             (double)s_cfg.cooldown_lead_s);
                    s_cool_watch_until_ms = 0;
                }
            }
        }

        /* Steam water fill owns the pump in steam mode, exactly as cooldown
         * owns it above — and is resolved here, before the controller block, so
         * a dose is visible to the PID's feed-forward on the same tick rather
         * than one tick late.
         *
         * Called unconditionally: it needs the mode-change tick to end the
         * session and clear the budget, and it returns 0 for every mode that is
         * not steam. */
        uint8_t fill_pct = steam_fill_update(&fill, &s_cfg, now_ms,
                                             mode == MACHINE_MODE_STEAM,
                                             pressure_ok, pressure_bar,
                                             steam_c, s_cfg.steam_setpoint_c);
        if (mode == MACHINE_MODE_STEAM && s_cfg.steam_fill_pct > 0) {
            /* NOT config_resolve_pump_pct() — see steam_fill.h, deviation 3.
             * That helper would raise a 3 % trickle to pump_min_pct, which is
             * 50, and flush the boiler instead of topping it up. */
            pump_pct = fill_pct;
        }

        const float setpoint = active_setpoint(mode, &s_cfg);
        duty = 0.0f;

        if (mode == MACHINE_MODE_MANUAL) {
            /* Open loop. The controller is bypassed; the safety layer above is
             * not, and the deadman below is not. Expires on its own so a lost
             * connection cannot leave the element running. */
            if ((uint32_t)(now / 1000) >= s_manual_until_ms) {
                mode = MACHINE_MODE_IDLE;
                duty = 0.0f;
                ESP_LOGI(TAG, "manual duty expired");
            } else {
                duty = s_manual_duty;
            }
        } else if (mode == MACHINE_MODE_BREW || mode == MACHINE_MODE_STEAM) {
            const temp_input_t in = {
                .setpoint_c      = setpoint,
                .brew_c          = brew_c,
                .steam_c         = steam_c,
                .dt_s            = dt,
                .steam_mode      = (mode == MACHINE_MODE_STEAM),
                /* The armed ceilings, so the override selector throttles
                 * against the limit that will actually trip. */
                .brew_ceiling_c  = hot_latch ? s_limits.brew_max_steam_c
                                             : s_limits.brew_max_c,
                .steam_ceiling_c = s_limits.steam_max_c,
                /* Recipe commands carry no open-loop percentage. Feed-forward
                 * follows applied duty so flow steps do not look like pump-off
                 * to the heater; soak and every ending still feed zero. */
                .pump_pct        = recipe_control && (target_bar > 0 || flow_control)
                                       ? applied_pct : pump_pct,
                /* Unused by the PID; the temperature-curve controller (M7)
                 * is what this is here for. */
                .shot_elapsed_ms = shot_active(&shot)
                                       ? shot_elapsed_ms(&shot, now_ms) : 0,
            };
            duty = s_ctrl->api->update(s_ctrl, &in);
        } else {
            s_ctrl->api->reset(s_ctrl);
        }

        if (mode == MACHINE_MODE_FAULT) {
            duty       = 0.0f;
            pump_pct   = 0;
            /* A dose in flight is over. The next tick resets the session
             * anyway — the mode is no longer steam — but telemetry and the
             * min_pct override both key off this, and neither may claim the
             * pump is dosing on the tick a fault landed. */
            fill_pct   = 0;
            /* Disarm the loop as well as zeroing the percentage. Leaving a
             * target armed would have pump_task go straight back to driving
             * the pump toward it on the next tick, since closed loop ignores
             * cmd.pct entirely. */
            target_bar = 0.0f;
            flow_mls   = 0.0f;
            /* Actively re-assert OFF on every pass rather than trusting the
             * duty to propagate. A fault handler that sets a flag and hopes
             * leaves the element in whatever state the last PID output put it
             * in — which, for a runaway, is exactly the wrong state. */
            phal_heater_set(false);
        }

        /* Publish rather than actuate. pump_task is the sole caller of
         * phal_pump_set_pct() — two writers would race, and both would feed
         * the dimmer's deadman, defeating it. */
        portENTER_CRITICAL(&s_lock);
        s_pump_cmd.pct          = pump_pct;
        /* Deviation 3 again, at the other end. pump_task floors anything under
         * min_pct to zero after its overpressure taper, which would silently
         * discard the whole dose. The floor exists because the ULKA buzzes
         * without pumping below 50 % under PHASE-ANGLE control; under PSM a low
         * percentage is fewer FULL-energy strokes, which is exactly what a
         * trickle should be. */
        s_pump_cmd.min_pct      = (fill_pct > 0) ? 0 : s_cfg.pump_min_pct;
        s_pump_cmd.cap_pct      = s_cfg.pump_cap_pct;
        s_pump_cmd.target_bar   = target_bar;
        s_pump_cmd.flow_mls     = flow_mls;
        s_pump_cmd.recipe_control = recipe_control;
        s_pump_cmd.flow_control = flow_control;
        s_pump_cmd.offset_mv    = s_cfg.pressure_offset_mv;
        s_pump_cmd.scale_mv_bar = s_cfg.pressure_scale_mv_bar;
        s_pump_cmd.offset_bar   = s_cfg.pressure_offset_bar;
        s_pump_cmd.flow_at_zero = s_cfg.pump_flow_at_zero;
        s_pump_cmd_ms           = (uint32_t)(now / 1000);
        portEXIT_CRITICAL(&s_lock);

#if CONFIG_PHILCOINO_FAULT_INJECT
        if (s_inject == MACHINE_INJECT_HANG) {
            ESP_LOGE(TAG, "INJECT hang: blocking forever, watchdog should reset us");
            for (;;) { }                       /* no wdt reset, no yield */
        }
        if (s_inject == MACHINE_INJECT_STALL) {
            /* Keep looping and keep feeding the watchdog, but stop stamping the
             * duty. Only the deadman can catch this — the task is alive, so the
             * watchdog never fires and the interlocks keep passing. */
            ESP_LOGW(TAG, "INJECT stall: no longer stamping duty");
            vTaskDelayUntil(&wake, pdMS_TO_TICKS(CTRL_PERIOD_MS));
            continue;
        }
#endif
        /* Read BEFORE the publish section rather than inside it: cal_read takes
         * this same spinlock, and portMUX does not nest. */
        pump_cal_t cal;
        cal_read(&cal, now_ms, weight);

        portENTER_CRITICAL(&s_lock);
        s_heater_duty         = duty;
        s_heater_duty_ms      = (uint32_t)(now / 1000);
        s_snap.uptime_ms      = (uint32_t)(now / 1000);
        s_snap.mode           = mode;
        s_snap.fault          = fault;
        s_snap.brew_c         = brew_c;
        s_snap.steam_c        = steam_c;
        s_snap.brew_raw_c     = brew_raw;
        s_snap.steam_raw_c    = steam_raw;
        s_snap.setpoint_c     = setpoint;
        s_snap.heater_duty    = duty;
        /* Both percentages, because under closed loop they are different
         * numbers and only one of them describes the pump. pump_pct is what
         * this tick COMMANDED — the phase's configured percentage, which is
         * constant across a phase. pump_applied_pct is what pump_task actually
         * drove after the control law, the min/cap window and the taper.
         *
         * Publishing only the first is how a shot that opened at full duty
         * came back on the graph as a flat 55 %. */
        s_snap.pump_pct         = pump_pct;
        s_snap.pump_applied_pct = applied_pct;
        s_snap.weight_g       = weight;
        s_snap.flow_gs        = flow;
        s_snap.pressure_ok    = pressure_ok;
        s_snap.pressure_mv    = pressure_mv;
        s_snap.pressure_bar   = pressure_bar;
        s_snap.pressure_target_bar = target_bar;
        s_snap.pump_flow_mls  = pump_flow;
        s_snap.steam_fill     = (fill_pct > 0);
        s_snap.steam_fill_s   = steam_fill_spent_s(&fill);
        s_snap.prepared_brew_c = s_prepared_brew_c;
        s_snap.shot_sequence = s_shot_sequence;
        s_snap.recipe_id[0] = s_snap.step_name[0] = 0;
        s_snap.step_index = -1;
        s_snap.step_elapsed_ms = 0;
        s_snap.flow_target_mls = flow_control ? flow_mls : 0;
        if (shot.recipe) {
            memcpy(s_snap.recipe_id, shot.recipe->id, RECIPE_TEXT);
            unsigned i = shot.recipe_run.index < shot.recipe->count ? shot.recipe_run.index : shot.recipe->count-1;
            memcpy(s_snap.step_name, shot.recipe->steps[i].name, RECIPE_TEXT);
            s_snap.step_index = i;
            s_snap.recipe_mode = shot.recipe->steps[i].mode;
            /* Only once a step has actually been entered. A shot that aborts on
             * its first update -- a sensor dropping between the handler's check
             * and the first control tick -- never reaches recipe_tick(), which
             * leaves entered_ms at 0 and makes this milliseconds since boot. */
            s_snap.step_elapsed_ms = shot.recipe_run.started
                ? (shot_active(&shot) ? now_ms : shot.ended_ms) - shot.recipe_run.entered_ms
                : 0;
        }
        s_snap.shot_active     = shot_active(&shot);
        /* Gated on SHOT_IDLE, not on shot_active(), so the three clocks survive
         * the end of the shot exactly as shot_delivered_g and shot_net_g below
         * already do. A shot timer that blanks the moment the pump stops erases
         * the number at the one instant anybody wants to read it. */
        s_snap.shot_phase          = shot_phase_str(shot.phase);
        s_snap.shot_elapsed_ms     = (shot.phase == SHOT_IDLE)
                                         ? 0 : shot_elapsed_ms(&shot, now_ms);
        s_snap.shot_preinfusion_ms = (shot.phase == SHOT_IDLE)
                                         ? 0 : shot_preinfusion_ms(&shot, now_ms);
        s_snap.shot_extraction_ms  = (shot.phase == SHOT_IDLE)
                                         ? 0 : shot_extraction_ms(&shot, now_ms);
        s_snap.shot_by         = "weight";
        s_snap.shot_target     = shot.target_g;
        s_snap.shot_delivered_g = (shot.phase == SHOT_IDLE) ? 0.0f : shot.delivered_g;
        /* Raw, and it keeps moving after the shot ends — watching the drip land
         * is how stop_lead_g gets tuned. */
        s_snap.shot_net_g      = (shot.phase == SHOT_IDLE)
                                     ? 0.0f : shot_net_g(&shot, weight);
        s_snap.shot_disturbed  = shot.disturbed;
        s_snap.shot_temp_ok    = shot.temp_ok;
        s_snap.shot_last_end   = shot_last_end;
        s_snap.pump_cal        = cal;
        portEXIT_CRITICAL(&s_lock);

        vTaskDelayUntil(&wake, pdMS_TO_TICKS(CTRL_PERIOD_MS));
    }
}

/* Core 0. Turns a duty fraction into SSR on-time over a 1 s window.
 *
 * The credit accumulator matters near setpoint: derivative braking will ask
 * for 1-2 % duty, which is 10-20 ms — at or below what a zero-cross SSR
 * reproduces cleanly. Rounding that to zero every window would make the loop
 * non-linear exactly where it should be smoothest, so the unspent fraction is
 * banked and spent as a real pulse in a later window. See docs/05-control.md.
 */
static void heater_task(void *arg)
{
    (void)arg;

    uint32_t elapsed_ms = 0;
    uint32_t on_ms      = 0;
    float    credit_ms  = 0.0f;

    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));

    TickType_t wake = xTaskGetTickCount();

    for (;;) {
        esp_task_wdt_reset();
        if (elapsed_ms == 0) {
            portENTER_CRITICAL(&s_lock);
            float          duty     = s_heater_duty;
            const uint32_t stamp_ms = s_heater_duty_ms;
            portEXIT_CRITICAL(&s_lock);

            /* Deadman. If ctrl_task has stopped updating the duty it is dead,
             * hung or starved, and continuing to apply its last command would
             * leave an 850 W element on with nothing supervising it. */
            const uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000);
            if (now_ms - stamp_ms > HEATER_DEADMAN_MS) {
                if (duty > 0.0f) {
                    ESP_LOGE(TAG, "deadman: ctrl stale %ums, heater forced off",
                             (unsigned)(now_ms - stamp_ms));
                }
                duty      = 0.0f;
                credit_ms = 0.0f;   /* do not bank a debt to spend while blind */
            }

            credit_ms += duty * (float)HEATER_WINDOW_MS;

            if (credit_ms >= (float)HEATER_MIN_ON_MS) {
                on_ms = (credit_ms > (float)HEATER_WINDOW_MS)
                            ? HEATER_WINDOW_MS
                            : (uint32_t)credit_ms;
                credit_ms -= (float)on_ms;

                /* A sliver of off-time is as unreproducible as a sliver of
                 * on-time; prefer a clean full window and repay the debt. */
                if (HEATER_WINDOW_MS - on_ms < HEATER_MIN_ON_MS) {
                    credit_ms -= (float)(HEATER_WINDOW_MS - on_ms);
                    on_ms = HEATER_WINDOW_MS;
                }
            } else {
                on_ms = 0;
            }
        }

        phal_heater_set(elapsed_ms < on_ms);

        vTaskDelayUntil(&wake, pdMS_TO_TICKS(HEATER_TICK_MS));
        elapsed_ms += HEATER_TICK_MS;
        if (elapsed_ms >= HEATER_WINDOW_MS) {
            elapsed_ms = 0;
        }
    }
}

/* Core 0. The pressure loop, and the only caller of phal_pump_set_pct().
 *
 * Structurally this is heater_task's twin: ctrl_task publishes a command with
 * a timestamp, this task executes it at a rate ctrl_task cannot run at, and a
 * deadman cuts the actuator if the command goes stale. The architectural
 * contract in machine.h is intact — ctrl_task still decides everything (mode,
 * shot phase, faults) and this task only carries the decision out.
 *
 * It runs at 100 Hz because that is the rate Gaggiuino's control law was
 * tuned at, and because the pressure signal carries 60 Hz stroke ripple that
 * has to be filtered rather than aliased. See docs/05-control.md.
 */
static void pump_task(void *arg)
{
    (void)arg;

    kalman1_t k_press, k_flow;
    kalman1_init(&k_press, PUMP_KALMAN_PRESSURE_E_MEA,
                 PUMP_KALMAN_PRESSURE_E_EST, PUMP_KALMAN_PRESSURE_Q);
    kalman1_init(&k_flow, PUMP_KALMAN_FLOW_E_MEA,
                 PUMP_KALMAN_FLOW_E_EST, PUMP_KALMAN_FLOW_Q);

    pump_model_t  model;
    float         model_flow_at_zero = -1.0f;   /* forces a build on the first tick */
    pump_sensor_t sensor = { 0 };

    float   prev_smoothed_bar = 0.0f;
    unsigned bad_run          = 0;     /* consecutive implausible samples */
    int64_t last_us           = esp_timer_get_time();
    int64_t last_flow_us      = last_us;

    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    TickType_t wake = xTaskGetTickCount();

    for (;;) {
        esp_task_wdt_reset();

        portENTER_CRITICAL(&s_lock);
        pump_cmd_t     cmd      = s_pump_cmd;
        const uint32_t stamp_ms = s_pump_cmd_ms;
        portEXIT_CRITICAL(&s_lock);

        const int64_t  now    = esp_timer_get_time();
        const uint32_t now_ms = (uint32_t)(now / 1000);
        const float    dt     = (float)(now - last_us) / 1e6f;
        last_us = now;

        /* Deadman, same contract as the heater's. A live actuator task
         * faithfully applying a dead controller's last command is the hazard
         * both of these exist to close. */
        if (now_ms - stamp_ms > PUMP_DEADMAN_MS) {
            if (cmd.pct > 0 || cmd.target_bar > 0.0f) {
                ESP_LOGE(TAG, "deadman: ctrl stale %ums, pump forced off",
                         (unsigned)(now_ms - stamp_ms));
            }
            cmd.pct        = 0;
            cmd.target_bar = 0.0f;
            /* Zeroed for tidiness, not for safety: with no target the loop
             * never runs and the restriction is never read. Leaving a stale
             * one behind would still be a lie in a struct that says it
             * describes the current command. */
            cmd.flow_mls   = 0.0f;
            cmd.flow_control = false;
        }

        if (cmd.flow_at_zero != model_flow_at_zero) {
            model_flow_at_zero = cmd.flow_at_zero;
            pump_model_init(&model, PUMP_MAINS_HZ, model_flow_at_zero);
            /* Poison any open calibration window: its modelled millilitres
             * were accumulated against the OLD flow_at_zero, and a fit across
             * both models means nothing. Saving a suggestion while a second
             * window is still running is the way this actually happens. */
            portENTER_CRITICAL(&s_lock);
            s_cal.model_changed = true;
            portEXIT_CRITICAL(&s_lock);
        }

        /* ---- pressure ---------------------------------------------------- */
        int  mv = 0;
        const esp_err_t perr = phal_read_pressure_mv(&mv);
        bool ok = (perr == ESP_OK) && pressure_mv_plausible(mv);
        const bool lost = pressure_lost_update(&bad_run, ok);

        if (ok) {
            const float raw = pressure_bar_from_mv(mv, cmd.offset_mv, cmd.scale_mv_bar);
            const float sm  = kalman1_update(&k_press, raw);
            sensor.pressure_change_bar_s =
                (dt > 0.0f) ? (sm - prev_smoothed_bar) / dt : 0.0f;
            prev_smoothed_bar   = sm;
            /* The group gauge is one bar below this transducer on this
             * machine. Apply the persisted signed correction only after the
             * electrical calibration and filter, so every downstream pressure
             * user sees the same final number: control, flow, taper, safety
             * and telemetry. The derivative is unchanged by a constant offset,
             * and retaining the filtered raw value above prevents a config
             * PATCH from looking like a physical pressure ramp. */
            sensor.pressure_bar = sm + cmd.offset_bar;
        } else {
            /* Re-prime rather than hold the last value. A sensor that comes
             * back after being unplugged would otherwise show up as one
             * enormous step, and that step lands in pressure_change_bar_s —
             * which is the term deciding whether to coast or push. */
            kalman1_init(&k_press, PUMP_KALMAN_PRESSURE_E_MEA,
                         PUMP_KALMAN_PRESSURE_E_EST, PUMP_KALMAN_PRESSURE_Q);
            prev_smoothed_bar            = 0.0f;
            sensor.pressure_bar          = 0.0f;
            sensor.pressure_change_bar_s = 0.0f;
        }

        /* ---- modelled flow, on the slower window ------------------------- */
        if (now - last_flow_us >= (int64_t)PUMP_FLOW_REFRESH_MS * 1000) {
            const float    win_s  = (float)(now - last_flow_us) / 1e6f;
            const uint32_t clicks = phal_pump_take_clicks();
            last_flow_us = now;

            const float cps = (win_s > 0.0f) ? (float)clicks / win_s : 0.0f;
            sensor.flow_mls =
                kalman1_update(&k_flow, pump_flow(&model, cps, sensor.pressure_bar));

            /* Calibration integrates the RAW modelled volume, not the smoothed
             * flow above. The filter exists to stop the control law chasing
             * quantisation noise; integrating its output would fold that lag
             * into a measurement. clicks x fpc is precisely what the model
             * claims left the pump in this window.
             *
             * fpc is computed before the lock — it is twenty float operations
             * and the zero-cross ISR contends for this spinlock. */
            const float fpc = pump_flow_per_click(&model, sensor.pressure_bar);
            portENTER_CRITICAL(&s_lock);
            s_volume_ml += (float)clicks * fpc;
            if (s_cal.open) {
                s_cal.strokes    += clicks;
                s_cal.ml         += (float)clicks * fpc;
                s_cal.bar_clicks += (float)clicks * sensor.pressure_bar;
            }
            portEXIT_CRITICAL(&s_lock);
        }

        /* ---- decide ------------------------------------------------------ */
        /* Pressure control needs a target AND a reading. Losing the sensor
         * mid-shot drops straight back to the open-loop percentage rather than
         * driving the pump from a number that is not there. */
        /* A real loss can recover before ctrl_task samples it, so it is latched
         * here, and the next start explicitly resets it. What counts as a loss
         * is the debounced one: this used to latch on a single bad sample, and
         * a single bad sample is what a stroke-ripple trough looks like while
         * the line fills. One tick of open loop below costs nothing; the
         * latch ends the shot. See PRESSURE_LOST_TICKS. */
        portENTER_CRITICAL(&s_lock);
        const bool latched_now = cmd.recipe_control && lost && !s_recipe_sensor_lost;
        if (cmd.recipe_control && lost) s_recipe_sensor_lost = true;
        const bool recipe_failed = cmd.recipe_control && s_recipe_sensor_lost;
        portEXIT_CRITICAL(&s_lock);
        /* sensor_lost names no sensor and no reading, and by the time
         * telemetry looks the transducer has usually recovered. Shot 21 died
         * 250 ms in with it back at 221 mV and nothing said whether the ADC
         * errored or read low. Once per latch, outside the spinlock: logging
         * inside it would stall the zero-cross ISR that contends for it. */
        if (latched_now) {
            ESP_LOGW(TAG, "recipe sensor lost: pressure %d mV (plausible %d-%d), "
                     "adc %s, %u bad samples in a row",
                     mv, PRESSURE_MV_MIN, PRESSURE_MV_MAX, esp_err_to_name(perr),
                     bad_run);
        }
        const bool closed_loop = (cmd.flow_control || cmd.target_bar > 0.0f) && ok && !recipe_failed;
        uint8_t    pct;

        if (closed_loop) {
            /* cmd.flow_mls, not 0. This argument was reserved and hard-coded
             * off since the port landed, which left max_pct pinned at 1.0 —
             * so a shot opening 6 bar below target took the control law's
             * saturating branch and drove the pump flat out into a line that
             * could not flow yet. See config.h for what it actually restricts
             * below the shower spring. 0 still means unrestricted. */
            const float frac = cmd.flow_control
                ? pump_pct_for_flow(&model, cmd.flow_mls, cmd.target_bar, &sensor)
                : pump_pct_for_pressure(&model, cmd.target_bar, cmd.flow_mls, &sensor);
            int p = (int)(frac * 100.0f + 0.5f);

            /* DEVIATION from Gaggiuino, forced by this pump: below min_pct the
             * ULKA is documented as buzzing without moving water, so the usual
             * config_resolve_pump_pct() raises anything non-zero up to the
             * minimum. Doing that here would turn the controller's gentle
             * coast branch into real flow and defeat it. Round DOWN to off
             * instead — the low end simply is not reproducible on this pump.
             *
             * Whether that floor is even real under PSM is worth re-measuring:
             * it describes a phase-angle failure mode, and cycle-skipping
             * delivers fewer FULL-energy strokes rather than weak ones. */
            if (p < (int)cmd.min_pct) { p = 0; }
            if (p > (int)cmd.cap_pct) { p = cmd.cap_pct; }
            pct = (uint8_t)p;
        } else {
            pct = cmd.recipe_control ? 0 : cmd.pct;
        }

        /* ---- overpressure taper ------------------------------------------ */
        /* Eased off before the interlock has to latch, and applied to the
         * open-loop path too — a manual pump command against a blind basket
         * can over-pressurise just as easily as the controller can.
         *
         * Reuses the PID's headroom limiter rather than growing a second one:
         * it is already the pure, host-tested version of exactly this ramp. */
        if (ok) {
            const float head = pid_headroom_limit(sensor.pressure_bar,
                                                  s_limits.pressure_max_bar,
                                                  PUMP_PRESSURE_BAND_BAR);
            int p = (int)((float)pct * head + 0.5f);
            if (p < (int)cmd.min_pct) { p = 0; }
            pct = (uint8_t)p;
        }

        phal_pump_set_pct(pct);

        portENTER_CRITICAL(&s_lock);
        s_pressure_ok      = ok;
        s_pressure_lost    = lost;
        s_pressure_mv      = mv;
        s_pressure_bar     = sensor.pressure_bar;
        s_pump_flow_mls    = sensor.flow_mls;
        /* PEAK since ctrl_task last looked, not the instantaneous value.
         *
         * pump_task runs at 100 Hz and ctrl_task samples at 4, so a point
         * sample shows one tick in 25 — and docs/05-control.md ("Why a
         * separate task") makes exactly this argument about why a 4 Hz sample
         * of a 60 Hz-rippled signal aliases. The whole reason this field
         * exists is to make a full-duty opening visible; a point sample can
         * miss the opening entirely and report the coast that followed. */
        if (pct > s_pump_applied_pct) {
            s_pump_applied_pct = pct;
        }
        portEXIT_CRITICAL(&s_lock);

        vTaskDelayUntil(&wake, pdMS_TO_TICKS(PUMP_TICK_MS));
    }
}

/* Core 1. Polls the HX711, filters, and publishes. Deliberately does nothing
 * else: this is the only task allowed to hold a critical section for tens of
 * microseconds, and giving it other work would make that harder to reason
 * about.
 *
 * Guarded to match its only call site below — the simulator reads weight from
 * the model and never spawns this. Without the guard the sim build warns that
 * it is defined and unused. */
#if !CONFIG_PHILCOINO_SIM
static void scale_task(void *arg)
{
    (void)arg;
    median3_t filt;
    median3_reset(&filt);

    TickType_t wake = xTaskGetTickCount();
    for (;;) {
        int32_t raw;
        if (hx711_read(&raw) == ESP_OK) {
            phal_scale_publish_raw(median3_push(&filt, raw));
        }
        vTaskDelayUntil(&wake, pdMS_TO_TICKS(SCALE_POLL_MS));
    }
}
#endif

esp_err_t machine_start(void)
{
    config_store_get(&s_cfg);

    s_cmds = xQueueCreate(CMD_QUEUE_LEN, sizeof(machine_cmd_t));
    if (s_cmds == NULL) {
        return ESP_ERR_NO_MEM;
    }

    s_ctrl = temp_controller_pid();
    ESP_ERROR_CHECK(s_ctrl->api->init(s_ctrl));
    ESP_LOGI(TAG, "controller: %s", s_ctrl->api->name);
    /* Say out loud which cutoffs are armed. Swapping limit sets is a one-line
     * edit that is easy to forget to revert. */
    ESP_LOGW(TAG, "SAFETY LIMITS ARMED: brew %.0f C, brew-when-hot %.0f C, steam %.0f C%s",
             (double)s_limits.brew_max_c, (double)s_limits.brew_max_steam_c,
             (double)s_limits.steam_max_c,
             (s_limits.steam_max_c < SAFETY_MAX_STEAM_C)
                 ? "   <-- COMMISSIONING SET, not production" : "");

    safety_reset(&s_safety);

    s_snap.mode          = MACHINE_MODE_IDLE;
    s_snap.fault         = NULL;
    s_snap.shot_by       = "weight";
    s_snap.shot_temp_ok  = true;
    s_snap.shot_last_end = "none";
#if CONFIG_PHILCOINO_SIM
    s_snap.sim = true;
#else
    s_snap.sim = false;
#endif

    /* Both pinned to core 0 — networking gets core 1. Note that any interrupt
     * allocated by a driver must also be allocated from a core-0 task, since
     * esp_intr_alloc() binds to the calling core (relevant from M1). */
    if (xTaskCreatePinnedToCore(ctrl_task, "ctrl", 4096, NULL,
                                CTRL_PRIO, NULL, CTRL_CORE) != pdPASS) {
        return ESP_ERR_NO_MEM;
    }
    if (xTaskCreatePinnedToCore(heater_task, "heater", 2560, NULL,
                                HEATER_PRIO, NULL, CTRL_CORE) != pdPASS) {
        return ESP_ERR_NO_MEM;
    }
    if (xTaskCreatePinnedToCore(pump_task, "pump", 3072, NULL,
                                PUMP_PRIO, NULL, CTRL_CORE) != pdPASS) {
        return ESP_ERR_NO_MEM;
    }
#if !CONFIG_PHILCOINO_SIM
    if (xTaskCreatePinnedToCore(scale_task, "scale", 2560, NULL,
                                SCALE_PRIO, NULL, SCALE_CORE) != pdPASS) {
        return ESP_ERR_NO_MEM;
    }
#endif

    return ESP_OK;
}
