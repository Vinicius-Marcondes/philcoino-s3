# 02 — Firmware

ESP-IDF **v6.0.2**, ESP32-S3. Core 0 runs the machine, core 1 runs the network.

## Layout

```
firmware/
  CMakeLists.txt
  sdkconfig.defaults
  partitions.csv
  main/
    main.c                       init, spawn the two cores' tasks
  components/
    philcoino_hal/               device drivers — thin, no policy
      include/hal.h              the peripheral boundary
      max6675_pair.{c,h}         both sensors, one shared clock
      ac_dimmer.{c,h}            ZC ISR + PSM accumulator
      hx711.{c,h}                bit-bang scale
      heater_ssr.{c,h}           slow-PWM output
      hal_sim.c                  CONFIG_PHILCOINO_SIM stand-ins
      sim_model.{c,h}            simulated physics — pure, host-testable
    machine/                     core 0 — real time
      machine.{c,h}              state machine, owns all state
      temp_controller.h          the swappable interface
      temp_bangbang.c            M0 placeholder
      temp_pid.{c,h}             M2
      shot.{c,h}                 shot guards and legacy/recipe execution
      recipe.{c,h}               bounded pressure/flow/soak step profiler
      pump_pressure.{c,h}        the pressure loop — PORTED, see CLAUDE.md
      safety.{c,h}               interlocks and fault latch
    api/                         core 1 — networking
      net.{c,h}                  Wi-Fi station + mDNS
      http_api.{c,h}             REST handlers
      ws_telemetry.{c,h}         10 Hz push
      web_ui.c                   serves the web UI out of the `web` partition
      ota.c                      firmware updates over the LAN, and rollback
      json.{c,h}                 serialise/parse the wire format
    store/
      config.{c,h}               settings struct + clamping — pure
      config_store.{c,h}         NVS persistence
  host-tests/                    pure logic compiled natively
```

`philcoino_hal/` knows about pins and timing but not about espresso. `machine/` knows about
espresso but not about GPIO numbers. `api/` knows about neither — it moves bytes.

> The component is **not** called `hal`. ESP-IDF ships its own component with that name, and
> shadowing it breaks any IDF component that depends on the real one (`esp_https_ota` fails
> first). The header is still `hal.h` and the functions are still `hal_*`; only the component
> directory carries the prefix.

Two components are split so their logic can be host-tested with no ESP-IDF coupling:
`config.c` away from `config_store.c`, and `sim_model.c` away from `hal_sim.c`. In both cases
the pure half holds the rules worth testing and the other half holds the platform calls.

## Tasks and cores

| Task | Core | Prio | Period | Job |
| --- | --- | --- | --- | --- |
| `ctrl` | 0 | 10 | 250 ms | read both thermocouples, tick the controller, set heater duty |
| `heater` | 0 | 9 | 10 ms | slow-PWM the SSR against duty over a 1 s window |
| `pump` | 0 | 11 | 10 ms | filter pressure, run the pressure loop, **sole caller of `phal_pump_set_pct()`** |
| `scale` | **1** | 3 | 20 ms | HX711 at 10 SPS, median-of-3, publish raw |
| ZC ISR | 0 | ISR | 120 Hz | PSM decision — IRAM-resident |
| `httpd` | 1 | 5 | — | REST **and the web UI's static files**, via `httpd_config_t.core_id = 1` |
| `telemetry` | 1 | 4 | 100 ms | snapshot state, push a WebSocket frame |

`ctrl` runs at 250 ms because that is the MAX6675 conversion time — see below. The controller
ticks on the same edge as the sensor read, so the PID always sees fresh data.

### Cross-core data flow

State flows **outward** and commands flow **inward**, and never the reverse:

- The control core owns every piece of machine state. A `portMUX_TYPE`-guarded snapshot struct
  is copied out for the telemetry task.
- Commands arrive from the API on a single FreeRTOS queue consumed by `ctrl`.
- **No networking task ever touches an actuator directly.** A REST handler that wants the pump
  at 40 % posts a command; it does not call the dimmer.

This keeps every actuator write on one task, on one core, which makes the safety module's job
tractable — there is exactly one place that can turn the heater on.

## ESP-IDF v6.0 specifics

### Splitting the cores takes four moves, not one

```
CONFIG_ESP_WIFI_TASK_PINNED_TO_CORE_1=y    # Wi-Fi driver task otherwise defaults to core 0
CONFIG_LWIP_TCPIP_TASK_AFFINITY_CPU1=y     # lwIP "tcpip" task otherwise has no affinity
```

