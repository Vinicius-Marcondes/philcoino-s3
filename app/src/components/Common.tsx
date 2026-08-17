import type { ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useMachine, type Connection } from "../store/machine";
import { state, useTheme } from "../theme";

/* Amber is only for the first attempt, when we genuinely do not know yet. Once
 * an attempt has failed the machine is not answering, and saying so in red is
 * more useful than an optimistic amber that never resolves. */
const DOT: Record<Connection, string> = {
  open: state.ok,
  connecting: state.warn,
  retrying: state.bad,
  offline: state.bad,
};

/** Header with the connection dot. It reflects REAL socket state and never goes
 *  green optimistically — a control panel that lies about being connected is
 *  worse than one that says nothing. */
export function Header({ title }: { title?: string }) {
  const t = useTheme();
  const host = useMachine((s) => s.host);
  const connection = useMachine((s) => s.connection);
  const sim = useMachine((s) => s.telemetry?.sim ?? false);

  return (
    <View style={[s.header, { borderBottomColor: t.line }]}>
      <View style={[s.dot, { backgroundColor: DOT[connection] }]} />
      <Text style={[s.headerText, { color: t.text }]} numberOfLines={1}>
        {title ?? host}
      </Text>
      {connection === "connecting" ? <ActivityIndicator size="small" color={t.dim} /> : null}
      {/* A machine that is switched off is a STATE, not an error — it belongs
          in the status line, not in a banner that has to be dismissed. */}
      {connection === "retrying" || connection === "offline" ? (
        <Text style={[s.status, { color: state.bad }]}>machine off</Text>
      ) : null}
      {/* A plausible 93 C that is actually a simulation is dangerous on a
          machine that heats water, so this is loud rather than subtle. */}
      {sim ? (
        <View style={[s.simBadge, { backgroundColor: state.warn }]}>
          <Text style={s.simText}>SIMULATED</Text>
        </View>
      ) : null}
    </View>
  );
}

export function Screen({ children }: { children: ReactNode }) {
  const t = useTheme();
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: t.bg }}>
      {children}
    </SafeAreaView>
  );
}

export function Body({ children }: { children: ReactNode }) {
  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 12 }}
      keyboardShouldPersistTaps="handled"
    >
      {children}
    </ScrollView>
  );
}

export function Card({ children }: { children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={[s.card, { backgroundColor: t.card, borderColor: t.line }]}>{children}</View>
  );
}

export function Button({
  label,
  onPress,
  tone = "normal",
  disabled,
  big,
}: {
  label: string;
  onPress: () => void;
  tone?: "normal" | "danger" | "go";
  disabled?: boolean;
  big?: boolean;
}) {
  const t = useTheme();
  const bg = tone === "danger" ? state.bad : tone === "go" ? state.ok : t.accent;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        s.button,
        big && s.buttonBig,
        { backgroundColor: bg, opacity: disabled ? 0.35 : pressed ? 0.75 : 1 },
      ]}
    >
      <Text style={[s.buttonText, big && s.buttonTextBig]}>{label}</Text>
    </Pressable>
  );
}

/** Transient banner for a failed command. Commands are the only thing that can
 *  fail in a way the user must read — telemetry gaps show on the dot instead. */
export function ErrorBanner() {
  const t = useTheme();
  const err = useMachine((x) => x.lastError);
  const clear = useMachine((x) => x.clearError);
  if (!err) return null;
  return (
    <Pressable onPress={clear} style={[s.banner, { backgroundColor: state.bad }]}>
      <Text style={[s.bannerText, { color: "#fff" }]}>{err}</Text>
      <Text style={[s.bannerDismiss, { color: "#fff" }]}>tap to dismiss</Text>
      <View style={{ width: 0, height: 0, backgroundColor: t.bg }} />
    </Pressable>
  );
}

export const s = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  dot: { width: 10, height: 10, borderRadius: 5 },
  headerText: { flex: 1, fontSize: 15, fontVariant: ["tabular-nums"] },
  status: { fontSize: 13, fontWeight: "600" },
  simBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 4 },
  simText: { fontSize: 11, fontWeight: "700", color: "#000" },

  card: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, padding: 14, gap: 10 },

  button: {
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: "center",
  },
  buttonBig: { paddingVertical: 26, borderRadius: 16 },
  buttonText: { color: "#fff", fontSize: 16, fontWeight: "600" },
  buttonTextBig: { fontSize: 26, fontWeight: "700", letterSpacing: 1 },

  banner: { margin: 16, marginBottom: 0, borderRadius: 10, padding: 12 },
  bannerText: { fontSize: 14, fontWeight: "600" },
  bannerDismiss: { fontSize: 11, opacity: 0.8, marginTop: 2 },
});
