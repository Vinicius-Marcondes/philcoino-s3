/* PID controller — the pure half.
 *
 * pid_step() has no ESP-IDF dependency so host-tests/ can run it against a
 * plant model. The vtable wrapper that reads gains from config lives in the
 * same .c file behind ESP_PLATFORM.
 *
 * Gains are in CONTINUOUS-TIME units and discretised by the measured dt:
 *   kp   duty per °C
 *   ki   duty per (°C·s)
 *   kd   duty per (°C/s)
 * so changing the loop rate does not silently retune the controller. Hobby PID
 * code that uses per-sample gains forces a manual rescale of ki and kd whenever
 * the rate changes; that is a bug waiting to happen, not a convention.
 */

#ifndef PHILCOINO_TEMP_PID_H
#define PHILCOINO_TEMP_PID_H

#include <stdbool.h>

typedef struct {
    float kp;
    float ki;
    float kd;
} pid_gains_t;

void pid_set_gains(const pid_gains_t *g);
void pid_reset_state(void);

/* One control step. Returns heater duty, 0.0–1.0.
 *
 * feed_forward is added outside the integral, so a known load (cold water from
 * the pump) does not have to be discovered through error and cannot wind up. */
float pid_step(float setpoint_c, float measured_c, float dt_s, float feed_forward);

/* As pid_step(), but told the ceiling that will actually be applied.
 *
 * The steam override can cap duty well below 1.0 for minutes during a cold
 * start. Plain pid_step() sees its own output sitting under 1.0, concludes it
 * is not saturated, and integrates freely the whole time — while the duty the
 * boiler actually receives is externally capped. Classic windup against an
 * external limiter, and on the real machine it overshot to 98 C against a
 * 100 C cutoff and then held 2.4 C above setpoint.
 *
 * Pass the same limit the caller is about to apply. Anti-windup then measures
 * saturation against the REAL ceiling rather than an imaginary one. */
float pid_step_limited(float setpoint_c, float measured_c, float dt_s,
                       float feed_forward, float out_limit);

/* OVERRIDE SELECTOR: how much duty a probe's remaining headroom will permit.
 *
 * Returns 1.0 with a full band of headroom, ramping linearly to 0.0 at the
 * ceiling. The caller takes min(pid, this). Self-balancing: throttling shrinks
 * the gradient, so warm-up slows down instead of faulting.
 *
 * Measured on the real machine: at full duty the element-side probe runs up to
 * 68 C ahead of the boiler. Steam reached its 140 C ceiling while brew was
 * still 20 C below a 93 C setpoint, so brew mode could never reach setpoint —
 * the steam interlock tripped first, every time. The PID was blameless; it
 * simply had no way to know about the other probe. */
float pid_headroom_limit(float probe_c, float ceiling_c, float band_c);

/* Applied to whichever probe the active mode is NOT controlling.
 *
 * The controlled probe deliberately gets no limiter: a second controller
 * fighting the PID over the same variable is exactly the mess this avoids.
 * Overshoot on the controlled probe is a tuning problem.
 *
 * Takes the ceilings ACTUALLY ARMED rather than reading the compiled-in
 * defaults: with a commissioning set armed at 125 and this function still
 * aiming at 140, the throttle would not begin easing until after the fault had
 * already tripped — inert exactly when it is most needed.
 *
 * Returns the ceiling on duty for the current mode. Pure — no config, no
 * hardware — so the branch is host-testable. pid_update() is compiled only on
 * target and had no coverage at all. */
float pid_uncontrolled_limit(bool steam_mode,
                             float brew_c,  float brew_ceiling_c,
                             float steam_c, float steam_ceiling_c);

/* Proportional band for the STEAM probe, throttled while BREWING.
 *
 * Sized from hardware, not from the model — which under-predicted peak steam
 * twice. At 35 C the real machine peaked at 136.75 C against a 140 C ceiling:
 * only 3.2 C of margin, because the gradient keeps widening for 15-20 s AFTER
 * duty is cut. The model said 121.9 C.
 *
 * 65 C starts throttling much earlier and costs about 40 s of warm-up. On a
 * boiler that takes minutes anyway, that is a good trade for not tripping. */
#define PID_STEAM_BAND_C  65.0f

/* Proportional band for the BREW probe, throttled while STEAMING.
 *
 * Much narrower than PID_STEAM_BAND_C, and the asymmetry is physical rather
 * than arbitrary. Brewing has the steam probe racing 68 C AHEAD, so throttling
 * must start far out. Steaming has the brew probe LAGGING, arriving slowly from
 * below — a 65 C band would begin throttling at 75 C and cripple every warm-up.
 *
 * PROVISIONAL. To be set from the brew-probe trail measured during the 115 C
 * characterisation runs, not from this guess. */
#define PID_BREW_BAND_C   15.0f

#endif /* PHILCOINO_TEMP_PID_H */