plus `httpd_config_t.core_id = 1` at runtime, plus `xTaskCreatePinnedToCore(..., 0)` for each
control task.

> **Gotcha.** `esp_event_loop_create_default()` hardcodes `task_core_id = 0` and there is no
> Kconfig option to change it. Wi-Fi and IP event handlers therefore run on the control core no
> matter what the settings above say. Mitigation: keep those handlers trivial — set an
> event-group bit and return. Building a custom event loop on core 1 is possible but not worth
> the plumbing.

> **Gotcha.** `esp_intr_alloc()` allocates the interrupt **on the core that calls it**. The
> zero-cross ISR must be registered from inside the core-0 control task's init, not from
> `app_main`.

### WebSocket pushes must go through the work queue

`esp_http_server` is explicitly **not thread-safe**. Pushing a frame from a task other than the
server's own is only legal via `httpd_queue_work()`, which runs your callback inside the server
task — and only there may `httpd_ws_send_frame_async()` be called.

```c
static void ws_send(void *arg) {
    /* runs in the httpd task — safe */
    httpd_ws_frame_t f = { .type = HTTPD_WS_TYPE_TEXT, .payload = buf, .len = len };
    httpd_ws_send_frame_async(hd, fd, &f);
}

/* telemetry task, core 1 */
size_t n = MAX_CLIENTS;
int fds[MAX_CLIENTS];
if (httpd_get_client_list(server, &n, fds) == ESP_OK) {
    for (size_t i = 0; i < n; i++) {
        if (httpd_ws_get_fd_info(server, fds[i]) == HTTPD_WS_CLIENT_WEBSOCKET) {
            httpd_queue_work(server, ws_send, /* per-client arg */);
        }
    }
}
```

`max_open_sockets` defaults to 7, but **3 are reserved internally** — that is 4 real clients.
Set `lru_purge_enable = true` so a stale connection is dropped rather than a new one refused.

### One client must never be able to stall the server

A frame sent that way is a **blocking `send()` inside the only task that accepts connections**.
A client that stops reading — a phone that slept, or left the Wi-Fi, with the page open —
fills its TCP window in about a second, and from then on each send waits out the whole
`send_wait_timeout`. The original code queued a frame per client every 100 ms regardless and
ignored the result. Jobs arrived at 10/s and drained at one per 5 s. The httpd task never got
back to `accept()`, and the board **answered ping but refused every browser** while the heater
carried on regulating, until lwIP gave up retransmitting minutes later. It looked like a network
fault and it was not.

`ws_telemetry.c` now holds three rules:

- **At most one frame in flight per client.** A client still holding the last frame misses this
  one. The UI already tolerates gaps, since `t` is monotonic.
- **A failed send drops the client.** The work item marks it, and the telemetry task calls
  `httpd_sess_trigger_close()` on the next tick.
- **Never queue work from inside a work item.** `httpd_sess_trigger_close()` goes through
  `httpd_queue_work()`, and under `CONFIG_HTTPD_QUEUE_WORK_BLOCKING` that takes one of
  `CONFIG_LWIP_UDP_RECVMBOX_SIZE` (6) semaphore tokens, handed back only after a work item has
  *run*. A running work item still holds its own token, so calling it from there deadlocks the
  httpd task against itself as soon as the telemetry task holds the rest. This is why the close
  happens in the telemetry task and not in the work item that noticed the failure.

`http_api_start()` backs this up: `send_wait_timeout = 2` bounds the worst single stall, and
TCP keepalive (5 s idle, 3 probes 5 s apart) reaps a peer that vanished while idle, which no
retransmit timer would ever notice.

### The socket pool has to allow for a browser

We run `CONFIG_LWIP_MAX_SOCKETS=24` and `max_open_sockets = 20`, giving 17 real clients. That
looks extravagant for one machine and one user, and it is not.

A browser opens **several parallel TCP connections** to one origin to fetch a page and its
assets, on top of the telemetry WebSocket each open client holds. At the original 10 (7 usable),
one browser loading the web UI could fill the pool — and because `lru_purge_enable` is on, the
connection evicted is the **least recently used**, which is precisely a server-push telemetry
socket that has been quietly receiving and sending nothing. Another client's live view would die,
silently, whenever somebody opened the UI.

This reasoning used to be written in terms of "the phone" versus "the web UI on a laptop". There
is no phone app any more, but the failure is unchanged and the headroom is still required: a
kitchen phone browser and a laptop browser are two clients, and one reloading must not kill the
other. **Do not shrink this pool on the grounds that the native app is gone.**

