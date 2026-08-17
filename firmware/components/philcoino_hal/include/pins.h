/* The pin map, in one place.
 *
 * Authoritative source is docs/01-hardware.md — keep the two in step. Nothing
 * outside philcoino_hal/ should reference a GPIO number directly; if a driver
 * needs a pin, it belongs here.
 *
 * Verified against the ESP32-S3 GPIO table: none of these are strapping pins
 * (those are 0, 3, 45, 46), and GPIO19/20 are the USB-JTAG pair and reserved.
 */

#ifndef PHILCOINO_PINS_H
#define PHILCOINO_PINS_H

#include "driver/gpio.h"

/* --- MAX6675 pair: one shared clock, separate data and chip selects ------ */
#define PIN_TC_SCK        GPIO_NUM_4    /* shared by both modules            */
#define PIN_TC_SO_BREW    GPIO_NUM_5    /* bottom of boiler, brew reference  */
#define PIN_TC_CS_BREW    GPIO_NUM_7    /* active low                        */
#define PIN_TC_SO_STEAM   GPIO_NUM_8    /* top, near element and steam valve */
#define PIN_TC_CS_STEAM   GPIO_NUM_9    /* active low                        */

/* --- RobotDyn AC dimmer (M3) --------------------------------------------- */
#define PIN_DIMMER_ZC     GPIO_NUM_6    /* input, 120 Hz at 60 Hz mains      */
#define PIN_DIMMER_OUT    GPIO_NUM_10   /* MUST default low at boot          */

/* --- HX711 (M4) ---------------------------------------------------------- */
#define PIN_HX711_DT      GPIO_NUM_11
#define PIN_HX711_SCK     GPIO_NUM_12

/* --- Heater SSR (M2) ------------------------------------------------------ */
#define PIN_HEATER_SSR    GPIO_NUM_21   /* active high, MUST default low     */

/* GPIO19/20 are USB D-/D+ and must never be reconfigured — doing so makes the
 * board vanish from USB and recovery needs GPIO0 pulled low plus a reset.
 * GPIO43/44 carry the UART0 console. Neither appears above, deliberately. */

#endif /* PHILCOINO_PINS_H */
