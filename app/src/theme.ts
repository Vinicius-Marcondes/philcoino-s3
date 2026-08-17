/* One place for colour and type. The machine is used standing in a kitchen,
 * often glanced at rather than read, so sizes are deliberately large and the
 * palette is deliberately dull — colour is reserved for state that matters. */
import { useColorScheme } from "react-native";

const palette = {
  dark: {
    bg: "#101012",
    card: "#1a1a1e",
    line: "#2a2a30",
    text: "#f2f2f5",
    dim: "#8a8a95",
    accent: "#4ea1ff",
  },
  light: {
    bg: "#f6f6f8",
    card: "#ffffff",
    line: "#e2e2e8",
    text: "#16161a",
    dim: "#6c6c78",
    accent: "#0a6cd8",
  },
};

/* State colours are shared across themes on purpose: green/amber/red mean the
 * same thing in both, and re-tinting them per theme makes them harder to learn. */
export const state = {
  ok: "#35b37e",
  warn: "#e0a030",
  bad: "#e0533d",
  hot: "#ff6b3d",
};

export const useTheme = () => palette[useColorScheme() === "dark" ? "dark" : "light"];
export type Theme = ReturnType<typeof useTheme>;
