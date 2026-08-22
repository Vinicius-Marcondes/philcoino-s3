import type { ExpoConfig } from "expo/config";

/* A development build is required, not Expo Go.
 *
 * Expo Go is a fixed prebuilt binary and cannot carry custom Info.plist keys.
 * This app needs two of them, and WITHOUT THEM THE FAILURE IS SILENT — no
 * error, no callback, the request simply never completes. See docs/04-app.md.
 *
 *   bunx expo prebuild
 *   bunx expo run:ios --device
 */
const config: ExpoConfig = {
  name: "Philcoino",
  slug: "philcoino",
  version: "1.0.0",
  orientation: "portrait",
  icon: "./assets/icon.png",
  /* The machine is used in a kitchen, often in the dark. Follow the system. */
  userInterfaceStyle: "automatic",
  scheme: "philcoino",

  ios: {
    supportsTablet: true,
    bundleIdentifier: "com.philcoino.app",
    infoPlist: {
      /* Resolving a .local name is itself a Local Network operation, so this is
       * required even though we never browse for services. It must sit at the
       * TOP LEVEL of Info.plist — putting it in InfoPlist.strings fails
       * silently. */
      NSLocalNetworkUsageDescription:
        "Connects to your espresso machine on your Wi-Fi.",
      NSAppTransportSecurity: {
        /* ATS applies to ws:// exactly as it does to http://, because React
         * Native's iOS WebSocket is SocketRocket over CFNetwork. This is the
         * correct minimal key; NSAllowsArbitraryLoads is a blunt instrument and
         * unnecessary here. */
        NSAllowsLocalNetworking: true,
      },
      /* NSBonjourServices is deliberately absent: we never call a browsing API.
       * iOS resolves .local through mDNSResponder at the OS level, which is why
       * this project needs no Bonjour library at all. */
    },
  },

  android: {
    package: "com.philcoino.app",
    adaptiveIcon: {
      backgroundColor: "#E6F4FE",
      foregroundImage: "./assets/android-icon-foreground.png",
      backgroundImage: "./assets/android-icon-background.png",
      monochromeImage: "./assets/android-icon-monochrome.png",
    },
    predictiveBackGestureEnabled: false,
  },

  /* Served from the machine's own flash at http://philcoino-s3.local/ — the
   * same three screens as the native app, from the same source files. See
   * docs/04-app.md.
   *
   * `single` emits one index.html rendered on the client. `static` would
   * pre-render one HTML file per route, which is both useless for a live
   * control panel and more files to serve out of a SPIFFS partition. */
  web: {
    bundler: "metro",
    output: "single",
  },

  plugins: [
    /* Routes live in src/app rather than app/, so the tree does not read
     * app/app/... — the Expo project itself is the repo's app/ directory. */
    ["expo-router", { root: "./src/app" }],
    "expo-localization",
  ],
};

export default config;
