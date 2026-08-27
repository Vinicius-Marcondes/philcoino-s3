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
/* Steam and cooldown: the boiler is meant to be hot.
 *
 * This was 130, which is EXACTLY the steam setpoint — and the two probes
 * converge as the boiler soaks (measured 1.75 C apart at rest), so a sustained
 * steam hold walked the bottom probe straight into its own ceiling. Nothing
 * throttled it either, because the override selector is disabled in steam mode.
 *
 * 140 because it is one vessel and one hazard: the top probe already sits at
 * 140, and there is no physical reason the bottom of the same boiler should be
 * held lower while the whole thing is legitimately at steam temperature. The
 * mechanical thermostat and thermal fuse remain the actual last line. */
#define SAFETY_STEAM_MAX_BREW_C   140.0f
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
/* Slightly above SAFETY_TEST_MAX_BREW_C so the relaxed-ceiling path is
 * distinguishable from the tight one at commissioning temperatures. With both
 * set to 40 the two are indistinguishable and a test cannot tell a working
 * mode-aware ceiling from a broken one. */
#define SAFETY_TEST_STEAM_MAX_BREW_C  45.0f

/* Commissioning limits for STEAM characterisation specifically.
 *
 * Commanding a setpoint of 115 C is a request; a fault is a guarantee. These
 * arm a hard 125 C backstop so an untuned loop on the fast element-side probe
 * latches well short of 140 rather than being trusted not to get there. This
 * project's thermal predictions have been wrong by as much as 15 C.
 *
 * Swap back to SAFETY_LIMITS_DEFAULT before running at the real setpoint. */
#define SAFETY_COMMISSION_MAX_STEAM_C  125.0f

/* Line pressure ceiling.
 *
 * The transducer saturates at 13.79 bar (200 psi), so the ceiling has to sit
 * below that or an over-pressure would simply stop being visible — the reading
 * would flatten out and this check would never fire. 12 leaves margin for the
 * reading to still be climbing when it trips.
 *
 * PROVISIONAL, and it must be checked against the machine's OPV. A mechanical
 * over-pressure valve dumps back to the tank somewhere around 10-12 bar on
 * most consumer machines; if this ceiling sits above the OPV it can never be
 * reached and the interlock is decorative. Measure the blind-basket peak and
 * set this below it. */
#define SAFETY_MAX_PRESSURE_BAR   12.0f

/* How long over the ceiling before it latches.
 *
 * Not instant, deliberately. Wetting a dry puck produces a genuine spike as
 * the basket seals, and faulting a good shot is a worse failure than a second
 * of high pressure against a vessel whose OPV is the real backstop. The
 * pump-side taper is already easing power off throughout this window — the
 * fault is for the case where the taper is not winning. */
#define SAFETY_OVERPRESSURE_MS    1500u

/* Commissioning value, so the interlock can be proven at pressures the machine
 * makes easily rather than by deliberately over-pressurising it. */
#define SAFETY_TEST_MAX_PRESSURE_BAR  3.0f

typedef struct {
    float brew_max_c;        /* brew probe, in idle/brew modes  */
    float brew_max_steam_c;  /* brew probe, when the boiler is
                                legitimately hot (steam/cooldown) */
    float steam_max_c;       /* steam probe, all modes          */
    float pressure_max_bar;  /* line pressure, all modes        */
} safety_limits_t;

#define SAFETY_LIMITS_DEFAULT ((safety_limits_t){          \
    .brew_max_c       = SAFETY_BREW_MAX_BREW_C,            \
    .brew_max_steam_c = SAFETY_STEAM_MAX_BREW_C,           \
    .steam_max_c      = SAFETY_MAX_STEAM_C,                \
    .pressure_max_bar = SAFETY_MAX_PRESSURE_BAR })

#define SAFETY_LIMITS_TEST ((safety_limits_t){             \
    .brew_max_c       = SAFETY_TEST_MAX_BREW_C,            \
    .brew_max_steam_c = SAFETY_TEST_STEAM_MAX_BREW_C,      \
    .steam_max_c      = SAFETY_TEST_MAX_STEAM_C,           \
    .pressure_max_bar = SAFETY_TEST_MAX_PRESSURE_BAR })

/* For the 115 C steam characterisation runs — see SAFETY_COMMISSION_MAX_STEAM_C.
 * Brew mode keeps its normal 100 C ceiling; only the hot-boiler paths are
 * pulled down to 125. */
#define SAFETY_LIMITS_STEAM_COMMISSION ((safety_limits_t){ \
    .brew_max_c       = SAFETY_BREW_MAX_BREW_C,            \
    .brew_max_steam_c = SAFETY_COMMISSION_MAX_STEAM_C,     \
    .steam_max_c      = SAFETY_COMMISSION_MAX_STEAM_C,     \
    .pressure_max_bar = SAFETY_MAX_PRESSURE_BAR })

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
    /* Two distinct questions that used to share one field.
     *
     * boiler_hot answers "is the boiler legitimately above brew temperature?"
     * and selects the relaxed brew-probe ceiling. True in steam AND cooldown —
     * a cooling boiler is still hot, and judging it against the 100 C brew
     * ceiling is exactly the bug cooldown exists to fix.
     *
     * steam_mode answers "is the operator steaming?" and drives nothing but the
     * forgotten-steam dwell. Cooldown must not advance that clock. */
    bool     boiler_hot;
    bool     steam_mode;
    bool     heating;     /* heater duty > 0 — enables the runaway check */
    float    duty;        /* commanded heater duty, 0.0 .. 1.0 */

    /* Line pressure. pressure_ok false means there is no usable reading —
     * no transducer fitted, unplugged, or out of electrical range.
     *
     * A MISSING PRESSURE SENSOR IS NOT A FAULT. It is the state most of this
     * machine's life was spent in, and the heater interlocks that actually
     * protect anything do not depend on it. What it does do is disarm pressure
     * control, which machine.c handles. So the overpressure check is simply
     * skipped when the reading is absent. */
    bool     pressure_ok;
    float    pressure_bar;

    uint32_t now_ms;
} safety_input_t;

/* Runaway: the heater has been near full power for this long without the
 * boiler rising meaningfully. Catches a detached probe reading a plausible
 * but wrong temperature while the element cooks — the failure that an
 * open-circuit check cannot see. */
#define SAFETY_RUNAWAY_MS        120000u
#define SAFETY_RUNAWAY_DUTY      0.95f
#define SAFETY_RUNAWAY_MIN_RISE  5.0f

/* Steam left on and unused. Fifteen minutes, not ten: the dwell is on TIME IN
 * STEAM MODE rather than on idleness, so ten was cutting real milk sessions
 * short with a fault that exists to catch an abandoned machine. Published on
 * the wire as steam_timeout_s (see api/json.c) so no UI restates the figure. */
#define SAFETY_STEAM_IDLE_MS     900000u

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

    /* Overpressure dwell — when the reading first went over the ceiling. */
    uint32_t over_since_ms;
    bool     over_running;
} safety_state_t;

void safety_reset(safety_state_t *s);

/* Returns a stable, static fault code string, or NULL when healthy.
 * Never allocates. Codes match the table in docs/03-api.md. */
const char *safety_check(safety_state_t *s, const safety_input_t *in,
                         const safety_limits_t *lim);

#endif /* PHILCOINO_SAFETY_H */