`lru_purge_enable` is still the right setting; it just needs enough headroom that the thing it
purges is genuinely stale. Note the ceiling: `max_open_sockets` may not exceed
`CONFIG_LWIP_MAX_SOCKETS - 3`, and `httpd_start()` rejects the whole config if it does.

**Each socket also needs a TCP control block, from a different pool.** `CONFIG_LWIP_MAX_ACTIVE_TCP`
defaults to 16, below the 20 sessions httpd allows. Past 16, lwIP drops an incoming SYN with no
reset: it reclaims only TIME_WAIT, LAST_ACK and CLOSING blocks, never an equal-priority live one.
httpd's LRU purge counts to 20, so it never fires. We run it at 24, equal to
`CONFIG_LWIP_MAX_SOCKETS`. Keep it there or above. An existing `sdkconfig` sets the old value
explicitly, so change it in place, not only in `sdkconfig.defaults`.

### Serving the web UI from the same server

`web_ui.c` mounts the `web` SPIFFS partition read-only and registers a **wildcard catch-all**,
which requires `cfg.uri_match_fn = httpd_uri_match_wildcard`. Three things about that:

- The switch is safe for the existing `/api/...` routes. `httpd_uri_match_wildcard` only treats
  a template as a pattern when it *ends in* an asterisk or question mark, and all of them are
  literal strings.
- **The catch-all must be registered last, and `web_ui_start()` must be called last.**
  `httpd_register_uri_handler()` rejects duplicates by running the server's matcher over the
  table it already has, so once a match-everything template is in there, every later
  registration comes back `ESP_ERR_HTTPD_HANDLER_EXISTS`. `main.c` wraps the other registrations
  in `ESP_ERROR_CHECK`, so getting this backwards panics the board on boot rather than failing
  quietly. New routes go **above** the `web_ui_start()` call.
- An unmatched `/api/...` path still 404s as JSON. Only non-API paths fall through to
  `index.html`, which is the rewrite rule a client-side-routed SPA needs.

Loading the page stalls telemetry briefly: `CONFIG_HTTPD_QUEUE_WORK_BLOCKING=y` means the
telemetry task blocks on the server's control socket while the httpd task streams a file. It is
a few hundred milliseconds, once, at page load. The UI holds its last frame and `t` is
monotonic so a client can see the gap. Not worth engineering around.

Serving from SPIFFS also means a burst of SPI-flash reads, which disable the flash cache — see
the next section. The zero-cross ISR's complete direct path is checked for IRAM/DRAM safety, so
loading the web UI mid-shot is safe.

Receiving a frame uses the two-call pattern: `httpd_ws_recv_frame(req, &pkt, 0)` fills
`pkt.len`, then allocate and call again with the real length.

### Flash writes stall non-IRAM interrupts

Every `nvs_commit()` — every time a setpoint is saved — disables the flash cache for tens to
hundreds of milliseconds. Any ISR that is not fully IRAM/DRAM-resident **stalls** for that
whole window.

The zero-cross ISR is hard real-time, so it must be:

- `IRAM_ATTR`, registered with `ESP_INTR_FLAG_IRAM`
- touching only DRAM — no `.rodata`, no PSRAM
- calling only IRAM-resident functions, including indirectly

A read-only lookup table in `.rodata`, accessed from an IRAM ISR, is the classic silent
violation: it works until someone saves a setting mid-shot. PSM avoids that *data* problem
structurally — it needs no table — but that does not place its code. The real ISR calls
`psm_should_conduct()`, which is explicitly `IRAM_ATTR`; the GPIO accessors are placed in IRAM
by `CONFIG_GPIO_CTRL_FUNC_IN_IRAM=y`.

`scripts/check-isr-iram.sh` runs after every firmware build. It resolves the direct calls from
every registered `ESP_INTR_FLAG_IRAM` GPIO ISR against the final ELF and rejects mapped-flash
code or object `.rodata` references. Indirect calls through function pointers still need manual
review.

### Other v6.0 deltas

| Change | Effect |
| --- | --- |
| `esp_wifi_init()` no longer idempotent | Second call returns `ESP_ERR_INVALID_STATE` |
| `esp_vfs_console` renamed `esp_stdio` | Console Kconfig moved |
| In-tree `json` component removed | Use managed `espressif/cjson` |
| mDNS out of tree | Managed component, `espressif/mdns` `^1.11.3` (no v2 exists) |
| lwIP task renamed `tiT` → `tcpip` | Only matters if filtering task names |
| Minimums raised | Python 3.10, CMake 3.22.1 |

