# 04 — Mobile app

iOS first, Android later. Expo SDK 57 (React Native 0.86, React 19.2), TypeScript,
`expo-router`.

> **Built.** `app/` — bundles clean, typechecks under `strict`, and both Info.plist keys are
> confirmed present in the prebuilt project. Not yet run on a physical device.
>
> Routes live in **`app/src/app/`**, not `app/app/`, via the router plugin's `root` option — the
> Expo project *is* the repo's `app/` directory and the doubling read badly.
>
> `ios/` and `android/` are gitignored: Continuous Native Generation rebuilds them from
> `app.config.ts`, and committing them lets the config and the native project silently diverge.

Deliberately plain. This is a control panel for one machine, used by one person, standing in a
kitchen. It needs to be legible at a glance and it needs to not lie about the machine's state.

## Why a development build, not Expo Go

Expo Go is a fixed prebuilt binary — it cannot carry custom Info.plist keys, and this app needs
two of them. Run `expo prebuild` once, then `expo run:ios --device`.

A free Apple ID is sufficient for personal use. The provisioning profile expires every 7 days;
re-running `expo run:ios --device` re-signs it.

## Discovery and connection

**No Bonjour library.** iOS routes `.local` hostnames through mDNSResponder at the OS level, so
`fetch('http://philcoino-s3.local/api/state')` and `new WebSocket('ws://philcoino-s3.local/ws')`
resolve against the ESP32's own mDNS responder without any discovery code. That removes
`react-native-zeroconf` and the native module it drags in from the project entirely.

### Required Info.plist keys

Both are required, and the failure mode without them is **silent** — no error, no callback, the
request simply never completes. Set them via `ios.infoPlist` in `app.config.ts`:

```ts
ios: {
  infoPlist: {
    NSLocalNetworkUsageDescription:
      "Connects to your espresso machine on your Wi-Fi.",
    NSAppTransportSecurity: {
      NSAllowsLocalNetworking: true,
    },
  },
},
```

- `NSLocalNetworkUsageDescription` — resolving a `.local` name is itself a Local Network
  operation, so this is needed even though we never browse for services. Must be at the top
  level of Info.plist; putting it in `InfoPlist.strings` fails silently.
- `NSAllowsLocalNetworking` — App Transport Security applies to `ws://` exactly as it does to
  `http://`, because React Native's iOS WebSocket is SocketRocket over CFNetwork. This is the
  correct minimal key; `NSAllowsArbitraryLoads` is a blunt instrument and unnecessary here.
- `NSBonjourServices` is **not** needed — we never call a browsing API.

### Host override

The iOS Local Network permission prompt is documented as firing inconsistently across recent
iOS versions. So the host is a **persisted, user-editable field**, defaulting to
`philcoino-s3.local`, stored in AsyncStorage.

A raw IP address bypasses both the Local Network permission and ATS entirely, which makes it a
genuinely reliable fallback rather than a workaround. If `.local` misbehaves, typing
`192.168.1.x` will work.

> **Measured against the real device during M0:** `.local` resolution is resolver-specific, not
> universal. `curl` and macOS resolve `philcoino-s3.local` fine because they call `getaddrinfo`,
> but **Bun's WebSocket client silently fails** on it — it uses its own resolver, never consults
> mDNS, and the socket simply never opens with no error. `scripts/ws-probe.ts` works around this
> by resolving with `dns.lookup()` first and connecting by IP.
>
> This should not affect the app: RN's iOS WebSocket is SocketRocket over CFNetwork, which uses
> the system resolver and does consult mDNSResponder. But it is a concrete reminder that "the
> hostname doesn't work" often means the *client's* resolver, not a broken device — try the IP
> before suspecting the firmware.

## Screens

Three tabs.

### Live

The default screen and the one that matters.

```
┌─────────────────────────────┐
│  ●  philcoino-s3.local         │   connection dot: green / amber / red
├─────────────────────────────┤
│                             │
│      93.1 °C                │   brew temp, large
│      ──────────── 93.0      │   setpoint marker
│                             │
│      118.4 °C   steam       │   secondary
│                             │
│  heater  ████████░░░░  42%  │
│  pump    ██████████░░  68%  │
├─────────────────────────────┤
│      18.24 g    1.82 g/s    │
│      0:12       → 36.0 g    │
├─────────────────────────────┤
│  [ Idle ] [ Brew ] [ Steam ]│
│                             │
│      ┌───────────────┐      │
│      │     STOP      │      │
│      └───────────────┘      │
└─────────────────────────────┘
```

