/* The pin map, in one place.
 *
 * Authoritative source is docs/01-hardware.md — keep the two in step. Nothing
 * outside philcoino_hal/ should reference a GPIO number directly; if a driver
 * needs a pin, it belongs here.
 *
 * The map is split by header, at the operator's request: the sensors (both
 * MAX6675s and the pressure transducer) sit on the VIN-side header, the
 * actuators and the scale on the other. That is a wiring convenience, not an
 * electrical requirement — but it is deliberate, so do not "tidy" a signal
 * across headers to close a gap.
 *
 * Verified against the ESP32-S3 GPIO table: none of these are strapping pins
 * (those are 0, 3, 45, 46), and GPIO19/20 are the USB-JTAG pair and reserved.
 *
 * GPIO39-42 are the MTCK/MTDO/MTDI/MTMS pin-JTAG group, and using them is safe
 * here: the S3 defaults to USB-Serial-JTAG on GPIO19/20 and only routes JTAG to
 * those pads if an eFuse is burnt. They reset to input with no pull, the same
 * state the dimmer's DIM pin has always had.
 *
 * GPIO38 and GPIO48 are both avoided deliberately. The DevKitC-1's addressable
 * RGB LED is on GPIO48 on v1.0 and on GPIO38 on v1.1, so neither pin is safe
 * across board revisions and the revision is not worth depending on.
 */

#ifndef PHILCOINO_PINS_H
#define PHILCOINO_PINS_H

#include "driver/gpio.h"
#include "hal/adc_types.h"

/* --- MAX6675 pair: one shared clock, separate data and chip selects ------ */
#define PIN_TC_SCK        GPIO_NUM_4    /* shared by both modules            */
#define PIN_TC_SO_BREW    GPIO_NUM_5    /* bottom of boiler, brew reference  */
#define PIN_TC_CS_BREW    GPIO_NUM_7    /* active low                        */
#define PIN_TC_SO_STEAM   GPIO_NUM_8    /* top, near element and steam valve */
#define PIN_TC_CS_STEAM   GPIO_NUM_9    /* active low                        */

/* --- RobotDyn AC dimmer (M3) --------------------------------------------- */
#define PIN_DIMMER_ZC     GPIO_NUM_42   /* input, 120 Hz at 60 Hz mains      */
#define PIN_DIMMER_OUT    GPIO_NUM_41   /* MUST default low at boot          */

/* --- HX711 (M4) ---------------------------------------------------------- */
#define PIN_HX711_DT      GPIO_NUM_40
#define PIN_HX711_SCK     GPIO_NUM_39

/* --- Pressure transducer (M8) --------------------------------------------- */
/* 5 V sensor through a 2:1 divider — the ESP32-S3 is not 5 V tolerant, and
 * 4.5 V straight into a GPIO destroys it. See docs/01-hardware.md.
 *
 * ADC1, deliberately. ADC2 is arbitrated with the Wi-Fi driver on this chip and
 * Wi-Fi never goes down here, so GPIO11-20 are out entirely. That leaves ADC1's
 * GPIO1-10, and the sensor has to land on the sensor header: GPIO4/5/7/8/9 are
 * the thermocouples and GPIO3 is a strapping pin, so the choice is GPIO6 or
 * GPIO10. GPIO10 wins — GPIO6 sits two pads from the bit-banged thermocouple
 * clock on GPIO4, and GPIO10's neighbours are a quiet chip select and a free
 * pin. GPIO1 and GPIO2 stay free on the other header for a future analog in. */
#define PIN_PRESSURE_ADC  GPIO_NUM_10
#define ADC_CH_PRESSURE   ADC_CHANNEL_9   /* ADC1_CH9 == GPIO10, keep in step */

/* --- Heater SSR (M2) ------------------------------------------------------ */
#define PIN_HEATER_SSR    GPIO_NUM_21   /* active high, MUST default low     */

/* GPIO19/20 are USB D-/D+ and must never be reconfigured — doing so makes the
 * board vanish from USB and recovery needs GPIO0 pulled low plus a reset.
 * GPIO43/44 carry the UART0 console. Neither appears above, deliberately. */

#endif /* PHILCOINO_PINS_H */
