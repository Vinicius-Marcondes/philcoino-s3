/* Steam water fill — inject water into the boiler while steaming.
 *
 * PURE C, no ESP-IDF: host-tests/ compiles this directly. machine.c owns the
 * actuator, the clock and the safety decisions; this file only answers "should
 * the pump be running right now, and at what percentage".
 *
 * ---------------------------------------------------------------------------
 * PORTED FROM GAGGIUINO, where the community calls it DreamSteam.
 *
 *   https://github.com/Zer0-bit/gaggiuino
 *   src/functional/just_do_coffee.cpp - steamCtrl(), branch release/stm32-blackpill
 *   Licensed CC BY-NC 4.0 - attribution required, non-commercial only.
 *
 * Upstream is eight lines, guarded by a compile-time -DDREAM_STEAM_DISABLED:
 *
 *   if (currentState.smoothedPressure < activeSteamPressure_) setPumpToRawValue(3);
 *   else setPumpOff();
 *
 * with activeSteamPressure_ = 2.0 bar. Boiler hot, pressure low, run the pump
 * at 3 %. That is the whole mechanism.
 * ---------------------------------------------------------------------------
 *
 * WHAT IT DOES AND DOES NOT FIX. Injecting cold water cannot RAISE steam
 * pressure - short term it lowers boiler temperature and therefore pressure.
 * What it buys is not running out of water: the element stays submerged and
 * there is mass left to boil. On an 850 W element that has to supply ~2.2 MJ/kg
 * of latent heat, a sag that is heat-limited rather than water-limited gets
 * slightly worse for the first seconds. docs/01-hardware.md already records
 * that steam capacity here is a property of the machine.
 *
 * FOUR DEVIATIONS from the original, all forced by this machine:
 *
 *  1. THE 2.0 BAR THRESHOLD IS NOT COPIED. It is a saturation-pressure
 *     statement about upstream's ~155 C steam setpoint, where saturated steam
 *     sits near 4.3 bar gauge. Ours is 130 C, where it sits at ~1.7 bar -
 *     BELOW their trigger. Copied verbatim it would inject into a sealed, idle,
 *     perfectly happy boiler. steam_fill_on_bar is config, and has to be
 *     measured: read pressure sealed at setpoint, then with the steam tap open
 *     and steaming, and put the threshold between the two.
 *
 *  2. THE PRESSURE READING IS CONTAMINATED WHILE THE PUMP RUNS. The transducer
 *     is teed into the pipe between pump and boiler, so during a dose it reads
 *     pump DISCHARGE, not boiler pressure. A bare "if (pressure < threshold)
 *     pump on" trips its own trigger and chatters, delivering nothing. So a
 *     dose runs for a fixed time and is followed by a mandatory settle window;
 *     only a pump-free reading is believed. See docs/01-hardware.md.
 *
 *  3. THE DOSE PERCENTAGE BYPASSES config_resolve_pump_pct(). pump_min_pct is
 *     50 and that helper raises anything non-zero up to it, which would turn a
 *     3 % trickle into a 50 % flush. Under PSM a low percentage is fewer
 *     FULL-energy strokes rather than weak ones, so 3 % is ~1.8 strokes/s and
 *     about 0.4 ml/s of real water. machine.c also publishes min_pct = 0 to
 *     pump_task for the duration of a dose, because its overpressure taper
 *     floors sub-minimum percentages to zero.
 *
 *  4. A BOUNDED SESSION BUDGET, which upstream does not have. There is no
 *     water-level sensor and no tank sensor on this machine - pins.h is the
 *     whole map - so nothing else stops the pump emptying the tank into a
 *     boiler that is boiling it away. steam_fill_max_s caps cumulative dose
 *     time per steam session; when it is spent, injection latches off for the
 *     rest of the session. NOT a fault: steaming carries on, just unassisted.
 *
 * One upstream condition is dropped: their "temperature above setpoint turns
 * everything off" would forbid injecting exactly while the PID holds AT
 * setpoint, which is when steaming happens. The temperature gate here is a
 * floor, not a window; the 140 C ceilings and the overpressure interlock in
 * safety.c stand in for their steamThreshold_ cut.
 */

#ifndef PHILCOINO_STEAM_FILL_H
#define PHILCOINO_STEAM_FILL_H

#include <stdbool.h>
#include <stdint.h>

#include "config.h"

/* How long the pressure reading must be pump-free before it is believed.
 *
 * Deviation 2. This is dead time bought deliberately: the line between pump and
 * boiler has to bleed back down to boiler pressure through the same restriction
 * the pump was pushing against. 2 s is eight control ticks at CTRL_PERIOD_MS,
 * and generous rather than measured - shorten it only against a logged trace
 * showing the reading actually settles sooner. */
#define STEAM_FILL_SETTLE_MS  2000u

/* How far below the steam setpoint still counts as "hot enough to be steaming".
 *
 * Without this gate the pressure trigger fires all the way up from cold - a
 * cold boiler reads low pressure for the obvious reason - and the whole session
 * budget is spent before there is any steam. Paired with the pressure gate it
 * is also what distinguishes the two states that matter: boiler hot and
 * pressure low means the steam tap is OPEN, because a sealed boiler at
 * temperature sits at its saturation pressure. */
#define STEAM_FILL_HOT_BAND_C  15.0f

typedef struct {
    bool     in_session;        /* steam mode was already active last tick     */
    bool     dosing;            /* pump on right now                          */
    uint32_t phase_started_ms;  /* start of the current dose, or of the settle */
    uint32_t spent_ms;          /* cumulative dose time this steam session     */
    bool     budget_spent;      /* latched off for the rest of the session     */
} steam_fill_t;

/* Clears the session: budget, phase and latch. Called on entering or leaving
 * steam mode, so a budget is per session rather than per boot. */
void steam_fill_reset(steam_fill_t *s);

/* The pump percentage to command: cfg->steam_fill_pct while a dose is running,
 * 0 otherwise. Pure decision — no actuation, no clock of its own, and no
 * opinion about the heater.
 *
 * steam_mode false resets the state and returns 0, so machine.c can call this
 * unconditionally every tick.
 *
 * pressure_ok false returns 0 and starts no dose. Deliberate: without a reading
 * this would be a bare timer pumping into a vessel that may be sealed, which is
 * how you overpressurise. Same shape as pump_task dropping to open loop when
 * the transducer goes away — losing the sensor is a state, not a fault. */
uint8_t steam_fill_update(steam_fill_t *s, const philcoino_config_t *cfg,
                          uint32_t now_ms, bool steam_mode,
                          bool pressure_ok, float pressure_bar,
                          float steam_c, float steam_setpoint_c);

/* Cumulative dose time this session, in seconds. Telemetry only.
 *
 * Credited at the END of each dose, not per tick, so it steps rather than
 * ramps. The budget is still enforced exactly — a dose that would cross
 * steam_fill_max_s is cut short at the crossing. */
float steam_fill_spent_s(const steam_fill_t *s);

#endif /* PHILCOINO_STEAM_FILL_H */
