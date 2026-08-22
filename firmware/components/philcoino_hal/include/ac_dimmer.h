/* RobotDyn AC dimmer driving the ULKA pump by pulse-skip modulation.
 *
 * Measured ZC signal on this board (M3): 120 pulses/s, ~480 us wide, 8335 us
 * between same-polarity edges, push-pull output. See docs/01-hardware.md.
 */

#ifndef PHILCOINO_AC_DIMMER_H
#define PHILCOINO_AC_DIMMER_H

#include <stdbool.h>
#include <stdint.h>

#include "esp_err.h"

/* No fresh command for this long and the ISR forces the gate low.
 *
 * The pump's version of the heater deadman. Without it, a dead ctrl_task
 * leaves the ISR firing at the last commanded power indefinitely — pumping the
 * tank dry, which destroys a vibratory pump. Interlocks cannot save us here
 * because they live in ctrl_task and die with it. */
#define DIMMER_DEADMAN_MS 1000

/* No zero crossing for this long and the pump is declared lost.
 *
 * Three missed half-cycles at 60 Hz (8.3 ms each), so mains jitter will not
 * false-trip. This check CANNOT live in the ISR — if ZC stops, the ISR stops
 * running, and a gate left high keeps the triac conducting with nothing
 * watching. Hence a self-re-arming timer inside the driver. */
#define DIMMER_ZC_TIMEOUT_MS 25

/* Must be called from a task pinned to the control core: esp_intr_alloc()
 * binds the interrupt to whichever core allocates it. */
esp_err_t ac_dimmer_init(void);

/* Percentage is capped inside the driver, so no API path can exceed the limit
 * even if the config layer were bypassed. Also stamps the deadman. */
void ac_dimmer_set_pct(uint8_t pct);

/* True when zero crossings have stopped. Latched until the signal returns. */
bool ac_dimmer_zc_lost(void);

/* Reclaim the zero-cross pin and reinstall this driver's ISR.
 *
 * Called by ac_dimmer_init(), and by zc_probe.c when it hands the pin back.
 * The probe borrows the line with its own ANYEDGE handler, and removing that
 * handler does not restore ours — without this the triac never fires again and
 * the pump is dead until reboot. Idempotent.
 *
 * The FIRST call must be on the control core, because it installs the GPIO ISR
 * service and esp_intr_alloc() binds to the calling core. Later calls only add
 * to the already-allocated dispatch table, so the probe may re-arm from the
 * networking core. */
esp_err_t ac_dimmer_zc_rearm(void);

/* Diagnostics: cycles seen and conducted since boot. */
void ac_dimmer_stats(uint32_t *cycles, uint32_t *conducted);

/* Conducted cycles since the last call, and reset.
 *
 * Every conducted cycle is one pump STROKE — the ULKA's series diode means one
 * stroke per full mains cycle, which is exactly what this counter already
 * counts. Divided by elapsed time it gives clicks per second, which the flow
 * model turns into millilitres per second. That is the only flow measurement
 * this machine has; there is no flowmeter.
 *
 * Separate from ac_dimmer_stats() because that one is a monotonic diagnostic
 * and this one destroys what it reads. Exactly one caller may use it. */
uint32_t ac_dimmer_take_clicks(void);

#endif /* PHILCOINO_AC_DIMMER_H */
