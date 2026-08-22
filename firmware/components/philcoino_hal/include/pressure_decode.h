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
 *   150 mV  = 0.30 V at the sensor. Below its 0.5 V live zero, so: unpowered,
 *             signal wire off, or the divider's lower leg shorted. The live
 *             zero is what makes a disconnected sensor detectable at all.
 *   2400 mV = 4.80 V at the sensor, i.e. past the 4.5 V full-scale rail.
 *             Over-range, or the divider's lower leg has gone open circuit.
 *
 * Full scale itself is 2250 mV, comfortably inside the window — a genuinely
 * saturated sensor still reads as plausible, and the overpressure interlock is
 * what handles that. This check is only for a sensor that is electrically
 * wrong. */
#define PRESSURE_MV_MIN 150
#define PRESSURE_MV_MAX 2400

/* False when the reading cannot have come from a working sensor. Not a fault:
 * a dead pressure sensor is a state, not a hazard. The caller falls back to
 * open-loop pump control and reports pressure as null. */
bool pressure_mv_plausible(int mv);

/* mV at the pin -> bar. offset_mv and scale_mv_bar come from config.
 *
 * NEGATIVE RESULTS ARE RETURNED AS-IS. A zero that is 5 mV out reads -0.03 bar
 * at rest, and clamping that away would hide exactly the miscalibration the
 * number exists to reveal — the same reasoning that lets the scale report
 * negative weight. */
float pressure_bar_from_mv(int mv, float offset_mv, float scale_mv_bar);

#endif /* PHILCOINO_PRESSURE_DECODE_H */
