/* Bench probe — pressure transducer sanity check.
 *
 * Runs on a SPARE ESP32 DevKit v1, deliberately not the philcoino-s3 board.
 * Nothing here talks to the machine; it exists to prove the sensor and the
 * divider before either meets a GPIO that matters. Arduino rather than
 * ESP-IDF for the same reason — this is a throwaway rig that has to work in
 * five minutes, not a driver.
 *
 * Wiring:
 *   sensor +   -> DevKit 5V (VIN)
 *   sensor -   -> DevKit GND        <- shared ground, not optional
 *   sensor OUT -> R1 10k -> NODE -> R2 10k -> GND
 *   NODE       -> GPIO34, plus 100nF ("104") from NODE to GND
 *
 * BEFORE CONNECTING GPIO34, power the sensor and measure NODE with a meter.
 * At atmosphere it must read ~0.25 V, and it must never exceed ~2.5 V. If it
 * reads ~0.5 V the divider is not in circuit — find that out with the meter,
 * not with the pin. By the time this sketch prints a number the pin has
 * already survived or not.
 *
 * GPIO34 is input-only, so no internal pull-up or pull-down can fight the
 * divider, and it is not a strapping pin. It is on ADC1, which is the half
 * that keeps working with Wi-Fi up — the same reason the real board uses
 * ADC1. See docs/01-hardware.md.
 */

#include <Arduino.h>

static const int PIN_PRESSURE = 34;          /* ADC1_CH6, input-only */

/* Divider, as MEASURED with a meter — not as printed on the resistors.
 * Measuring them is what removes the tolerance, and it needs no pressure
 * reference at all. v_sensor = v_node * (R1 + R2) / R2 */
static const float R1_OHM = 10000.0f;
static const float R2_OHM = 10000.0f;

/* Sensor: 0.5-4.5 V over 0-200 psi = 0-13.79 bar. */
static const float SENSOR_ZERO_V = 0.5f;
static const float SENSOR_FS_V   = 4.5f;
static const float SENSOR_FS_BAR = 13.79f;

/* The ESP32's 11 dB range is specified accurate over 150-2450 mV. The divided
 * signal spans 250-2250 mV, which fits — but only just, so both edges are
 * flagged rather than silently believed. */
static const int MV_MIN_TRUSTED = 150;
static const int MV_MAX_TRUSTED = 2450;

static const int      OVERSAMPLE = 64;
static const uint32_t REPORT_MS  = 200;
static const uint32_t ZERO_MS    = 2000;

static float g_divider;      /* node mV -> sensor mV            */
static float g_mv_per_bar;   /* at the NODE, divider included   */
static float g_zero_mv;      /* measured at atmosphere, at boot */

static int read_mv(void)
{
    uint32_t sum = 0;
    for (int i = 0; i < OVERSAMPLE; i++) {
        sum += analogReadMilliVolts(PIN_PRESSURE);
    }
    return (int)(sum / OVERSAMPLE);
}

void setup(void)
{
    Serial.begin(115200);
    delay(300);

    analogReadResolution(12);
    /* analogReadMilliVolts() applies the chip's eFuse calibration. It matters
     * here: the original ESP32's raw ADC is visibly non-linear, and a
     * hand-rolled counts-to-volts scale would bake that error into the zero
     * this rig exists to measure. */
    analogSetPinAttenuation(PIN_PRESSURE, ADC_11db);

    g_divider    = (R1_OHM + R2_OHM) / R2_OHM;
    g_mv_per_bar = ((SENSOR_FS_V - SENSOR_ZERO_V) * 1000.0f / SENSOR_FS_BAR) / g_divider;

    Serial.println();
    Serial.println("pressure probe — leave the machine UNPRESSURISED for 2 s");
    Serial.printf("divider %.4f:1   %.2f mV/bar at the node\n", g_divider, g_mv_per_bar);

    /* Capture the zero at atmosphere. This is the number that seeds
     * pressure_offset_mv in the real firmware, so it is measured, not assumed. */
    uint32_t t0  = millis();
    double   acc = 0;
    int      n   = 0;
    while (millis() - t0 < ZERO_MS) {
        acc += read_mv();
        n++;
        delay(10);
    }
    g_zero_mv = (float)(acc / n);

    Serial.printf("zero = %.1f mV at the node  (%.3f V at the sensor)\n",
                  g_zero_mv, g_zero_mv * g_divider / 1000.0f);
    Serial.println("  nominal is 250 mV / 0.500 V");
    Serial.println("  ~500 mV here means the divider is NOT in circuit — stop and check");
    Serial.println("  ~0 mV here means no supply, no signal, or a 0-5 V sensor variant");
    Serial.println();
}

void loop(void)
{
    static uint32_t next = 0;
    if ((int32_t)(millis() - next) < 0) return;
    next = millis() + REPORT_MS;

    /* Spread of the raw samples, not just the mean, so noise stays visible
     * instead of being averaged away — a vibrating pump is exactly where that
     * matters, and how noisy this reads decides how hard the Kalman filter in
     * the real firmware has to work. */
    int      lo = 4095, hi = 0;
    uint32_t sum = 0;
    for (int i = 0; i < OVERSAMPLE; i++) {
        int mv = analogReadMilliVolts(PIN_PRESSURE);
        sum += mv;
        if (mv < lo) lo = mv;
        if (mv > hi) hi = mv;
    }
    const int   mv  = (int)(sum / OVERSAMPLE);
    const float bar = ((float)mv - g_zero_mv) / g_mv_per_bar;

    Serial.printf("%5d mV  [%d..%d]   %.3f V sensor   %6.2f bar",
                  mv, lo, hi, mv * g_divider / 1000.0f, bar);

    if (mv < MV_MIN_TRUSTED) {
        Serial.print("   LOW — unpowered, output disconnected, or R2 shorted");
    } else if (mv > MV_MAX_TRUSTED) {
        Serial.print("   HIGH — past the ADC's trusted range, check the divider");
    }
    Serial.println();
}