### sdkconfig essentials

```
# board
CONFIG_ESPTOOLPY_FLASHSIZE_16MB=y
CONFIG_SPIRAM=y
CONFIG_SPIRAM_MODE_OCT=y            # default is QUAD — must be set explicitly for N16R8
CONFIG_SPIRAM_SPEED_80M=y           # 120M is documented as crash-prone with thermal swing
CONFIG_GPIO_CTRL_FUNC_IN_IRAM=y     # GPIO accessors used by cache-safe GPIO ISRs
CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG=y

# core split
CONFIG_ESP_WIFI_TASK_PINNED_TO_CORE_1=y
CONFIG_LWIP_TCPIP_TASK_AFFINITY_CPU1=y

# websocket
CONFIG_HTTPD_WS_SUPPORT=y           # defaults to n
CONFIG_HTTPD_QUEUE_WORK_BLOCKING=y  # don't silently drop telemetry on a burst

# radio
CONFIG_ESP_PHY_MAX_WIFI_TX_POWER=10 # ceiling; net.c sets the operating point
```

### The radio runs at 10 dBm, not 20

The board sits beside the router, so the IDF default of 20 dBm is about ten times the power the
link needs — and every dB of it is paid for in transmit current spikes, on a rail shared with the
control electronics a few centimetres from an SSR and mains wiring.

Two settings, and they do different jobs:

- `CONFIG_ESP_PHY_MAX_WIFI_TX_POWER=10` is a **ceiling**, applied from PHY init. Kconfig range is
  10-20 dBm.
- `esp_wifi_set_max_tx_power()` in `net_start()` is the **operating point**, in 0.25 dBm units
  (range `[8, 84]` == 2-20 dBm). It must be called *after* `esp_wifi_start()`; before it, there is
  no PHY to configure and the value is discarded silently.

The driver quantises to the levels the PHY actually supports, so `net.c` logs the readback rather
than assuming the request took. Raise `WIFI_TX_POWER_QDBM` if the machine is ever moved away from
the router.

Power save is **explicitly off**: `net_start()` calls `esp_wifi_set_ps(WIFI_PS_NONE)`. Power-save
parks the radio between beacons, and this machine pushes live telemetry over a WebSocket, which
trades milliwatts for latency and dropped frames on the one thing the UI exists to show. It has
to be *asked for*. This section used to say it was avoided by never calling `esp_wifi_set_ps()`,
but the IDF's station default is `WIFI_PS_MIN_MODEM`, so power save was on all along. Pings to a
board beside the router ran 35–116 ms.

Leave `CONFIG_ESPTOOLPY_OCT_FLASH` **unset** — the N16R8 is quad flash with octal PSRAM. Seeing
`dio` in the generated image header on the S3 is expected even when QIO is selected; the S3
negotiates flash mode by other means.

### Partition table

Two app slots, so firmware can be pushed over Wi-Fi:

```csv
# Name,     Type, SubType,  Offset,   Size,  Flags
nvs,        data, nvs,      0x9000,   0x6000,
phy_init,   data, phy,      0xf000,   0x1000,
otadata,    data, ota,      0x10000,  0x2000,
ota_0,      app,  ota_0,    0x20000,  3M,
ota_1,      app,  ota_1,    ,         3M,
web,        data, spiffs,   ,         2M,
```

Resolved offsets: `ota_0` `0x20000`, `ota_1` `0x320000`, `web` `0x620000`. That is 8.125 MB of
the 16 MB committed, and the app binary is ~950 KB, so each 3 MB slot keeps the headroom the
single `factory` partition had.

**There is deliberately no `factory` partition.** With one, the bootloader falls back to it
whenever `otadata` is invalid — so a rollback from `ota_1` would land on whatever was flashed at
the bench rather than on the firmware that was running an hour ago. With only `ota_0`/`ota_1`,
a rollback lands on the previous real image.

App partitions must be 64 KB aligned, so `ota_0` starts at `0x20000` and the 56 KB after
`otadata` is unused. `otadata` itself must be exactly `0x2000` — two sectors, because the
bootloader keeps two generations and picks the newer valid one.

Three things that follow from this and will otherwise be found the hard way:

- **`nvs` did not move.** Config and Wi-Fi credentials survive the layout change. But the change
  itself needs one full `./pc flash` over the UART bridge per board; OTA cannot install a new
  partition table.
