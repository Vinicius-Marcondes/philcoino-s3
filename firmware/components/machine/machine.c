#include "machine.h"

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
#include "hx711.h"
#include "safety.h"
#include "scale_filter.h"
#include "temp_controller.h"

static const char *TAG = "machine";

/* Timing — docs/02-firmware.md. The control period is set by the MAX6675's
 * 220 ms worst-case conversion: polling faster returns a stale repeat, which
 * a PID would read as zero derivative. */
#define CTRL_PERIOD_MS      250
#define HEATER_TICK_MS       10
#define HEATER_WINDOW_MS   1000
#define HEATER_MIN_ON_MS     20   /* ~2.4 mains half-cycles; below this a
                                     zero-cross SSR reproduces pulses badly */

/* The heater task refuses to act on a duty older than this. Four control
 * periods: long enough that a single missed tick is not a fault, short enough
 * that a dead control task cannot leave the element on. */
#define HEATER_DEADMAN_MS  1000

/* Open-loop manual duty is a deliberate hole in the control loop, so it is
 * fenced: it expires on its own, and it cannot be asked for a long run. */
#define MANUAL_MAX_SECONDS  300u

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
#define CMD_QUEUE_LEN         8

static portMUX_TYPE       s_lock = portMUX_INITIALIZER_UNLOCKED;
static machine_snapshot_t s_snap;
static float              s_heater_duty;      /* written by ctrl, read by heater */
/* Stamped every time s_heater_duty is written. The heater task treats a stale
 * stamp as proof the control task is gone and forces the element off. This is
 * a deadman, not an interlock: interlocks live in ctrl_task and die with it. */
static uint32_t           s_heater_duty_ms;
static QueueHandle_t      s_cmds;
static philcoino_config_t s_cfg;
static temp_controller_t *s_ctrl;
static safety_state_t     s_safety;
/* Swap to SAFETY_LIMITS_TEST while commissioning, so every cutoff can be
 * proven on a barely-warm boiler rather than by overheating one. */
static const safety_limits_t s_limits = SAFETY_LIMITS_DEFAULT;
static volatile bool      s_cfg_dirty;
static float              s_manual_duty;
static uint32_t           s_manual_until_ms;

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
    /* "fault" and "manual" are deliberately not settable here — manual has its
     * own endpoint carrying a duty and a time limit, and a fault must be
     * cleared rather than mode-switched away from. */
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

static float active_setpoint(machine_mode_t mode, const philcoino_config_t *cfg)
{
    switch (mode) {
        case MACHINE_MODE_BREW:  return cfg->brew_setpoint_c;
        case MACHINE_MODE_STEAM: return cfg->steam_setpoint_c;
        default:                 return 0.0f;
    }
}

static void apply_command(const machine_cmd_t *cmd, machine_mode_t *mode,
                          uint8_t *pump_pct, const char **fault)
{
    switch (cmd->type) {
        case MACHINE_CMD_SET_MODE:
            if (*mode == MACHINE_MODE_FAULT) {
                break;              /* a latched fault must be cleared explicitly */
            }
            if (*mode != cmd->mode) {
                *mode = cmd->mode;
                /* Integral state from brew must not carry into steam. */
                s_ctrl->api->reset(s_ctrl);
                if (*mode == MACHINE_MODE_IDLE) {
                    *pump_pct = 0;
                }
                ESP_LOGI(TAG, "mode -> %s", machine_mode_str(*mode));
            }
            break;

        case MACHINE_CMD_SET_PUMP:
            if (*mode == MACHINE_MODE_FAULT) {
                break;
            }
            *pump_pct = config_resolve_pump_pct(&s_cfg, cmd->pump_pct);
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

        machine_cmd_t cmd;
        while (xQueueReceive(s_cmds, &cmd, 0) == pdTRUE) {
            apply_command(&cmd, &mode, &pump_pct, &fault);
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
        const float brew_c  = brew_raw  - s_cfg.brew_offset_c;
        const float steam_c = steam_raw - s_cfg.steam_offset_c;

        float weight = last_weight;
        phal_read_weight(&weight);
        const float flow = (dt > 0.0f) ? (weight - last_weight) / dt : 0.0f;
        last_weight = weight;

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
                .steam_mode = (mode == MACHINE_MODE_STEAM),
                /* The duty we have BEEN applying, not the one about to be
                 * computed — runaway asks "has the heat we already commanded
                 * shown up at the probe?", which is a question about the past. */
                .heating    = (duty > 0.0f),
                .duty       = duty,
                .now_ms     = (uint32_t)(now / 1000),
            };
            fault = safety_check(&s_safety, &sin, &s_limits);
            if (fault != NULL) {
                mode = MACHINE_MODE_FAULT;
                ESP_LOGE(TAG, "FAULT: %s  (brew=%.2f steam=%.2f duty=%.2f)",
                         fault, brew_c, steam_c, duty);
            }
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
                .pump_pct        = pump_pct,
                .shot_elapsed_ms = 0,      /* shots are M5 */
            };
            duty = s_ctrl->api->update(s_ctrl, &in);
        } else {
            s_ctrl->api->reset(s_ctrl);
        }

        if (mode == MACHINE_MODE_FAULT) {
            duty     = 0.0f;
            pump_pct = 0;
            /* Actively re-assert OFF on every pass rather than trusting the
             * duty to propagate. A fault handler that sets a flag and hopes
             * leaves the element in whatever state the last PID output put it
             * in — which, for a runaway, is exactly the wrong state. */
            phal_heater_set(false);
        }

        phal_pump_set_pct(pump_pct);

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
        s_snap.pump_pct       = pump_pct;
        s_snap.weight_g       = weight;
        s_snap.flow_gs        = flow;
        s_snap.shot_active    = false;
        s_snap.shot_elapsed_ms = 0;
        s_snap.shot_by        = "time";
        s_snap.shot_target    = 0.0f;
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

/* Core 1. Polls the HX711, filters, and publishes. Deliberately does nothing
 * else: this is the only task allowed to hold a critical section for tens of
 * microseconds, and giving it other work would make that harder to reason
 * about. */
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

    safety_reset(&s_safety);

    s_snap.mode    = MACHINE_MODE_IDLE;
    s_snap.fault   = NULL;
    s_snap.shot_by = "time";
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
#if !CONFIG_PHILCOINO_SIM
    if (xTaskCreatePinnedToCore(scale_task, "scale", 2560, NULL,
                                SCALE_PRIO, NULL, SCALE_CORE) != pdPASS) {
        return ESP_ERR_NO_MEM;
    }
#endif

    return ESP_OK;
}
