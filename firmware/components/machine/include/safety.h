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

/* Over-temperature cutoffs are MODE-AWARE.
 *
 * The bottom (brew) probe legitimately gets hot while steaming, so a single
 * fixed brew limit would false-trip during normal steam use. Brewing is held
 * to a tight limit; steaming allows the bottom probe higher while the steam
 * probe keeps its own ceiling either way.
 *
 * Offsets are clamped to +/-20 C, so no offset can hide a real overtemp. */
#define SAFETY_BREW_MAX_BREW_C    100.0f   /* idle and brew modes */
#define SAFETY_STEAM_MAX_BREW_C   130.0f   /* steam mode: the boiler is meant to be hot */
#define SAFETY_MAX_STEAM_C        140.0f   /* steam probe, all modes */

/* Commissioning values. Let every cutoff be proven on a barely-warm boiler
 * instead of by deliberately overheating one. Swap SAFETY_LIMITS_DEFAULT for
 * SAFETY_LIMITS_TEST in machine.c while testing interlocks, then swap back. */
#define SAFETY_TEST_MAX_BREW_C     40.0f
/* NOTE when commissioning: the steam probe sits beside the element and climbs
 * ~7x faster than the brew probe, so with these two values close together the
 * steam cutoff always trips first and the brew ceiling is unreachable. To
 * exercise the BREW cutoff specifically, raise this well above it (120 worked)
 * so the two can be isolated. */
#define SAFETY_TEST_MAX_STEAM_C    50.0f

typedef struct {
    float brew_max_c;        /* brew probe, in idle/brew modes */
    float brew_max_steam_c;  /* brew probe, in steam mode      */
    float steam_max_c;       /* steam probe, all modes         */
} safety_limits_t;

#define SAFETY_LIMITS_DEFAULT ((safety_limits_t){          \
    .brew_max_c       = SAFETY_BREW_MAX_BREW_C,            \
    .brew_max_steam_c = SAFETY_STEAM_MAX_BREW_C,           \
    .steam_max_c      = SAFETY_MAX_STEAM_C })

#define SAFETY_LIMITS_TEST ((safety_limits_t){             \
    .brew_max_c       = SAFETY_TEST_MAX_BREW_C,            \
    .brew_max_steam_c = SAFETY_TEST_MAX_BREW_C,            \
    .steam_max_c      = SAFETY_TEST_MAX_STEAM_C })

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
    bool     zc_lost;     /* mains zero-cross signal has stopped */
    bool     pumping;     /* pump commanded above zero */
    bool     steam_mode;  /* selects which brew-probe ceiling applies */
    bool     heating;     /* heater duty > 0 — enables the runaway check */
    float    duty;        /* commanded heater duty, 0.0 .. 1.0 */
    uint32_t now_ms;
} safety_input_t;

/* Runaway: the heater has been near full power for this long without the
 * boiler rising meaningfully. Catches a detached probe reading a plausible
 * but wrong temperature while the element cooks — the failure that an
 * open-circuit check cannot see. */
#define SAFETY_RUNAWAY_MS        120000u
#define SAFETY_RUNAWAY_DUTY      0.95f
#define SAFETY_RUNAWAY_MIN_RISE  5.0f

/* Steam left on and unused. */
#define SAFETY_STEAM_IDLE_MS     600000u

typedef struct {
    uint32_t last_good_ms;
    float    last_brew_c;
    float    last_steam_c;
    bool     have_last;   /* false until the first good sample */
    bool     started;     /* false until the first check, so stale needs a baseline */

    /* Runaway tracking: when high duty began, and the temperature then. */
    uint32_t hot_since_ms;
    float    hot_since_c;
    bool     hot_running;

    /* Steam-mode dwell. */
    uint32_t steam_since_ms;
    bool     steam_running;
} safety_state_t;

void safety_reset(safety_state_t *s);

/* Returns a stable, static fault code string, or NULL when healthy.
 * Never allocates. Codes match the table in docs/03-api.md. */
const char *safety_check(safety_state_t *s, const safety_input_t *in,
                         const safety_limits_t *lim);

#endif /* PHILCOINO_SAFETY_H */
