/* Philcoino settings.
 *
 * This header and config.c are PURE C with no ESP-IDF dependency, so the
 * clamping rules can be unit-tested natively in host-tests/. NVS persistence
 * lives separately in config_store.{c,h}.
 *
 * Field names and semantics are defined by docs/03-api.md. That document is
 * the contract — if this and the doc disagree, the doc wins.
 */

#ifndef PHILCOINO_CONFIG_H
#define PHILCOINO_CONFIG_H

#include <stdbool.h>
#include <stdint.h>

/* Hard limits. These are enforced by config_clamp() and are not user-settable.
 * The pump cap is additionally enforced in the dimmer driver, so no API path
 * can exceed it even if this layer were bypassed. */
#define PHILCOINO_PUMP_CAP_MAX_PCT   90

#define PHILCOINO_BREW_SETPOINT_MIN  20.0f
#define PHILCOINO_BREW_SETPOINT_MAX  96.0f    /* 4 C under the 100 C brew cutoff */
#define PHILCOINO_STEAM_SETPOINT_MIN 100.0f
#define PHILCOINO_STEAM_SETPOINT_MAX 137.0f   /* 3 C under the 140 C steam cutoff */
#define PHILCOINO_OFFSET_ABS_MAX     20.0f

typedef struct {
    float   brew_setpoint_c;
    float   steam_setpoint_c;
    float   brew_offset_c;      /* subtracted from the raw bottom sensor  */
    float   steam_offset_c;     /* subtracted from the raw top sensor     */
    uint8_t pump_cap_pct;       /* hard ceiling, never above 90           */
    uint8_t pump_min_pct;       /* below this the ULKA buzzes, no flow    */
    uint8_t preinfusion_pct;
    float   preinfusion_s;
    uint8_t extract_pct;
    float   shot_target_g;
    float   shot_target_s;
    float   scale_factor;       /* HX711 counts per gram                  */
    int32_t scale_offset;       /* tare, in raw counts                    */
    float   stop_lead_g;        /* stop early to allow for drip           */

    /* PID gains, continuous-time units — see temp_pid.h. In config rather than
     * compiled in, so tuning does not need a reflash per iteration. */
    float   pid_kp;             /* duty per °C          */
    float   pid_ki;             /* duty per (°C·s)      */
    float   pid_kd;             /* duty per (°C/s)      */
    float   pid_kff;            /* duty per unit pump   */
} philcoino_config_t;

/* Factory defaults.
 *
 * Note which fields are deliberately NOT the example values in docs/03-api.md:
 * the two offsets, scale_factor and stop_lead_g are per-machine calibration
 * results, so they default to "uncalibrated" rather than to someone else's
 * measurements. The doc's example response shows a calibrated machine. */
void config_set_defaults(philcoino_config_t *cfg);

/* Force every field into its legal range. Idempotent. Always called after
 * loading from NVS and after applying any PATCH, so a corrupt or hand-edited
 * blob cannot put the machine into an unsafe state. */
void config_clamp(philcoino_config_t *cfg);

/* Resolve a requested pump percentage against the configured window.
 *
 *   0                    -> 0      (off is off)
 *   0 < pct < min        -> min    (below min the pump buzzes without pumping,
 *                                   so honour the intent rather than the number)
 *   min <= pct <= cap    -> pct
 *   pct > cap            -> cap
 */
uint8_t config_resolve_pump_pct(const philcoino_config_t *cfg, int pct);

#endif /* PHILCOINO_CONFIG_H */