- **`idf.py app-flash` writes `ota_0`**, the default app partition. If an OTA has left the board
  booting `ota_1`, that write lands in a slot nothing runs — the flash succeeds and the new code
  simply is not there. `./pc flash --app-only` erases `otadata` first so the bootloader goes back
  to `ota_0`, which is the slot it is about to write.
- **`./pc erase-web` moved** with the partition, from `0x310000` to `0x620000`.

### OTA and rollback

`components/api/ota.c` serves `GET`/`POST /api/ota` — see `docs/03-api.md` for the contract. The
both halves: `POST /api/ota` writes the standby app slot,
`POST /api/ota/web` rewrites the `web` SPIFFS partition. The cable is only for recovery and for
the one-time partition-table change.

The two are deliberately different operations. An app image lands in the slot that is **not**
executing, so the write is inherently safe and the old firmware is still there to fall back to;
it takes effect on the next boot and rolls back if that boot fails. The web image overwrites the
**only** copy there is, live — so it needs the filesystem unmounted underneath it
(`web_ui_unmount()` / `web_ui_mount()`, callable only from the httpd task, which is safe purely
because `esp_http_server` is single-tasked and no other request can be holding an open `FILE*`).
It needs no reboot at all, and it has nothing to fall back to: a failed web push leaves the
catch-all answering the same readable 503 as an unflashed board, which is precisely the
best-effort behaviour `web_ui.c` was already written for.

The web partition is erased and written a sector at a time rather than erased whole up front.
One 2 MB erase is a single ~10 s call during which the handler is not reading the socket at all;
interleaving keeps the transfer moving and keeps each cache-disable window short.

`CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y` means a freshly booted OTA image starts as
`PENDING_VERIFY` and reverts on the next reset unless it confirms itself.
`ota_mark_valid()` does that from the **very end of `app_main`**, and the placement is the whole
mechanism: `config_store_init`, `phal_init`, `machine_start`, `http_api_start`,
`ws_telemetry_start` and `ota_register` are all `ESP_ERROR_CHECK`-wrapped above it, so an image
that cannot bring any of them up aborts, resets, and the bootloader restores the previous slot.
No timer, no soak, no extra code.

The limit is worth stating plainly: this catches a push that does not boot, not a bug that
appears ten minutes later. Confirming after an N-second soak would catch more, at the cost of a
new failure mode — a board that boots slowly, or loses power during the soak, reverts a
perfectly good image.

Two effects of writing flash while the machine runs, both of which the idle requirement on
`POST /api/ota` is there to make moot:

- **The HTTP server is single-tasked.** For the ~10–20 s of an upload, `/api/state`, the web UI
  and the `/ws` push all wait. `CONFIG_HTTPD_QUEUE_WORK_BLOCKING` means telemetry blocks rather
  than dropping frames, and resumes.
- **Flash writes disable the cache on both cores.** `CONFIG_SPI_FLASH_ERASE_YIELD_DURATION_MS`
  caps each burst at 20 ms — well inside the 5 s task watchdog — but the 10 ms heater and pump
  ticks jitter through an upload. The zero-cross handler is `IRAM_ATTR` and installed with
  `ESP_INTR_FLAG_IRAM` (`ac_dimmer.c`). Its direct path is checked after every build by
  `scripts/check-isr-iram.sh`, so it keeps firing through a cache disable regardless.

---

## Drivers

### Dual MAX6675

`spi_bus_config_t` has exactly **one `miso_io_num` per bus**, so two sensors on separate data
lines cannot share a hardware SPI bus. Two SPI hosts do not rescue it either: the GPIO *output*
matrix lets only one peripheral drive a given pad, so two masters cannot both drive GPIO4.
(There is a theoretical hack running the second host as an SPI *slave* fed the clock through the
input matrix, but it needs private headers, solves a CS synchronisation problem, and has no
prior art. It is not worth it for two slow thermocouples.)

**Bit-banging is the right answer, not a workaround.** The MAX6675 is read-only, has no minimum
clock rate and no internal timeout, so a software clock at any speed is within spec — a
stretched or jittery clock is harmless. Assert both chip selects together, toggle GPIO4, and
sample GPIO5 and GPIO8 on the same edge. Sixteen iterations yields both temperatures in one
pass.

