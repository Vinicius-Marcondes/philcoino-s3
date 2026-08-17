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

#endif /* PHILCOINO_TEMP_PID_H */