- Mode is a segmented control; changing it posts `/api/mode`.
- The big button is Start when idle and Stop during a shot. It is the largest touch target on
  the screen, because it is the one you reach for with a cup in the other hand.
- When a fault is latched, the whole screen is replaced by the fault code, an explanation, and
  a Clear button. No partial UI, no ambiguity about whether the machine is live.

### Settings

Plain list of numeric fields, each writing `PATCH /api/config` on blur (debounced — every write
commits to NVS).

- Brew setpoint, steam setpoint
- Brew offset, steam offset — with a note explaining these correct boiler-metal readings
  against actual water temperature
- Preinfusion power and duration, extraction power
- Pump minimum
- Pump cap — **displayed but not editable**, fixed at 90 %
- Default shot targets, weight and time
- Stop lead (grams)
- Host address

### Scale

- Live weight, large
- **Tare** — posts `/api/scale/tare`
- **Calibrate** — prompts for a known mass, posts `/api/scale/calibrate`

## State and plumbing

One Zustand store, fed by a single WebSocket connection. REST calls are plain `fetch` wrappers
that optimistically update and reconcile on the next telemetry frame.

```
useMachine()
  ├── telemetry     latest frame, 10 Hz
  ├── config        from GET /api/config, refetched after any PATCH
  ├── connection    'connecting' | 'open' | 'retrying' | 'offline'
  └── actions       setMode, startShot, stopShot, setPump, tare, calibrate, clearFault
```

### Reconnection

Hand-rolled, roughly forty lines — no library warrants a dependency here.

- Exponential backoff with jitter, starting ~500 ms, capped at ~15 s.
- An `AppState` listener drops the socket on `background`/`inactive`, since iOS severs
  background sockets anyway and pretending otherwise produces confusing state.
- On return to `active`, reconnect **immediately** without waiting out the backoff, and refetch
  `/api/state` so the UI is correct before the first frame arrives.
- The connection dot reflects real socket state. It never shows green optimistically.
- **Green open, amber only on the first attempt, red once an attempt has failed**, with
  `machine off` in the status line. Switching the machine off is a STATE, not an error: it
  belongs in the header, not in a banner that has to be dismissed. Background refetches are
  therefore silent.
- **A banner means the machine answered and refused** — 409 brew mode required, 400 bad target,
  500 no scale. Those are actionable. An unreachable machine never raises one, and that is
  enforced at a single point in the store rather than per caller, so it holds for every code
  path instead of the ones somebody remembered.

### Telemetry rate

10 Hz JSON is nothing for the New Architecture — orders of magnitude below what causes bridge
pressure. No batching or throttling needed.

## Charts

Out of scope for the MVP. Numeric readouts and a shot timer are enough to pull good coffee.

When a live temperature curve is wanted, `react-native-gifted-charts` is pure JS and adds no
native module. `victory-native` / Skia is smoother but only worth it if the chart becomes a
focus rather than a garnish.

## Safety note

The pump slider clamps to `pump_cap_pct` client-side, but **the firmware clamps independently
in the dimmer driver**. The UI is a convenience, not a safety device — never rely on it to
enforce a limit, and never add a control that would be unsafe if the app had a bug.

Note the pump slider's range is **50–90 %**, not 0–90 %. Below 50 the ULKA buzzes without
moving water, so the slider bottoms out at `pump_min_pct` and a separate off state handles 0.
A slider that travels through a dead zone is a slider that feels broken.

## As built — deltas from this spec

Three things the machine grew after this document was written, now in the app:

- **Cool down** on Live, shown whenever the boiler is well above brew setpoint. Single-boiler
  machines have to flush to get from steam temperature back to brew.
- **Fault explanations.** The fault screen carries a sentence per code rather than the bare
  string — `zc_lost` meaning "the pump switch is probably off" is not something to rediscover
  while standing at a stopped machine.
- **Steam PID fields** in Settings, separate from the brew set.
- **A preinfusion on/off switch.** The firmware disables preinfusion with a duration of zero —
  `shot.c` falls straight through to extraction — but exposing only the number means the user has
  to *know* that 0 is the off switch. The toggle writes it for them and remembers the duration to
  restore, so no config field and no migration were needed for it.

One thing in this spec that is **not** built: the pump slider referenced under *Safety note*
below. Manual pump control has no place in the three screens, and `/api/pump` is a
commissioning tool. The safety reasoning still applies to whatever eventually exposes it.

## Tooling

```sh
bun install                  # package manager
bunx expo run:ios --device   # Metro still does the bundling
```

Bun is fine as the package manager. If Metro fails to resolve a transitive dependency (a known
open Bun issue), promote that dependency to a direct entry in `package.json`.
