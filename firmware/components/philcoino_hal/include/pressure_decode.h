/* Pressure transducer scaling — the pure half.
 *
 * PURE C, no ESP-IDF: host-tests/ compiles this file directly. Same split as
 * max6675_decode.c against max6675.c — the ADC plumbing lives in
 * pressure_adc.c and never leaves the target build.
 *
 * The sensor is a 5 V transducer, 0.5-4.5 V over 0-200 psi (0-13.79 bar),
 * read through a 2:1 resistor divider because the ESP32-S3 is not 5 V
 * tolerant. Everything below works in millivolts AT THE ADC PIN, divider
 * included, so nothing downstream has to know the divider exists.
 *
 * Both calibration constants live in config rather than being compiled in —
 * the same shape as scale_offset / scale_factor. The divider's real ratio and
 * the sensor's real zero are per-machine, and trimming them over the API beats
 * a reflash per iteration. See docs/01-hardware.md.
 */

#ifndef PHILCOINO_PRESSURE_DECODE_H
#define PHILCOINO_PRESSURE_DECODE_H

#include <stdbool.h>

/* Sensor full scale. 200 psi, not the 300 psi variant the same seller lists. */
#define PRESSURE_SENSOR_FS_BAR        13.79f

/* Nominal calibration, for an EXACT 2:1 divider and a sensor whose zero sits
 * exactly at 0.5 V. Neither is exactly true of any real build, which is why
 * these are only the defaults:
 *
 *   span at sensor   (4500 - 500) mV / 13.79 bar = 290.06 mV/bar
 *   span at the pin  290.06 / 2                  = 145.03 mV/bar
 *   zero at the pin  500 / 2                     = 250 mV
 */
#define PRESSURE_NOMINAL_OFFSET_MV    250.0f
#define PRESSURE_NOMINAL_SCALE_MV_BAR 145.03f

/* Electrical plausibility, in mV at the pin. These bracket the SENSOR's legal
 * output, not the ADC's range, and they are deliberately wide:
 *
 *   50 mV   = 0.10 V at the sensor. A disconnected sensor (unpowered, signal
 *             wire off, or the divider's lower leg shorted) is pulled to ~0 mV
 *             by R2 — see docs/01-hardware.md. The 0.5 V live zero is what
 *             makes that detectable at all.
 *   2400 mV = 4.80 V at the sensor, i.e. past the 4.5 V full-scale rail.
 *             Over-range, or the divider's lower leg has gone open circuit.
 *
 * The floor was 150 mV, just under the nominal 250 mV zero, and that was too
 * close to the signal. Filling an empty line at 90 % pump, every stroke swings
 * the reading by hundreds of mV, and the troughs land BELOW the resting zero:
 * 148, 149 and 161 mV were captured on 2026-10-16 (shot 3) against a 229 mV
 * rest. That is real hydraulics, not a dead sensor — with back-pressure the
 * same transducer held 1135-1196 mV steady — but every trough read as "no
 * sensor", and every recipe shot died with sensor_lost 250 ms in. The capture
 * was 10 Hz telemetry, one pump-task sample in ten, so the true troughs may
 * sit lower still; PRESSURE_LOST_TICKS below is the backstop for that.
 *
 * 50 mV is about -1.1 bar against this machine's 209 mV zero: water cannot get
 * there. The ~0 mV disconnected reading is stated from the divider, not
 * measured — the unplug test in docs/06-roadmap.md has not yet been run on
 * hardware.
 *
 * Full scale itself is 2250 mV, comfortably inside the window — a genuinely
 * saturated sensor still reads as plausible, and the overpressure interlock is
 * what handles that. This check is only for a sensor that is electrically
 * wrong. */
#define PRESSURE_MV_MIN 50
#define PRESSURE_MV_MAX 2400

/* Consecutive implausible pump-task samples (10 ms each) before the sensor
 * counts as LOST. 5 = 50 ms, three strokes at 60 Hz.
 *
 * A disconnected sensor stays implausible; a ripple trough is one sample, and
 * the next stroke brings it back. Recipe shots used to latch on a single bad
 * sample, which made every trough the floor missed a shot-ending fault. One
 * tick of open loop for a trough is harmless; ending the shot is not. */
#define PRESSURE_LOST_TICKS 5

/* False when the reading cannot have come from a working sensor. Not a fault:
 * a dead pressure sensor is a state, not a hazard. The caller falls back to
 * open-loop pump control and reports pressure as null. */
bool pressure_mv_plausible(int mv);

/* Debounces pressure_mv_plausible() into "the sensor is gone". Call once per
 * sample with that sample's verdict; *bad_run is the caller's counter, zero to
 * start. True once PRESSURE_LOST_TICKS implausible samples arrive in a row,
 * and for as long as they keep coming. A single plausible sample resets it. */
bool pressure_lost_update(unsigned *bad_run, bool sample_ok);

/* mV at the pin -> bar. offset_mv and scale_mv_bar come from config.
 *
 * NEGATIVE RESULTS ARE RETURNED AS-IS. A zero that is 5 mV out reads -0.03 bar
 * at rest, and clamping that away would hide exactly the miscalibration the
 * number exists to reveal — the same reasoning that lets the scale report
 * negative weight. */
float pressure_bar_from_mv(int mv, float offset_mv, float scale_mv_bar);

#endif /* PHILCOINO_PRESSURE_DECODE_H */
