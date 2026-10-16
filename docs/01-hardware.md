# 01 — Hardware

## ⚠️ Safety first

This project switches **mains voltage** into a **water-filled metal vessel**. Read this section
before wiring anything.

### Hardware backstops that must stay in place

Firmware is not a safety device. It can crash, hang, or be flashed with a bug. The following
are the only protections that survive that, and none of them may be removed:

- **The machine's original thermal fuse and mechanical over-temperature thermostat must remain
  in series with the heating element.** This is the single most important line in this
  document. A solid-state relay fails **closed** far more often than it fails open — when that
  happens, the mechanical thermostat is the only thing standing between the machine and a
  boil-dry fire.
- **Fuse the mains side.** Size it for the element plus pump.
- **Bond the boiler and chassis to protective earth.** Verify continuity with a meter.
- **Keep mains and low-voltage wiring physically separated.** Route thermocouple and load-cell
  wiring away from the element and pump leads; both carry microvolt-level signals.
- **Heatsink the SSR.** It dissipates ~11 W at full duty, and a counterfeit Fotek — which is
  the likely case — is a 12–16 A part behind a 40 A label. An overheating SSR is a failing SSR,
  and they fail *closed*.
- The RobotDyn dimmer's zero-cross output is opto-isolated. Do not defeat that isolation.

### Working on the machine

Unplug it. Espresso machines hold pressurised hot water and mains-charged capacitors. Discharge
and depressurise before opening. If you are not confident working with mains wiring, have an
electrician do the mains side and keep yourself to the low-voltage half.

---

## Which USB-C port to use

The dev board has two USB-C ports and they are **not** interchangeable:

| Port | What it is | Use it for |
| --- | --- | --- |
| **UART bridge** | A separate bridge chip wired to UART0 (GPIO43/44) | **Flashing and monitoring — use this one** |
| **Native USB** | The ESP32-S3's own USB peripheral on GPIO19/20 | Optional second log view |

**Use the UART bridge port.** Its auto-reset transistors drive EN and GPIO0 correctly, so
`idf.py flash` resets the chip cleanly every time.

The native port cannot do this. Its CDC control lines are mapped *inside* the chip — DTR to
GPIO0, RTS to EN — and macOS asserts DTR whenever any process opens a CDC port. GPIO0 therefore
goes low, and **every host-initiated reset lands in ROM download mode** (`waiting for
download`). Only the physical RESET button escapes it. This was diagnosed the hard way during
M0 bring-up.

The console is configured as UART0 primary with USB-Serial-JTAG as secondary output, so **logs
appear on both ports**; only flashing really cares which one you use.

Two related gotchas:

- **Never unplug to reset — press the RESET/EN button.** On the native port the USB device is
  inside the ESP32 itself, so unplugging destroys the endpoint and strands any attached monitor
  on a dead file descriptor. It never reconnects, which looks exactly like a hung board.
- Both ports enumerate as `usbmodem*` on macOS, so the name alone will not tell them apart. The
  native one reports vendor `0x303A` / "USB JTAG_serial debug unit"; the bridge shows a longer
  serial number. `idf.py monitor` without `-p` auto-detects.

## ⚡ Logic levels — 3.3 V only

**The ESP32-S3 is not 5 V tolerant.** Absolute maximum on any GPIO is VDD + 0.3 V ≈ 3.6 V.
Both peripheral boards here will happily run at 5 V and will then drive 5 V into the ESP32.

| Board | Power it at | What happens at 5 V |
| --- | --- | --- |
| MAX6675 breakouts (×2) | **3.3 V** | SO output swings to 5 V into GPIO5 / GPIO8 — damages the pins |
| Dimmer logic side | **3.3 V** | ZC output drives GPIO42 at 5 V — damages the pin |

The MAX6675 is specified for 3.0–5.5 V and works correctly at 3.3 V, so there is no reason to
use 5 V. The dimmer explicitly supports 3.3 V logic. **Check with a meter before connecting
anything to the ESP32.**

One exception in the other direction: the dimmer's **DIM input needs >10 mA** of drive. That is
within an ESP32-S3 GPIO's capability but is not the default, so set the drive strength
explicitly:

```c
gpio_set_drive_capability(DIM_PIN, GPIO_DRIVE_CAP_3);   /* ~40 mA capability */
```

Because PSM holds the gate high for a whole conducted cycle rather than pulsing it, this
current flows for 16.7 ms at a time — at 90 % power that is roughly 9–10 mA continuous through
the optocoupler LED. Well within limits, but worth knowing it is a steady load, not a blip.

## Board