```c
/* Implemented in components/philcoino_hal/max6675.c */
gpio_set_level(PIN_TC_CS_BREW, 0);
gpio_set_level(PIN_TC_CS_STEAM, 0);
esp_rom_delay_us(10);
for (int i = 15; i >= 0; i--) {
    gpio_set_level(PIN_TC_SCK, 0);
    esp_rom_delay_us(2);
    wb |= (uint16_t)gpio_get_level(PIN_TC_SO_BREW)  << i;   /* sample while LOW */
    ws |= (uint16_t)gpio_get_level(PIN_TC_SO_STEAM) << i;
    gpio_set_level(PIN_TC_SCK, 1);
    esp_rom_delay_us(2);
}
gpio_set_level(PIN_TC_SCK, 0);
gpio_set_level(PIN_TC_CS_BREW, 1);
gpio_set_level(PIN_TC_CS_STEAM, 1);
```

**Sample while the clock is LOW, before any rising edge.** CS going low presents D15, and each
subsequent *falling* edge shifts the next bit out. This ordering is what Adafruit's and
RobTillaart's drivers both use. Sampling on the other side of the clock is the classic MAX6675
bug: it yields a value that looks fine at room temperature and is wrong once things are hot.

**No critical section.** An earlier draft of this document wrapped the read in
`portDISABLE_INTERRUPTS()` to "keep both channels bit-aligned". That is unnecessary — both
channels are sampled in the same loop iteration, so they cannot drift apart, and the part has no
internal timeout, so preemption mid-read is harmless. Both reference libraries bit-bang with
interrupts live. This matters from M3 onward: the zero-cross ISR shares this core and must not
be blocked by a sensor read.

**Sample no faster than every 250 ms.** Conversion takes 220 ms worst case, and polling faster
does not corrupt the reading — it returns a *stale repeated* one, which is worse, because it
looks valid. A PID fed duplicated samples will see zero derivative and mistune itself.

