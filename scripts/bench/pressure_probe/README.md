# Pressure probe — bench rig

Step 0 of M8. Proves the transducer and its divider on a **spare ESP32 DevKit v1** before
either goes near the philcoino-s3 board. The wrong answer here costs a GPIO, so it costs a
spare one.

Not ESP-IDF, not part of the firmware build. Flash it from the Arduino IDE with board
*ESP32 Dev Module*, 115200 baud.

> **Different board, different pin.** The DevKit v1 is the original ESP32, so ADC1 lives on
> GPIO32-39 and this rig uses **GPIO34**. The real board is an S3 and uses GPIO1. Both are
> ADC1, which is the half that survives Wi-Fi being up.

You need: a breadboard, jumper wires, 2x 10k resistors, one 100nF ceramic capacitor (marked
`104`), and a multimeter. The meter is not optional — it is the only thing standing between a
mis-wired divider and a dead pin.

---

## 1. Build the rig

The two long strips marked `+` and `-` are power rails and run the whole length of the board.
In the main area each **row of 5 holes** is connected horizontally, and the channel down the
middle splits left from right. Plug the DevKit in straddling that channel so every pin lands
in its own row.

```
  transducer                          ESP32 DevKit v1
                                     +--------------+
  RED    ----------------------------| VIN          |
                                     |              |
  BLACK  --------------+-------------| GND          |
                       |             |              |
  SIGNAL --[ R1 10k ]--+--o NODE ----| GPIO34       |
                       |     |       |              |
                       +--[ R2 10k ]-+              |
                       |     |       +--------------+
                       +--[  104  ]--+
```

R2 and the capacitor both run from NODE to ground. Neither resistors nor ceramic capacitors
are polarised, so orientation does not matter — only that no two bare legs touch.

Taking the DevKit as rows 1-15 and the divider as rows 20 and 25:

| # | From | To |
| --- | --- | --- |
| 1 | DevKit `VIN` | `+` rail |
| 2 | DevKit `GND` | `-` rail |
| 3 | Sensor red | `+` rail |
| 4 | Sensor black | `-` rail |
| 5 | Sensor signal | row 20 |
| 6-7 | R1 | row 20 to row 25 (**NODE**) |
| 8-9 | R2 | row 25 to `-` rail |
| 10-11 | 104 capacitor | row 25 to `-` rail |
| 12 | row 25 | DevKit `GPIO34` — **leave this one out for now** |

Any GND pin will do; they are all the same net. `GPIO34` is silkscreened `34` or `D34` near
the `VP`/`VN` pins — trust the printing on the board over any pinout diagram.

Sensor wires are usually red `+`, black `-`, yellow signal. Verify rather than assume: with
only red and black connected, the signal wire measures ~0.5 V against black and anything else
reads 0 V or supply.

## 2. Prove it with the meter, before the pin sees anything

**This is the real protection.** By the time the sketch prints a number, the pin has already
survived or not.

Wire 12 still out. Power the board over USB, set the meter to DC volts, and **keep the black
probe on the `-` rail** for all three readings.

| Red probe on | Expect | If wrong |
| --- | --- | --- |
| `+` rail | 4.6-5.0 V | No power at the sensor — check wires 1 and 3 |
| row 20 (sensor out) | ~0.50 V | See the boot-report table below |
| **row 25 (NODE)** | **~0.25 V** | **Stop.** ~0.5 V means the divider is not in circuit |

VIN sits a little under 5 V on USB power because of the board's protection diode — 4.6-4.8 V
is normal. **Record it**: a ratiometric sensor's span scales with supply, so a 4.7 V rail puts
the span ~6 % off nominal.

## 3. Order of operations

The ordering is the point. Do not reorder it.

1. **Flash with nothing on GPIO34.** Confirm it boots and prints. That is the "is this spare
   board healthy" check, and it leaves a known-good baseline to compare against later.
2. **Build the rig and run the meter checks above.**
3. **Only once NODE reads ~0.25 V**, unplug USB, add wire 12, plug back in. Read the boot
   report and write the zero down.
4. **Measure R1 and R2 with the meter**, put the real values at the top of the sketch,
   reflash. That is the entire span calibration and it needs no pressure reference.
5. **Plumb it into the pump outlet and run the machine by hand.** Log the blind-basket peak
   and the plateau with a real puck.

Steps 1-4 happen with the sensor **unplumbed**, sitting at atmosphere, where it should read
0 bar. Prove the electronics first, plumb second — and plumb with the machine unplugged and
PTFE tape on the G1/4 thread.

## 4. What the boot report is telling you

| Zero at the node | Means |
| --- | --- |
| **~250 mV** | Correct. This becomes `pressure_offset_mv`. |
| ~500 mV | The divider is not in circuit. Stop — the pin is seeing the raw sensor. |
| ~125 mV | The ratio is 4:1, not 2:1. Check which resistors went in. |
| ~0 mV | No supply, no signal, or a 0-5 V sensor variant rather than 0.5-4.5 V. |

That last row is worth ruling out early: some sellers ship both variants. A 0-5 V sensor has
no live zero, so 0 V means 0 bar rather than "broken wire", and disconnection detection is
gone.

## 5. Record the results here

These change the firmware defaults, so they belong in `docs/01-hardware.md` once known — not
in somebody's memory.

> **This table was never filled in — the rig was proved and moved on from.** The equivalent
> measurements were taken later on the **real S3 board**, and they live in
> [01-hardware.md](../../../docs/01-hardware.md#measured-on-this-machine--2026-08-24). Do not
> copy those numbers back into this table: the supply differs between the two boards (this
> DevKit v1 reads 4.6-4.8 V at VIN because of its protection diode, the S3 reads 5.02 V), and a
> ratiometric sensor's span follows the supply.
>
> One technique from that session is worth stealing if this rig is ever used again: to check the
> ADC's slope without any pressure at all, clip a spare 10k from `3V3` to the node. It gives a
> stable ~1.2 V test point, and `3.3 V` into a 3.3 V GPIO cannot damage the pin even if the
> resistor slips.

| | Measured | Notes |
| --- | --- | --- |
| VIN, on USB power | | ratiometric span scales with this |
| R1 | | |
| R2 | | |
| Zero at atmosphere | | seeds `pressure_offset_mv` |
| mV/bar at the node | | seeds `pressure_scale_mv_bar` |
| Noise band, pump running | | decides how hard the Kalman has to work |
| Peak, blind basket | | this is the OPV setting |
| Plateau, real puck | | decides whether 9 bar is reachable |
