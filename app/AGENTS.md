# Expo HAS CHANGED

Read the exact versioned docs at https://docs.expo.dev/versions/v57.0.0/ before writing any code.

# This app has two render targets

`app/src` builds for **iOS and the browser**. The web UI the firmware serves is not a separate
project — it is these same files through `react-native-web`. See `docs/04-app.md`.

So: **anything added to a screen must work in both.** In practice that means

- Stay on `View` / `Text` / `Pressable` / `ScrollView` / `TextInput` / `Switch` and `StyleSheet`.
  Everything currently in use has a real web implementation; reach for something else and you
  are choosing to break one of the two targets.
- Before adding a dependency, check it ships a web build. `react-native-svg`, Reanimated and
  gesture-handler are all absent on purpose, and `docs/04-app.md` lists what is verified.
- `Platform.select` needs a `web:` branch whenever the `default:` one is wrong for a browser —
  see `SIGNED_KEYBOARD` in `(tabs)/settings.tsx`, where `"numeric"` gives a touch keypad with no
  minus key.
- Typecheck covers both: `bun run tsc` (or `./pc check`) must stay clean under `strict`.

## Do not add a second UI

`src/api/types.ts` opens by warning that the wire format is hand-synced to exactly two places.
`settings.tsx` alone carries 28 config fields. A hand-written web SPA would make that three
places and 56 fields, and it would drift the first time one was added. If a screen feels hard to
express portably, change the screen — do not fork it.

## Web-specific things that already exist

- `DEFAULT_HOST` in `src/store/machine.ts` is `window.location.host` on web, because the page was
  served by the machine. It falls back to `philcoino-s3.local` on `localhost` so
  `./pc dev` points at the real machine rather than the Metro server.
- `app.config.ts` sets `web: { bundler: "metro", output: "single" }`. `single` is required: it is
  what produces one client-rendered `index.html`. `static` would pre-render per route.
- `settings.tsx`'s `Field` is `memo`ised and commits **on blur, not per keystroke**. Both matter
  and neither is cosmetic: telemetry re-renders this screen at 10 Hz, which yanks the caret out
  of an unmemoised controlled input, and every PATCH writes NVS, which stalls the flash cache.

## Building

Use `./pc` at the repo root, not raw expo/idf commands — `./pc help`.

`./pc dev` runs the web UI against the real machine with hot reload and no flashing. That is the
fastest loop for UI work, and it needs no board attached beyond the machine being on the network.

**Compiling the web bundle and flashing are separate steps, in that order.** `./pc firmware`
packs whatever is already in `firmware/web/` — it does not run Expo. After changing anything
here, use `./pc deploy` or `./pc build`.
