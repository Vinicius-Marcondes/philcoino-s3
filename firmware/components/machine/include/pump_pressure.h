/* Pressure-controlled pump — the control law.
 *
 * PURE C, no ESP-IDF: host-tests/ compiles this directly. machine.c owns the
 * actuator, the clock and the safety decisions; this file only answers "what
 * percentage should the pump be at right now".
 *
 * ---------------------------------------------------------------------------
 * PORTED FROM GAGGIUINO, and deliberately so — the operator asked for the same
 * control system rather than a new one.
 *
 *   https://github.com/Zer0-bit/gaggiuino
 *   src/peripherals/pump.cpp, branch release/stm32-blackpill
 *   Licensed CC BY-NC 4.0 — attribution required, non-commercial only.
 *
 * kalman1_* is a port of denyssene/SimpleKalmanFilter (MIT), which Gaggiuino
 * uses to smooth pressure and flow.
 * ---------------------------------------------------------------------------
 *
 * IT IS NOT A PID, and that is the point. A vibratory pump against a puck is
 * badly served by integral action: puck resistance changes through the shot,
 * so an integrator spends the whole extraction chasing a moving plant. What
 * Gaggiuino does instead is model the pump — flow per stroke as a function of
 * pressure — and compute the stroke rate that sustains the flow already
 * happening, then add a proportional nudge toward the target. Feed-forward
 * from a plant model, with a small correction. See docs/05-control.md.
 *
 * FOUR DEVIATIONS from the original, all forced by this machine:
 *
 *  1. 60 Hz mains, not 50, so max_clicks_per_second is 60 and fpc_multiplier
 *     is 1.0 where Gaggiuino's default is 1.2.
 *  2. flow_per_click_at_zero is per-pump and lives in config. Gaggiuino
 *     defaults to 0.2225 ml for their ULKA; ours is a 48 W 110 V unit and the
 *     number has to be measured.
 *  3. The original's flow-per-click expression DIVIDES BY PRESSURE and is
 *     therefore NaN at exactly 0 bar. It survives only because sensor noise
 *     keeps the input off zero. Ours is algebraically identical and has no
 *     division at all — see pump_flow_per_click().
 *  4. Output is a fraction 0.0-1.0. Mapping that onto this pump's 50-90 %
 *     window is machine.c's job, not this file's.
 */

#ifndef PHILCOINO_PUMP_PRESSURE_H
#define PHILCOINO_PUMP_PRESSURE_H

#include <stdbool.h>
#include <stdint.h>

/* ---- one-dimensional Kalman filter (MIT, denyssene/SimpleKalmanFilter) ----
 *
 * An adaptive low-pass: the gain rises when the signal moves and falls when it
 * is steady, so it tracks a real pressure ramp without the lag a fixed EMA
 * would add. Lag is the expensive thing in this loop. */
typedef struct {
    float err_measure;
    float err_estimate;
    float q;
    float last_estimate;
    bool  primed;
} kalman1_t;

void  kalman1_init(kalman1_t *k, float err_measure, float err_estimate, float q);
float kalman1_update(kalman1_t *k, float measurement);

/* Gaggiuino's tunings, kept as-is. Pressure is the noisier signal and gets the
 * looser filter; modelled flow is derived from a click COUNT and is already
 * quantised, so it is smoothed harder. */
#define PUMP_KALMAN_PRESSURE_E_MEA 0.6f
#define PUMP_KALMAN_PRESSURE_E_EST 0.6f
#define PUMP_KALMAN_PRESSURE_Q     0.1f
#define PUMP_KALMAN_FLOW_E_MEA     0.1f
#define PUMP_KALMAN_FLOW_E_EST     0.1f
#define PUMP_KALMAN_FLOW_Q         0.01f

/* ---- the pump model ------------------------------------------------------ */

typedef struct {
    float flow_per_click_at_zero;  /* ml delivered per stroke at 0 bar       */
    int   max_clicks_per_second;   /* == mains frequency; 60 here            */
    float fpc_multiplier;          /* 60 / max_clicks_per_second             */
} pump_model_t;

/* mains_hz doubles as the maximum stroke rate: the ULKA's series diode means
 * one stroke per full mains cycle. */
void pump_model_init(pump_model_t *m, int mains_hz, float flow_at_zero);

/* Millilitres per stroke at a given pressure.
 *
 * A vibratory pump delivers less per stroke the harder it pushes, reaching
 * roughly nothing around 12-15 bar. That curve is the whole basis of the
 * controller: it is what converts "the flow I want" into "the stroke rate I
 * need", and it is why the same pump percentage means different things at
 * 2 bar and at 9 bar.
 *
 * Clamped to a small positive floor — the polynomial goes negative past full
 * scale, and a negative flow-per-click would inverted-sign the whole loop. */
float pump_flow_per_click(const pump_model_t *m, float pressure_bar);

/* ml/s delivered by a given stroke rate at a given pressure. */
float pump_flow(const pump_model_t *m, float cps, float pressure_bar);

/* The inverse: strokes per second needed for a target flow, capped at what the
 * pump can physically do. */
float pump_clicks_for_flow(const pump_model_t *m, float flow_mls, float pressure_bar);

/* CALIBRATION: the flow_per_click_at_zero that would have made a measured run
 * come out right.
 *
 * fpc() is AFFINE in flow_per_click_at_zero, with a slope that does not depend
 * on pressure:
 *
 *     fpc(p) = mult*(F0 - k0)  +  mult*(lead(p) - poly(p))
 *              \__ carries F0 __/   \__ pressure only __/
 *
 * so over a whole run of N strokes at ANY pressure trajectory, the modelled
 * volume moves by exactly mult*N per unit of F0. One subtraction inverts it:
 *
 *     F0_new = F0_now + (ml_measured - ml_modelled) / (N * mult)
 *
 * That is exact, not a linearisation, and it is why a calibration window needs
 * to record nothing about pressure beyond what the model already integrated.
 * Feed it the strokes counted over a window, the millilitres the model claimed
 * over that same window, and the millilitres actually delivered.
 *
 * Returns NaN when there is nothing to fit.
 *
 * One caveat, and it is the reason the floor exists: past roughly 12-15 bar
 * pump_flow_per_click() clamps at FPC_FLOOR_ML, and a clamped stroke does not
 * respond to F0 at all. A run containing those strokes breaks the affinity and
 * this fit under-corrects. Real windows sit under 10 bar, where nothing is
 * clamped. */
float pump_fit_flow_at_zero(const pump_model_t *m, uint32_t strokes,
                            float ml_modelled, float ml_measured);

/* ---- the controller ------------------------------------------------------ */

typedef struct {
    float pressure_bar;          /* smoothed                                 */
    float pressure_change_bar_s; /* d(smoothed)/dt — sign selects the coast  */
    float flow_mls;              /* smoothed, MODELLED from stroke count     */
} pump_sensor_t;

/* Returns the pump duty as a fraction, 0.0-1.0.
 *
 * flow_restriction_mls caps the answer at whatever stroke rate would deliver
 * that flow; <= 0 means no restriction. Flow profiling uses this same limit
 * when it hands over to the pressure loop near the pressure ceiling.
 *
 * target_bar of 0 means off, and returns 0. */
float pump_pct_for_pressure(const pump_model_t *m, float target_bar,
                            float flow_restriction_mls, const pump_sensor_t *st);

float pump_pct_for_flow(const pump_model_t *m, float target_flow, float pressure_limit, const pump_sensor_t *st);

#endif /* PHILCOINO_PUMP_PRESSURE_H */
