/* Sensor interlocks.
 *
 * PURE C, no ESP-IDF — host-tests/ compiles this directly, because this is the
 * code that decides whether the heater is allowed to run and it must be
 * exhaustively testable off-hardware.
 *
 * This module only DECIDES. Latching, mode changes and actually cutting the
 * outputs stay in machine.c, which owns that state. See docs/02-firmware.md.
 *
 * M1 covers everything the thermocouples alone can detect. M2 adds the
 * heater-related interlocks (runaway, steam-forgotten, watchdog).
 */

#ifndef PHILCOINO_SAFETY_H
#define PHILCOINO_SAFETY_H

#include <stdbool.h>
#include <stdint.h>

/* Absolute cutoffs. Deliberately above any usable setpoint and far below
 * anything dangerous — see the interlock table in docs/02-firmware.md.
 * Offsets are clamped to +/-20 C, so no offset can hide a real overtemp. */
#define SAFETY_MAX_BREW_C        110.0f
#define SAFETY_MAX_STEAM_C       165.0f

/* Probes are FTARB03-K, rated 250 C. Past 300 C the sensor is broken. */
#define SAFETY_IMPLAUSIBLE_MAX_C 300.0f
/* An espresso machine indoors is never at or below freezing. */
#define SAFETY_IMPLAUSIBLE_MIN_C 0.0f
/* The boiler cannot physically move this fast between 250 ms samples. */
#define SAFETY_MAX_JUMP_C        50.0f
/* Two seconds without a good read means we are flying blind. */
#define SAFETY_STALE_MS          2000u

typedef struct {
    float    brew_c;      /* offset-corrected */
    float    steam_c;
    bool     brew_open;   /* MAX6675 D2, or the reading was not valid */
    bool     steam_open;
    bool     read_ok;     /* the transaction itself succeeded */
    uint32_t now_ms;
} safety_input_t;

typedef struct {
    uint32_t last_good_ms;
    float    last_brew_c;
    float    last_steam_c;
    bool     have_last;   /* false until the first good sample */
    bool     started;     /* false until the first check, so stale needs a baseline */
} safety_state_t;

void safety_reset(safety_state_t *s);

/* Returns a stable, static fault code string, or NULL when healthy.
 * Never allocates. Codes match the table in docs/03-api.md. */
const char *safety_check(safety_state_t *s, const safety_input_t *in);

#endif /* PHILCOINO_SAFETY_H */
