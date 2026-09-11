/* Pressure setpoint ramps — interpolating a target over time.
 *
 * PURE C, no ESP-IDF: host-tests/ compiles this directly. It answers exactly
 * one question — "given a start value, an end value, a duration and a curve,
 * what is the target right now" — and knows nothing about shots, phases or
 * pumps. machine.c supplies the clock.
 *
 * ---------------------------------------------------------------------------
 * PORTED FROM GAGGIUINO, and deliberately so — the operator asked for the same
 * control system rather than a new one.
 *
 *   https://github.com/Zer0-bit/gaggiuino
 *   lib/Common/utils.{h,cpp} and lib/Common/profiling_phases.{h,cpp},
 *   branch release/stm32-blackpill
 *   Licensed CC BY-NC 4.0 — attribution required, non-commercial only.
 *
 * pressure_curve_t is their TransitionCurve; ramp_map() is their mapRange();
 * ramp_target() is Phase::getTarget(). The easing exponent 1.675 is theirs.
 * ---------------------------------------------------------------------------
 *
 * WHY THIS EXISTS AT ALL. docs/05-control.md argued for a long time that a
 * ramp was redundant here, because the control law's proportional term already
 * ramps rather than stepping, and it left an explicit revisit condition:
 * "if a real shot shows the step channelling". A real shot did. With the
 * target stepping from atmosphere to 6.5 bar, pump_pct_for_pressure() sees
 * 6.2 bar of error, takes its saturating branch, and drives the pump at full
 * duty — the pressure climbed 0.8 to 6.46 bar inside a single 250 ms sample.
 * The proportional term is a ramp only when the error is small; ramping the
 * TARGET is what keeps it small.
 *
 * TWO DEVIATIONS from the original:
 *
 *  1. No Transition/Phase structs, no profile vector. Gaggiuino walks a
 *     std::vector<Phase> with a profiler object; this machine has three fixed
 *     phases picked off a clock (see shot.h), so a curve and a duration is the
 *     whole of what has to cross the boundary. Adding their object graph to
 *     carry two floats would be the tail wagging the dog.
 *  2. Rounding is left out. mapRange() rounds to a caller-supplied number of
 *     decimals, which exists for their display code; the value here feeds a
 *     control law and quantising a setpoint only adds steps for the loop to
 *     chase.
 *
 * KEEP THE ENUM ORDERING. The numeric value is what config stores and what the
 * API carries, so re-ordering it silently remaps every saved setting.
 */

#ifndef PHILCOINO_PRESSURE_RAMP_H
#define PHILCOINO_PRESSURE_RAMP_H

#include <stdint.h>

/* Gaggiuino's TransitionCurve, same order and therefore the same numbering. */
typedef enum {
    RAMP_EASE_IN_OUT = 0,
    RAMP_EASE_IN     = 1,
    RAMP_EASE_OUT    = 2,
    RAMP_LINEAR      = 3,
    RAMP_INSTANT     = 4,
} pressure_curve_t;

#define RAMP_CURVE_MAX RAMP_INSTANT

/* Shape a 0..1 progress fraction. Out-of-range input is clamped, and an
 * unrecognised curve falls through to EASE_IN_OUT exactly as upstream's
 * percentageWithTransition() does. */
float ramp_shape(float pct, pressure_curve_t curve);

/* Interpolate from `start` to `end` over `duration_s`, `elapsed_s` in.
 *
 * Returns `end` when the duration is zero or negative, when the curve is
 * INSTANT, and once elapsed has run past the duration — so a caller can hand
 * this a phase clock that keeps counting and stop thinking about the boundary.
 */
float ramp_target(float start, float end, float elapsed_s, float duration_s,
                  pressure_curve_t curve);

#endif /* PHILCOINO_PRESSURE_RAMP_H */