**ESP32-S3-N16R8**, 44-pin module — dual-core Xtensa LX7, 16 MB quad SPI flash, 8 MB **octal**
PSRAM. Programmed and powered over native USB during development.

### External PSU cold-start failure — GPIO0 (2026-10-13)

**The operator resolved the observed cold-start failure by connecting GPIO0 to 3.3 V.**
The board blinked LEDs but did not start the application on the first machine power-on;
a short off/on cycle or a later RESET press made it start. USB power worked. The failure
persisted with two ESP32 boards, two 5 V supplies (2 A and 1 A), and the bare board removed
from its expansion board with only 5 V and GND connected. Adding 1000 µF across 5 V/GND
did not fix it; that capacitor was removed before the successful GPIO0 test.

Holding RESET through power-on and releasing it did not start the application, on either
external power or USB; reconnecting USB did. That observation did not establish an EN
delay problem. **Check GPIO0's boot strap before assuming PSU capacity or EN timing is
the cause of this symptom.** Removing peripheral wiring does not remove the development
board's own boot and automatic-programming circuitry.

GPIO0 must be high when the boot straps are sampled for normal flash boot. It has a weak
internal pull-up; GPIO0 low with GPIO46 low selects the ROM download mode. The successful
jumper test points to GPIO0's startup level, but no startup waveform or failed-boot UART
log was captured here. The exact reason GPIO0 needed help, and the failed boot mode,
remain unverified; do not label either PSU defective on this evidence.

**Use a pull-up resistor for the permanent connection, not a direct jumper.** A 10 kΩ
resistor from GPIO0 to the board's **3.3 V** rail is the proposed starting point. This
resistor implementation has not yet been verified on this machine: repeat cold starts
and check BOOT/automatic flashing after fitting it. A direct connection to 3.3 V can
short that rail to ground when BOOT is pressed or the automatic-programming circuit
pulls GPIO0 low, and prevents normal download-mode selection. Remove the direct jumper
with power disconnected before using BOOT or automatic flashing. Never pull GPIO0 to 5 V.

Reference: Espressif's [ESP32-S3 boot-mode selection and automatic-reset documentation](https://docs.espressif.com/projects/esptool/en/latest/esp32s3/advanced-topics/boot-mode-selection.html).

## Pin map

**The map is split by header.** Everything the machine *senses* — both MAX6675s and the pressure
transducer — is on the VIN-side header (GND, VIN, 14, 13, 12, 11, 10, 9, 46, 3, 8, 18, 17, 16,
15, 7, 6, 5, 4, RST, 3V3, 3V3); everything it *drives*, plus the scale, is on the other. That is
a wiring convenience the operator asked for, not an electrical requirement — but it is the reason
the thermocouples cluster at GPIO4–10 while the dimmer sits out at GPIO39–42, which otherwise
reads as an accident. Do not move a signal across headers to close a gap.

| Module | Signal | GPIO | Header | Direction | Notes |
| --- | --- | --- | --- | --- | --- |
| Boiler MAX6675 (bottom / brew) | SCK | 4 | VIN side | out | **shared clock** |
| | SO | 5 | VIN side | in | pull-up enabled |
| | CS | 7 | VIN side | out | active low |
| Steam MAX6675 (top / element) | SCK | 4 | VIN side | out | **shared clock** |
| | SO | 8 | VIN side | in | pull-up enabled |
| | CS | 9 | VIN side | out | active low |
| Pressure transducer | signal | 10 | VIN side | in (ADC1_CH9) | **through a 2:1 divider — the sensor swings to 4.5 V** |
| RobotDyn dimmer | ZC | 42 | other | in | interrupt, 120 Hz at 60 Hz mains |
| | DIM / PSM | 41 | other | out | **must default low at boot** |
| HX711 | DT / DOUT | 40 | other | in | data ready when low |
| | SCK / PD_SCK | 39 | other | out | >60 µs high powers the chip down |
| Heater SSR (Fotek SSR-40DA) | command | 21 | other | out | active high, 3–32 V input so 3.3 V drives it directly, **must default low at boot** |
| Native USB | D− / D+ | 19 / 20 | other | — | reserved, do not reconfigure |

### Pin map validation

Checked against the ESP32-S3 GPIO table in ESP-IDF v6.0.2. Pins in use are **4–10, 21 and
39–42**:

- **No strapping pins are used by peripherals.** The S3's strapping pins are GPIO0, 3, 45
  and 46; none appear above. GPIO0's external boot pull-up is covered in the cold-start
  note above.
