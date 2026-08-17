import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";

import { useMachine } from "../store/machine";

export default function RootLayout() {
  const hydrate = useMachine((s) => s.hydrate);
  const connect = useMachine((s) => s.connect);
  const disconnect = useMachine((s) => s.disconnect);

  useEffect(() => {
    /* Load the saved host BEFORE connecting, or the first attempt goes to the
     * default and fails for anyone who had to fall back to a raw IP. */
    let cancelled = false;
    /* Catch, or a rejected hydrate surfaces as an unhandled promise rejection —
     * a native error dialog, which is exactly the sort of thing this screen
     * should never produce for a storage read. Connect regardless: the default
     * host is better than not trying. */
    hydrate()
      .catch(() => undefined)
      .then(() => {
        if (!cancelled) connect();
      });
    return () => {
      cancelled = true;
      disconnect();
    };
  }, [hydrate, connect, disconnect]);

  return (
    <>
      <StatusBar style="auto" />
      <Stack screenOptions={{ headerShown: false }} />
    </>
  );
}