The same 220 ms applies from **power-up**, and the control task starts reading well before it
has elapsed. Before the first conversion the part returns a framing-valid word whose temperature
bits are all zero — `max6675_decode()` accepts it, because it only rejects `0x0000` and `0xFFFF`
outright, and the open-circuit bit is clear. A clean, confident 0.00 °C is the result, which is
why the first sample is discarded rather than judged; see [Safety interlocks](#safety-interlocks).

Enable pull-ups on both data pins and only trust a value while CS is low.

### AC dimmer — PSM

The pump is a vibratory solenoid. Chopping a half-cycle mid-conduction feeds it a sharp-edged
current pulse that excites the plunger and makes it buzz. Instead, conduct or skip **whole
mains cycles**, chosen by a Bresenham accumulator.

**Decisions are made every second ZC edge, not every edge.** The ULKA has an internal series
diode and therefore strokes once per *full* cycle; deciding at 120 Hz aliases against the mains
polarity and kills the pump at exactly 50 % — see
[01-hardware](01-hardware.md#the-ulka-is-a-half-wave-load--this-constrains-psm).

The production ISR delegates the accumulator to the testable `psm_should_conduct()` routine;
that definition is `IRAM_ATTR`. The expanded form below illustrates the same calculation, not
the real function boundary.

```c
static void IRAM_ATTR zc_isr(void *arg) {
    s_last_zc_us = esp_timer_get_time();      /* missed-ZC watchdog */

    /* Two ZC edges per full mains cycle; the pump only strokes once per
       full cycle because of its internal diode. Decide on every 2nd edge
       and hold the gate for the whole cycle — the pump's diode picks the
       half it wants, so we never need to know the polarity. */
    if (s_half ^= 1) return;                  /* skip the mid-cycle edge */

    s_acc += s_power_pct;                     /* 0..90, already capped */
    if (s_acc >= 100) {
        s_acc -= 100;
        gpio_set_level(DIM_PIN, 1);           /* conduct this whole cycle */
    } else {
        gpio_set_level(DIM_PIN, 0);           /* skip it */
    }
}
```

Power is `N_on / N_total` — **exactly linear, no correction curve at all**. Decision rate is
60 Hz, so 50 % is 30 strokes/s and 90 % is 54. See [05-control](05-control.md#pump-psm) for why
this beats phase-angle control here.

> Holding the gate high across the zero crossing is deliberate, and it matches the board's
> spec — DIM is documented as a logic *level* that turns the triac on and off, not an
> edge-triggered pulse input. With the gate still asserted the triac would ordinarily conduct
> the next half-cycle too, but the pump's diode blocks it, so no current flows. The triac simply
> sees reverse voltage, which is normal for it.

The DIM input draws **>10 mA**, which is above an ESP32-S3 GPIO's default drive. Set it
explicitly during init, before arming the interrupt:

```c
gpio_set_drive_capability(DIM_PIN, GPIO_DRIVE_CAP_3);
gpio_set_level(DIM_PIN, 0);                 /* low BEFORE the ISR is armed */
```

Boot and fault behaviour: DIM is driven low **before the interrupt is armed**. The 90 % cap is
applied inside this driver, so no API path can exceed it. A missed-ZC watchdog (no edge for
> 20 ms, i.e. more than ~2.4 half-cycles) forces DIM low and raises a fault.

### HX711

PD_SCK held high beyond **60 µs powers the chip down**, so the 24 data clocks plus the
gain-select pulses run inside a critical section:

```c
static portMUX_TYPE s_mux = portMUX_INITIALIZER_UNLOCKED;

portENTER_CRITICAL(&s_mux);
for (int i = 0; i < 24; i++) {
    gpio_set_level(HX_SCK, 1);
    esp_rom_delay_us(1);
    data = (data << 1) | gpio_get_level(HX_DT);
    gpio_set_level(HX_SCK, 0);
    esp_rom_delay_us(1);
}
for (int i = 0; i < gain_pulses; i++) { /* 1..3 */ }
portEXIT_CRITICAL(&s_mux);
```

At ~2 µs per half-bit the whole read is around 55 µs, giving roughly 25× margin on the per-pulse
budget. `portENTER_CRITICAL` disables interrupts on the current core only, which is enough to
stop a task switch or same-core ISR from stretching a pulse past the limit.

> **Moved to core 1 in M4.** This originally sat on core 0 and was called the one real
> contention point, because `portENTER_CRITICAL()` would occasionally delay the zero-cross ISR.
> Once M3 actually put that ISR on core 0, the cheaper answer was to move the scale instead:
> the critical section only disables interrupts on the *calling* core, so the interaction is
> removed rather than bounded. At 10 SPS the read is ~0.55 ms/s, so this is insurance, not
> rescue — but it costs nothing.
>
> (Historic note, kept because the reasoning still applies if anything moves back: PSM tolerates this far better
> than phase control would — a late decision still conducts a whole clean half-cycle rather
> than a mistimed partial one. Leave a comment in the code saying so, and if it ever does bite,
> the fix is to drive the HX711 clock from a GPTimer state machine instead.

### Heater SSR

A 1 s window; on for `duty × 1 s`. The `heater` task ticks at **10 ms** and compares elapsed
window time against the threshold. Duty is written by `ctrl` and read here — one writer, one
reader.

Enforce a **20 ms minimum on-time** and carry the unspent fraction into the next window, so a
1–2 % duty during the approach to setpoint produces a real pulse every other window instead of
being rounded away. Details and the rationale are in
[05-control](05-control.md#minimum-on-time-and-dithering).

---

## State machine

```
                 ┌──────┐
        ┌───────►│ IDLE │◄────────┐
        │        └───┬──┘         │
        │      mode  │  mode      │ shot ends
        │      brew  │  steam     │ or stop
        │            ▼            │
   mode │        ┌───────┐    ┌───┴──────┐
   idle │        │ BREW  ├───►│ EXTRACT  │
        └────────┤       │    │          │
                 └───────┘    └──────────┘
                 ┌───────┐
                 │ STEAM │
                 └───────┘

   any state ──── interlock trips ────► FAULT ──── /api/fault/clear ────► IDLE
```

`COOLDOWN` and `MANUAL` are deliberately absent from the diagram above: neither is reachable by
a mode change (`machine_mode_from_str()` accepts only `idle`, `brew` and `steam`), and both are
entered by their own endpoint and leave on their own — a cooldown that lands hands over to
`BREW` if it was started from `BREW` or `STEAM` and returns to `IDLE` otherwise, and one that
times out or stalls drops to `IDLE`. `EXTRACT` is not a machine mode either —
it is a shot running inside `BREW`, which is why it has its own three phases below.


| State | Heater | Pump |
| --- | --- | --- |
| `IDLE` | off | off |
| `BREW` | PID to brew setpoint, bottom sensor | off |
| `EXTRACT` | PID continues | preinfusion → soak (**off**) → extraction — see [05-control](05-control.md#shot-control) |
| `STEAM` | PID to steam setpoint, top sensor | off |
| `FAULT` | **forced off every pass** | **forced off every pass** |

## Safety interlocks

All live in `safety.c`. All force heater duty to 0, pump to 0, and latch a fault.

Over-temperature is **mode-aware**, and the values below are the shipped ones — an earlier
version of this table said 110/165 and was never updated. Offsets are clamped to ±20 °C, so no
offset can hide a real over-temperature.

| Interlock | Trigger |
| --- | --- |
| Over-temperature, brewing | brew probe > **100 °C** |
| Over-temperature, boiler hot | brew probe > **140 °C** — applies while steaming, while cooling down, and until a boiler that has been steaming comes back under 95 °C. Keyed to the BOILER, not the mode: a hot boiler is hot whichever mode is selected, and keying it to the mode latched a fault on every exit from steam. **Seeded from the first *plausible* reading after boot, and again after clearing a fault that latched with the heater off** — not from tick one, which the MAX6675 often reports as 0.00 °C (see "Implausible reading" below). Seeding from tick one brought the hot-boot fault back, and without the re-seed on clear it could never be dismissed. A fault that latched while heating (`brew`, `steam`, `manual`, or any duty) is *not* re-seeded: a PID overshoot to 101 °C must keep the 100 °C ceiling through the clear. After a cooldown landing the 100 °C ceiling re-arms at the brew setpoint rather than at 95 °C. |
| Over-temperature, steam probe | steam probe > **140 °C**, all modes |
| Thermocouple open | MAX6675 bit 2 set |
| Implausible reading | ≤ 0 °C, NaN, above 300 °C, or a > 50 °C jump between samples. The FTARB03-K probes are rated to 250 °C, so anything past 300 °C is a dead sensor, not a hot boiler. **The first sample after power-on or a fault clear is discarded rather than judged** — the MAX6675 needs ~220 ms from power-up before its first conversion, and read before that it returns a framing-valid word whose temperature bits are all zero: a clean 0.00 °C, which is ≤ 0 and latched on every cold boot. One tick, 250 ms, and only this verdict; open circuit, both ceilings and the stale clock stay armed from tick one. The jump check needs a baseline and was already skipped on the first sample. |
| Sensor stale | no valid reading for > 2 s |
| Runaway | > 95 % duty for > 120 s with < 5 °C rise |
| Steam left on | dwell in steam mode > `SAFETY_STEAM_IDLE_MS` (**15 min**) |
| Missed zero-cross | no ZC edge for > 20 ms |
| Task watchdog | control task fails to check in |
| Boot / reset | SSR low and DIM low asserted **before** Wi-Fi starts |

> **The fault path must actively drive the outputs low on every pass — not set a flag and trust
> the next loop iteration to read it.** A fire-and-forget fault flag leaves the SSR in whatever
> state the last PID output put it in, which for a runaway is exactly the wrong state. Write the
> fault handler as a loop that re-asserts heater-off and pump-off each time round, and keep
> feeding the watchdog inside it so the MCU does not reset out from under a legitimate fault.

Faults latch. They clear only via `POST /api/fault/clear`, never automatically — an interlock
that self-clears will oscillate and hide the underlying problem.

The `pump_cap_pct` limit of 90 % is enforced in the dimmer driver, independently of any check
in the API or the app.

---

## Simulator

`CONFIG_PHILCOINO_SIM` swaps `hal/` for `hal_sim.c`, which models a first-order boiler with dead
time and a fake scale that fills at a rate proportional to pump power. Everything above the HAL
— the state machine, the PID, the safety module, the API, mDNS — runs unmodified.

A bare ESP32-S3 with nothing wired to it then serves the real API, so the app is developed
against the actual firmware rather than a second implementation that can drift. The cost is one
conditional per HAL module.

## Host tests

`host-tests/` compiles the pure logic natively with no ESP-IDF dependency:

- PID against a first-order-plus-dead-time plant — no overshoot from cold, no windup
- PSM accumulator — average duty over a window matches the requested percentage
- Shot termination — by weight, with the predictive lead (brew-by-time was dropped)
- The shot profile — preinfusion → soak → extraction, the phase clocks, and the no-progress
  exemption that stops a long soak from aborting its own shot
- MAX6675 word decoding, including the fault bit
- Unit conversions and config clamping

Run with `cmake -B build && cmake --build build && ctest`. This is where control logic gets
debugged, not on a hot boiler.

## Recipe storage and execution

The recipe executor uses a fixed 16-step array, copied by value through the existing command
queue. The control task holds one immutable execution recipe, while the API reads a guarded
copy. Its receive buffer is static to avoid putting a full recipe on the control task stack.
The HTTP task has a 12 KiB stack for its larger command locals; recipe request bodies and read
responses use bounded heap allocations released by the handler. No allocation occurs while
advancing steps. There is no NVS recipe write. [10-recipes](10-recipes.md) records the control
contract and the distinction between this transient execution copy and a persistent library.
