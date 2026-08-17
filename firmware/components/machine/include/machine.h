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
#include "sdkconfig.h"

typedef enum {
    MACHINE_MODE_IDLE = 0,
    MACHINE_MODE_BREW,
    MACHINE_MODE_STEAM,
    MACHINE_MODE_FAULT,
    /* Open-loop heater at a fixed duty, for step tests and for driving a known
     * power while exercising interlocks. Time-limited and self-cancelling; the
     * controller is bypassed but the safety layer is NOT. */
    MACHINE_MODE_MANUAL,
} machine_mode_t;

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
    uint8_t        pump_pct;

    float          weight_g;
    float          flow_gs;

    bool           shot_active;
    uint32_t       shot_elapsed_ms;
    const char    *shot_by;      /* "weight" | "time" */
    float          shot_target;
} machine_snapshot_t;

typedef enum {
    MACHINE_CMD_SET_MODE = 0,
    MACHINE_CMD_SET_PUMP,
    MACHINE_CMD_CLEAR_FAULT,
    MACHINE_CMD_TARE,
    MACHINE_CMD_MANUAL_DUTY,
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
    };
} machine_cmd_t;

/* Starts the control and heater tasks pinned to core 0. Call after
 * config_store_init(). */
esp_err_t machine_start(void);

/* Guarded copy of current state. Cheap, safe from any task or core. */
void machine_get_snapshot(machine_snapshot_t *out);

/* Queue a command for the control task. Returns ESP_ERR_TIMEOUT if the queue
 * is full, which should not happen at API rates. */
esp_err_t machine_post_command(const machine_cmd_t *cmd);

/* Re-read settings from the config store. Called after a successful PATCH so
 * a new setpoint takes effect without a reboot. */
void machine_config_changed(void);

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
