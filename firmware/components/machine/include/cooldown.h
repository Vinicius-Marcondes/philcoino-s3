/* Cooldown — pump cold water through a steam-hot boiler until it can brew.
 *
 * PURE C, no ESP-IDF: host-tests/ compiles this directly. machine.c owns the
 * pump, the heater, the clock and the mode change; this file only answers "has
 * the boiler had enough water yet".
 *
 * NOT A PORT. Gaggiuino has no cooldown flush, so there is no upstream law to
 * diverge from here.
 *
 * THE PROBLEM IS THE COAST. The brew probe trails the water it sits in, so when
 * the pump stops the probe keeps falling towards a temperature the water has
 * already reached. Stopping when the probe reads setpoint therefore lands well
 * below it, and the old fixed 3 C margin could not fix that: the coast is not
 * a constant, it scales with how fast the boiler was falling at the moment the
 * pump stopped. A lag of L seconds behind a probe falling at r C/s leaves
 * about r * L still to come.
 *
 * So the stop is a PREDICTION, not a threshold:
 *
 *     stop when  brew_c + rate * lead_s  <=  target_c      (rate < 0)
 *
 * lead_s is that lag, as one config number. It is a derivative term in
 * everything but name, and the honest name for the whole thing is a one-shot
 * PD stop rule.
 *
 * WHY NOT A PID. The actuator is one-way — the pump can cool, nothing here can
 * heat — so there is no error to integrate on the far side of the target, and
 * an integral that cannot be driven back down only winds up. And the run is a
 * single approach of a minute or so, not a hold: there is no steady state for
 * an I term to remove. Brew mode's PID, which machine.c hands over to the
 * moment this stops, is what holds the setpoint afterwards — and if the
 * prediction undershoots, that PID simply reheats.
 *
 * WHY A FIXED PUMP PERCENTAGE. Tapering the pump near the target would land
 * more gently, but pump_min_pct floors anything non-zero at 50, so there is
 * little range to taper through, and it would be a second knob tuned against
 * the first. Revisit only if a logged run shows the prediction cannot land
 * within a couple of degrees at a fixed rate.
 */

#ifndef PHILCOINO_COOLDOWN_H
#define PHILCOINO_COOLDOWN_H

#include <stdbool.h>
#include <stdint.h>

/* Hard cap. Cooling ~25 C takes 100-200 ml on measured figures (three 8 s
 * pulses at 80% moved 13 C for ~170 ml), so 90 s is roughly double the worst
 * real case and should never be reached. */
#define COOLDOWN_MAX_MS       90000u
/* A cap alone is not a supervisor — the M5 lesson, applied without waiting to
 * relearn it. A pump running into a boiler that is not cooling means a dry
 * tank or a blocked line, and there is no reason to spend the full 90 s
 * finding that out. */
#define COOLDOWN_STALL_MS     20000u
#define COOLDOWN_STALL_DROP_C  2.0f

/* How far above setpoint the boiler has to be before a flush is worth STARTING.
 * The stop law needs no margin, but the probe lags the water both ways: a flush
 * started a few tenths over setpoint runs the pump at no less than
 * pump_min_pct, stops on the first reading at setpoint, and the coast carries
 * the boiler under it. The old stop margin, kept where it still means
 * something. */
#define COOLDOWN_MIN_EXCESS_C  3.0f

/* Smoothing on the cooling rate. The MAX6675 reports in 0.25 C steps at 4 Hz,
 * so one step between two samples is a raw derivative of 1 C/s — the size of
 * the real signal. 3 s puts a single quantisation step at under 0.08 C/s,
 * under a degree of predicted coast at the default lead, while still tracking
 * a rate that changes over tens of seconds. */
#define COOLDOWN_RATE_TAU_S    3.0f
/* The prediction is not trusted until the rate estimate has had this long to
 * build. Belt and braces: the EMA starts at zero and the probe's own lag holds
 * the real rate near zero for the first seconds anyway, so neither can fire it
 * early — but nothing should rest on two coincidences. */
#define COOLDOWN_ARM_MS        2000u

typedef enum {
    COOL_RUNNING = 0,
    COOL_PREDICTED,   /* the probe will coast to the target — stop now      */
    COOL_REACHED,     /* the probe is already there; lead_s 0, or too small */
    COOL_TIMEOUT,     /* COOLDOWN_MAX_MS                                    */
    COOL_STALL,       /* pumping and not cooling: dry tank or blocked line  */
} cool_result_t;

typedef struct {
    uint32_t started_ms;
    uint32_t progress_ms;  /* last time the stall clock saw a real drop */
    float    best_c;       /* lowest reading that reset the stall clock */
    uint32_t last_ms;
    float    last_c;
    float    rate_c_s;     /* EMA of dT/dt, C/s; negative while cooling */
} cooldown_t;

void cooldown_begin(cooldown_t *c, float brew_c, uint32_t now_ms);

/* Call once per control tick while cooling. Returns COOL_RUNNING to keep
 * pumping, anything else to stop. lead_s 0 degenerates to "stop at target". */
cool_result_t cooldown_update(cooldown_t *c, float brew_c, uint32_t now_ms,
                              float target_c, float lead_s);

/* The smoothed rate, C/s, for the log line at the stop. */
float cooldown_rate(const cooldown_t *c);

/* Where the prediction expects the probe to come to rest, for the same line. */
float cooldown_predicted_c(const cooldown_t *c, float brew_c, float lead_s);

const char *cooldown_result_str(cool_result_t r);

#endif /* PHILCOINO_COOLDOWN_H */