- GPIO19/20 are correctly the USB-JTAG pair and are reserved, and GPIO43/44 carry the UART0
  console. Neither pair appears above.
- Nothing lands in GPIO26–37, which the 16 MB flash and the **octal** PSRAM consume.
- GPIO39–42 are the MTCK/MTDO/MTDI/MTMS pin-JTAG group. Safe to use: the S3 defaults to
  USB-Serial-JTAG on GPIO19/20 and only routes JTAG to those pads if an eFuse is burnt. They
  reset to input with no pull, the same state the DIM pin has always had.
- **GPIO38 and GPIO48 are both avoided.** The DevKitC-1's addressable RGB LED is on GPIO48 on
  board revision v1.0 and on GPIO38 on v1.1, so neither is safe unless you pin the revision —
  and there is no reason to.
- Only the pressure transducer needs an ADC, and it takes GPIO10 on **ADC1** — see below for
  why ADC2 was never an option, and why GPIO10 rather than GPIO6.

**The pin map is clean — no conflicts.** If the firmware ever reconfigures GPIO19/20, the board
disappears from USB and recovery needs GPIO0 pulled low plus a reset.

---

## Peripherals

### MAX6675 × 2 — K-type thermocouple readers

Standard/generic MAX6675 breakout boards, with **FTARB03-K** probes — K-type, **ungrounded
junction**, rated to **250 °C**
([AliExpress 1005004948080451](https://pt.aliexpress.com/item/1005004948080451.html)).

Two sensors on the same boiler: one on the **bottom**, used as the brew-water reference, and
one on the **top** near the heating element and steam valve.

Three consequences of these specific probes:

- **Ungrounded is the right choice here.** The junction is isolated from the sheath, so bolting
  a probe to an earthed boiler that also carries mains creates no ground loop into the MAX6675.
  Given how close this wiring runs to the element, that isolation is worth having.
- **Ungrounded is also slower.** The junction is thermally isolated from the sheath by an
  insulating filler, which adds response lag on top of the boiler-metal lag the offsets already
  correct for. On a 100 ml boiler with fast dynamics this extra dead time is not negligible —
  expect it to show up in the step response at M2 and to limit how aggressive the derivative
  term can usefully be.
- **250 °C is a cable limit, not a junction limit.** That rating comes from the PTFE lead-wire
  insulation. It is far above brew (93 °C) and steam (130 °C) setpoints, but the **top sensor
  sits near the heating element** — route its cable away from direct element contact, and do
  not let it rest against the element housing.

Because the probe is only good to 250 °C, any reading above roughly 300 °C means a failed
sensor rather than a hot boiler. The implausible-reading interlock is set accordingly — the
MAX6675's nominal 1024 °C range is irrelevant to us.

- 12-bit result, **0.25 °C resolution**, 0–1024 °C range (accuracy specified only to 700 °C)
- Cold-junction compensation is **internal** — no external sensor needed
- **Conversion takes 170 ms typical, 220 ms maximum**

The two share a clock line (GPIO4) but have separate data lines and separate chip selects.
They are read by **bit-banging**, not by the SPI peripheral — see
[02-firmware](02-firmware.md#dual-max6675) for why, and how.

Word layout, MSB first:

| Bit | Meaning |
| --- | --- |
| D15 | Dummy sign bit, always 0 |
| D14–D3 | 12-bit temperature. `°C = (word >> 3) × 0.25` |
| **D2** | **Thermocouple open flag** — 1 means open circuit |
| D1 | Device ID, always 0 |
| D0 | Tri-state, ignore |

Mounting notes: keep the IC itself away from radiated boiler heat, since its internal
cold-junction reference is the dominant error source if the chip's own ambient drifts. Route
thermocouple wire away from the boiler body near the chip.

### RobotDyn AC dimmer — pump control

RobotDyn-pattern single-channel AC dimmer, **8 A** variant, no UART/I²C — four pins: VCC, GND,
ZC, DIM ([AliExpress 32802025086](https://pt.aliexpress.com/item/32802025086.html)).

| Spec | Value |
| --- | --- |
| Triac | BTA16-600B / BTA24-600B |
| Rating | 400–600 V, this board 8 A |
| Isolation | Optocoupler, both directions |
| Logic level | 3.3 V / 5 V / 12 V — **use 3.3 V**, see above |
| DIM input | Logic level, ON/OFF of the triac gate (not edge-triggered) |
| Signal current | **>10 mA** |
| Mains frequency | 50/60 Hz |

8 A is enormous overkill for a 48 W pump — that draws 0.44 A at 110 V. No heatsinking concerns.

> Do not be tempted to put the 850 W heater through this board as well. At 110 V that is 7.7 A,
> essentially at the board's 8 A limit, and phase/burst control of a resistive heater has no
> benefit over the SSR. The heater stays on GPIO21's SSR.

Two-signal interface: **ZC** pulses on every mains zero crossing, **DIM** gates the triac. The
datasheet describes DIM as a *level* that turns the triac on and off, which is precisely what
the PSM scheme below relies on — holding it high for a full cycle is the intended usage, not an
abuse of a pulse input.

At 60 Hz there are **120 zero crossings per second** — one per half-cycle, 8.33 ms apart.

The pump is driven by **cycle-skipping (PSM)**, not phase-angle chopping. See
[05-control](05-control.md#pump-psm) for the reasoning and the algorithm.

#### The ULKA is a half-wave load — this constrains PSM

ULKA vibratory pumps have an **internal series diode**. Current flows on one polarity only, so
the pump makes **one stroke per full mains cycle** — 60 strokes/s at 60 Hz, not 120.

This matters because the zero-cross signal fires at **120 Hz**, twice per full cycle. A PSM
accumulator that decides on every ZC edge is deciding twice as often as the pump can respond,
and at 50 % power it produces `on, off, on, off…` — period 2, exactly matching the mains
polarity period. Depending on phase alignment the pump then receives either every stroke or
**none at all**. Since 50 % is also this pump's minimum useful power, that failure lands
squarely in the operating range.

**Therefore: PSM decisions are made every second ZC edge, and the gate is held high for the
whole full cycle.** The pump's own diode selects the half-cycle it wants, so the firmware never
needs to know which polarity it is on. Decision rate is 60 Hz; 50 % power is 30 strokes/s and
90 % is 54.

> The common alternative, used in the Gaggiuino community, is a **hardware** fix: replace the
> dimmer's bridge rectifier with a single diode so ZC fires once per full cycle. That works and
> is arguably cleaner, but it means modifying the board. The software approach above needs no
> modification and is reversible.

> **Verify on first bring-up.** Confirm the pump actually runs at 50 % and that power scales
> roughly linearly from 50 → 90 %. If the pump is dead or erratic at low settings, the
> full-cycle grouping is the first thing to check.

**MEASURED on this board** (M3, via `GET /api/debug/zc`):

| Property | Value |
| --- | --- |
| Pulse rate | **120 /s** — one per mains half-cycle at 60 Hz, as expected |
| Gap, same-polarity edges | **8335 µs** [8330–8343], i.e. very stable |
| Pulse width (high) | **~480–540 µs** |
| Output drive | **Push-pull** — works with no pull-up; adding one skews the width |

> **If the probe ever reports no edges, check the pump switch before the wiring.** The dimmer's
> mains sense is downstream of it, so with that switch off there are no zero crossings to
> detect at all. That is what an initial zero reading turned out to mean here — not a fault.

Safety behaviour:
- DIM is driven **low before the zero-cross interrupt is armed**, so a reset can never leave
  the pump running.
- The 90 % cap is enforced **inside the driver**, so no API path can exceed it.
- No ZC edge for more than 20 ms raises a fault and forces DIM low.
- A missed ZC fails safe: the triac simply is not triggered that half-cycle, so the pump is
  under-driven, never over-driven.

### Pressure transducer — G1/4, 0.5–4.5 V, 200 psi

Generic G1/4 automotive-style transducer: 5 V supply, **0.5–4.5 V output over 0–200 psi**,
which is **0–13.79 bar**.

> The same sellers list a 300 psi variant and a 0–5 V variant. Ours is **200 psi** and it has
> the **0.5 V live zero**, which matters more than it looks: a 0–5 V part reads 0 V at 0 bar,
> so a disconnected sensor is indistinguishable from an idle machine. The live zero is the
> whole basis of the plausibility check in `pressure_decode.h`.

#### It is 5 V, so it needs a divider

**Non-negotiable, for the reason at the top of this document**: 4.5 V into an ESP32-S3 GPIO
destroys the pin.

```
sensor OUT ──┬── R1 10k ──┬── R2 10k ── GND
             │            │
          (0.5-4.5V)      ├── GPIO10 (ADC1_CH9)
                          └── 100nF ── GND
```

| | |
| --- | --- |
| At the pin | **0.25–2.25 V**, against a ~3.1 V ceiling at 12 dB attenuation |
| Sensor stuck at 5 V | 2.5 V — still safe, and that headroom is what lets a stuck-high reading be *told apart* from full scale |
| Thevenin impedance | 5 kΩ. Higher than the ADC likes alone; the 100 nF is what makes it fine, supplying the sample-and-hold's charge |
| Divider open-circuit (R2 fails) | pin sees 5 V through 10 kΩ = ~140 µA into the clamp diode. Survivable, and gentler than a lower-value divider would be |

#### Measured on this machine — 2026-08-24

Meter at the divider, against the ADC's own `pressure_mv` from the Settings card. Machine at
rest with the steam valve open, so genuinely at atmosphere.

| | Measured | |
| --- | --- | --- |
| Supply at the ESP32 `5V` pin | **5.02 V** | The sensor's red wire is soldered to this pin. The 4.6–4.8 V in the bench README is a DevKit **v1** figure — that board's VIN sits behind a protection diode, the S3's does not. |
| Sensor output at 0 bar | **0.464 V** | ~1 % of full scale below the nominal 0.5 V live zero. Ordinary part tolerance. |
| Node at 0 bar, by meter | **0.230 V** | |
| Drop across R1 | **0.234 V** | Measured differentially, so independent of the ground clip. `R1/R2 = 0.234/0.230 = 1.017` — matched to 1.7 %. |
| Divider ratio | **0.4957** | `290.06 x (5.02/5.00) x 0.4957` = **144.35 mV/bar** |

**The divider is nominal.** At 1 mV meter resolution the ratio carries about ±0.5 %, so the
measured 144.35 and the nominal 145.03 are the same number. This exercise *confirmed* the design
rather than correcting it — recorded here precisely so nobody repeats it hoping for more.

**The ADC reads 20 mV low, and it cancels.** It reports 209 mV where the meter reads 230.
Checked against a second point — a spare 10 k clipped from `3V3` to the node, no pressure
involved, which is the cheap way to get a high stable test voltage:

```
meter  230 -> 1240   span 1010 mV
ADC    209 -> 1220   span 1011 mV     slope 1.001
```

A **fixed −20 mV offset with an exact slope**, not a gain error. It cancels for free, because
`pressure_offset_mv` is trimmed from the ADC's own reading rather than from a meter — both sides
of the subtraction in `pressure_bar_from_mv()` carry the same 20 mV and it drops out. Two
consequences:

- **Trim the zero from `Reading now` in the Settings card, never from a multimeter.** A
  meter-derived zero would be 21 mV wrong in exactly the direction that breaks the cancellation.
- **The disconnection floor sits well below zero, because the signal goes there.**
  `PRESSURE_MV_MIN` was 150, leaving 59 mV (~0.4 bar) under this machine's 209 mV zero, and that
  was not enough. Filling an empty line at 90 % pump, each stroke swings the reading by hundreds
  of mV and the troughs land under the resting zero: 148, 149 and 161 mV were captured on
  2026-10-16, against 229 mV at rest, with the same transducer steady at ~1150 mV once there was
  back-pressure. Every trough read as "no sensor" and every recipe shot ended `sensor_lost`
  250 ms in. The floor is now **50 mV** (about −1.1 bar), and a recipe only treats the sensor as
  lost after 50 ms of consecutive bad samples. A disconnected sensor is pulled to ~0 mV by R2,
  so it is still caught, but that figure comes from the divider and has **not yet been measured
  by unplugging the transducer**.

**What this rules out.** Supply nominal, ratio nominal, resistors matched, ADC slope exact, ADC
offset cancelled — every electrical link is now measured. So the ~1 bar by which this transducer
reads above the group gauge is **not electrical**. `pressure_offset_bar = −1.0` is compensating
for something physical, most plausibly the pump-side/group-side drop described directly below.
That drop scales with flow, so a constant bar offset only matches at one flow rate — it has not
yet been checked at a second one.

#### Where it is teed in, and what that costs

The transducer sits in the pipe **between the pump and the boiler, just before the boiler**.
Two consequences, and the second one is not obvious:

- With the pump off it reads **boiler** pressure, which is what makes steam-side features
  possible at all — a sealed boiler at 130 °C should read ≈1.7 bar gauge, its saturation
  pressure. *Confirm this before trusting it*: if a check valve sits between the tee and the
  boiler, it will read ~0 while steaming instead.
- With the pump **running** it reads pump **discharge**, not boiler pressure. Any control that
  is triggered by a low reading and responds by running the pump will therefore trip its own
  trigger. That is exactly what forces the dose-then-settle cycle in the steam water fill — see
  [05-control](05-control.md#steam-water-fill) — and it applies to anything else built on this
  reading with the pump in the loop.

#### The shower carries a ~5 bar spring — there is no free-flow state

The group's dispersion valve is spring-loaded at about **5 bar**. Below that it passes nothing:
run the pump with no portafilter fitted and the transducer climbs to ~6 bar indicated before a
drop leaves the shower screen.

Two things follow, and both bite:

- **Any procedure that starts "free-flow into a cup" is impossible here.** That includes the
  obvious way to measure the pump's flow per stroke — see the calibration procedure in
  [05-control](05-control.md#calibrating-the-flow-model), which fits at ~7 bar through the bare
  group instead, and uses the steam wand for the 0 bar point when one is wanted.
- **It corroborates `pressure_offset_bar = −1.0` independently.** A 5 bar spring that cracks at
  6 bar indicated is exactly the one-bar gap measured against the group gauge, arrived at from a
  completely different direction than the gauge comparison was.

Three things worth knowing:

- **Mount the divider at the ESP32 end, not at the sensor.** The long run is then driven by the
  transducer's low-impedance output, and the 5 kΩ node stays a couple of centimetres long. This
  is a box containing a triac and an 850 W SSR.
- **The 100 nF is a charge reservoir and RF shunt, not a ripple filter.** Killing the pump's
  60 Hz stroke ripple in hardware would need ~3 µF and cost ~16 ms of lag. It is filtered in
  software instead.
- **Resistor tolerance does not matter**, because `pressure_scale_mv_bar` is a config field.
  It also needs no reference gauge to remove: measure R1 and R2 and set the scale to
  `290.06 × R2/(R1+R2)`.

#### ADC1, never ADC2

**ADC2 is arbitrated with the Wi-Fi driver on the ESP32-S3**, and Wi-Fi is up permanently here,
so ADC2 reads fail intermittently. That rules out GPIO11–20 entirely, leaving ADC1's GPIO1–10.

The transducer is a sensor, so it belongs on the VIN-side header, and on that header ADC1 offers
only GPIO3–10: GPIO4, 5, 7, 8 and 9 are the thermocouples and GPIO3 is a strapping pin, so the
choice is **GPIO6 or GPIO10**. GPIO10 wins. GPIO6 sits two pads from the bit-banged thermocouple
clock on GPIO4, whereas GPIO10's neighbours are a quiet chip select and an unused pin. **GPIO1
and GPIO2 are left free** on the other header — they are the only ADC1 pins still available, and
a future analog input will need one.

Calibration uses the curve-fitting scheme against the chip's eFuse. A part without those bits
burnt falls back to a nominal slope and says so loudly at boot; a few percent of slope error is
absorbed by `pressure_scale_mv_bar` anyway.

#### Bring-up was done on a spare board first

`scripts/bench/pressure_probe/` holds an Arduino sketch that reads the sensor on a spare ESP32
DevKit v1, so a mis-wired divider costs a GPIO nobody minds. **The meter check in its README is
the real protection** — measure the divider midpoint before connecting the pin, because by the
time software prints a number the pin has already survived or not.

### HX711 — load cell amplifier

> **The load cell is mechanically isolated from the machine.** It sits on a support that
> straddles the drip tray without touching the chassis, so pump vibration does not couple into
> the reading. That is a deliberate choice and worth preserving — bolting the cell to the frame
> would put a mechanical shaker in direct contact with a microvolt-level sensor, and no amount
> of filtering fully recovers from that. Measured noise band is 0.22 g.

24-bit ADC under the cup, for brew-by-weight.

- DOUT goes low when a conversion is ready
- 24 clock pulses shift out the result, two's complement, MSB first
- 1–3 further pulses select gain/channel for the *next* conversion:
  25 total = channel A gain 128, 26 = channel B gain 32, 27 = channel A gain 64
- **PD_SCK held high for more than 60 µs powers the chip down.** This is also how you
  deliberately power it down.
- **This board runs at 10 SPS** — RATE is grounded, as most cheap breakouts ship. Measured at
  11 conversions/s rather than assumed. 100 ms between samples is 0.2 g of quantisation at
  2 g/s, and ~400 ms of settling after a step. Fine for espresso; it bounds brew-by-weight, and
  lifting the RATE pin is a solder job if M5 proves it too coarse.

The 60 µs constraint is why the read runs inside a critical section; see
[02-firmware](02-firmware.md#hx711).

### Heater SSR — Fotek SSR-40DA (or clone)

A single solid-state relay on GPIO21, active high, switching the boiler element.
Zero-cross switching, **3–32 V DC control input**, AC output.

**Control at 3.3 V works directly.** 3.3 V is inside the specified input range, so the ESP32
drives the SSR with no transistor or level shifter. It is near the bottom of the range, so set
the GPIO drive capability explicitly as with the DIM pin.

#### ⚠️ Assume the 40 A rating is fiction

Fotek SSRs are heavily counterfeited. Teardowns repeatedly find a **BTA16-600 (16 A) triac
inside — later batches downrated to ~12 A** — behind a 40 A label. Unless it came from an
authorised distributor, size your expectations to **12 A, not 40 A**.

That is still fine here, but only with heatsinking:

| | |
| --- | --- |
| Load | 850 W / 110 V = **7.7 A** |
| SSR forward drop at load | ~1.4 V |
| **Dissipation at 100 % duty** | **~11 W** |
| Dissipation at ~5 % holding duty | ~0.5 W |

**A heatsink is mandatory, not advisory.** Counterfeit units are reported to run hot at around
8 A bare, which is exactly this operating point. Use thermal paste and mount to a substantial
finned heatsink or metal panel.

The 11 W figure only applies at full duty — the ~60 s warm-up, and extended steam use. Steady
holding is roughly twenty times gentler. Size for the transient anyway; espresso machine
enclosures are already hot.

> **SSRs fail closed.** A shorted triac means the element is on permanently with no way for the
> firmware to intervene. This is the specific failure the machine's mechanical thermostat and
> thermal fuse exist to catch, and the reason they must stay in circuit.

**The two actuators are entirely separate.** The dimmer drives the pump and nothing else; the
SSR drives the heater and nothing else. They share no mains path and no control logic.

| Actuator | Load | Control |
| --- | --- | --- |
| Triac dimmer, GPIO42 + GPIO41 | Pump, 48 W | PSM cycle-skipping, 50–90 % |
| SSR, GPIO21 | Heater, 850 W | Slow PWM, 1 s window, 0–100 % |

Driven **time-proportionally** — a 1 s window, on for `duty × 1 s`. The SSR is electrically an
on/off device, but this is *not* bang-bang thermostat control: proportional power comes from
varying how much of each second it conducts.

```
duty 0.42  →  ████████░░░░░░░░░░░░   on 420 ms, off 580 ms, repeat
duty 0.90  →  ██████████████████░░   on 900 ms, off 100 ms, repeat
```

That is what makes a PID meaningful here. True bang-bang on a boiler this small and fast would
swing several degrees either side of setpoint.

Note the SSR therefore switches about once per second, indefinitely. Normal for a solid-state
relay; it would rapidly destroy a mechanical contactor. Phase-cutting a resistive
heater against a boiler's thermal mass buys nothing and only adds EMI. At 60 Hz a 1 s window
gives ~1.7 % resolution per whole mains cycle, which is far finer than the boiler can respond to.

Most SSRs sold as "zero-cross" already synchronise their own switching internally, so software
zero-cross alignment is optional. Check the part.

---

## Machine parameters

These are not yet known and are needed for PID seeding and for the simulator's thermal model.
Fill them in during bring-up rather than guessing:

| Parameter | Value | Why it matters |
| --- | --- | --- |
| Machine make and model | **Philco Coffee Express 15 Bar**, code **53901026**, 127 V | Context, and it settles the rows below |
| Heating element | **850 W** | Heating rate, PID gain scale. Confirmed against the manufacturer's spec. |
| Water tank | **1.6 L** | Manufacturer's spec |
| Boiler type | **A boiler, not a thermoblock** | Confirmed — it is sold as a spare part |
| Boiler metal | **Stainless steel**, mass unknown | The other half of the thermal capacity — **see the correction below** |
| Boiler water volume | **Unverified.** Owners guess 100-150 ml | Thermal capacity. Small — see below. |
| Pump | **ULKA 48 W, 110 V** — probably EP4FM | Half-wave. Drives the PSM design, see below. |
| Pump minimum useful power | **50 %** | Below this it buzzes without moving water. `pump_min_pct = 50`. |
| Shower spring | **~5 bar** | Nothing leaves the group below it, so this machine has **no free-flow state**. See above. |
| Drip mass after pump shutoff | *TBD* | Water in flight after the pump stops. Becomes `stop_lead_g`. |

**The boiler is stainless, not aluminium.** The `~250 g aluminium` that used to sit in this table
was a working assumption and it was wrong: Philco sell the replacement part as
`caldeira ... inox` (ref 753326, fitting 053902026 / 053902038 / 053902048 / PCF24 — the
`053902...` codes are the 220 V siblings of this machine's `53901026`). That matters to the
thermal model, because stainless carries roughly **1.6x the heat capacity per unit volume** of
aluminium: c is about half (0.50 vs 0.90 J/g/K) but density is three times higher (8.0 vs
2.7 g/cm³). It closes part of the gap between the old 650 J/K estimate and the measured 1350 —
not all of it, and the remainder is presumably the group head, the element and the fittings that
the estimate never counted.

**The water volume is still a guess, and the 100 ml figure below is not a measurement.** It came
from an estimate, and owners on the Brazilian forum put it at 100-150 ml by comparing against a
Silvia's 300 ml. Nothing published gives a number. Treat every "% of the boiler's volume" claim
in this document as provisional until someone measures it with the boiler out.

> **There is a community doing this exact modification.** The Clube do Café thread
> [*Philco Coffee Express 15 bar — troca de informações*](https://forum.clubedocafe.net/topic/8492-philco-coffee-express-15-bar-troca-de-informa%C3%A7%C3%B5es/)
> runs to a dozen pages of owners fitting PIDs, dimmers, OPVs and manometers to this machine, and
> there are printable mounts on [Thingiverse](https://www.thingiverse.com/thing:6167309). Worth
> reading before solving anything from scratch. They independently report the boiler dropping
> **95 °C to 70 °C over an extraction**, which corroborates the "a shot is a large thermal
> disturbance" finding below rather than contradicting it.

`stop_lead_g` and the boiler water volume are the two rows still genuinely unknown.

Usable pump range is therefore **50–90 %** — a 40-point window, not 90. The app's slider should
start at 50, not 0, and 0 should mean "off" rather than "very slow".

### What 850 W into 100 ml implies

Rough figures, good enough to size the control loop:

| Quantity | Estimate |
| --- | --- |
| **Measured** heating rate at full power | **0.63 °C/s** (M2, 46.0 → 72.25 °C in 41.5 s) |
| **Implied** total thermal mass | 850 / 0.63 ≈ **1350 J/K** |
| Cold start, 20 → 93 °C | **~2 min** |
| **Overshoot after cutting from full duty** | **~7 °C** — stored element energy |

The estimate that originally sat here (419 J/K water + 225 J/K metal = ~650 J/K, 1.3 °C/s,
56 s) was **half the real figure**. There is more mass in this boiler than the nominal 100 ml
plus 250 g of aluminium suggests. The measured numbers above supersede it.

**This is a small, fast boiler**, and two consequences follow:

1. **A shot is a large thermal disturbance.** A 36 g shot draws 36 % of the boiler's volume
   through it as cold water. Reheating that costs ~11 kJ against ~25.5 kJ available over a 30 s
   shot — so the element keeps up, but only at ~43 % average duty, with instantaneous demand
   around **550 W (~65 % duty)** at 1.8 g/s. Feedback alone reacts too late; see the
   feed-forward section in [05-control](05-control.md#feed-forward-from-pump-power).
2. **Steam capacity is very limited.** 100 ml of water does not make much steam. Expect short
   bursts and a rapid temperature drop. This is a property of the machine, not something the
   firmware can fix.

### How to measure the rest

- **Time constant and dead time** — from cold, drive the heater at a fixed duty (say 50 %) and
  log both sensors at 4 Hz until steady state. The resulting step response gives dead time and
  time constant directly, which seeds the PID.
- **Pump minimum** — ramp pump power up from 0 with a blind basket and note where water
  actually starts moving rather than the pump merely buzzing.
- **Drip mass** — pull a few shots, note the grams that accumulate between the pump stopping
  and the scale settling. Average it.

---

## Bring-up order

Wire and verify one subsystem at a time. Do not connect mains until the low-voltage side reads
sensibly.

0. **Check supply rails with a meter, before connecting any signal to the ESP32.** Every
   peripheral's VCC must read **3.3 V**, not 5 V. This is the one mistake here that quietly
   destroys GPIO pins rather than announcing itself.
1. **Board alone** — flash, confirm USB console, confirm Wi-Fi and `philcoino-s3.local`.
2. **Thermocouples** — both read room temperature. Unplug one and confirm the open-circuit flag
   is detected.
3. **Scale** — reads zero, responds to a known mass, calibrates.
4. **Dimmer, low voltage only** — confirm the ZC interrupt fires at 120 Hz with a scope on the
   DIM output, before the pump is connected.
5. **Mains, heater** — with the thermal fuse verified in circuit. Test every interlock
   deliberately before leaving it unattended.
6. **Mains, pump.**

Never leave the machine heating unattended until the interlocks in
[02-firmware](02-firmware.md#safety-interlocks) have each been triggered on purpose and
observed to work.
