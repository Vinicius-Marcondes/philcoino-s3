/** Parse a number the way the user typed it, not the way JavaScript wants it.
 *
 * A phone keypad shows the DEVICE LOCALE's decimal separator — a comma in most
 * of Europe and Latin America — and nothing the page can set changes that.
 * `inputMode="decimal"` asks for a numeric keypad, not for a particular
 * separator on it. Number("121,6") is NaN, so a comma typed on that keyboard was
 * silently rejected on blur and the field snapped back to its old value with no
 * explanation.
 *
 * Accepting both is better than fighting the keyboard: it also survives the user
 * changing region, and a dot typed on a comma locale still works.
 *
 * This stays true even though DISPLAY is forced to a dot below, and it stayed
 * true through the move off React Native — the keypad key belongs to the OS
 * either way, so a pt-BR phone still hands us a comma.
 */
export function parseDecimal(text: string): number {
  const normalized = text.trim().replace(",", ".");
  return normalized === "" ? Number.NaN : Number(normalized);
}

/** The separator every number in this app is DISPLAYED with.
 *
 * FORCED, not derived from the device. Following the region was worse in
 * practice: the operator's phone is pt-BR, so every reading rendered as "9,2
 * bar" and "121,6 g" while the API, the docs and the firmware all speak plain
 * C floats with dots. One convention across all four is easier to read against
 * a `curl` response than one that follows whichever phone is holding it.
 *
 * Change this one character to switch the whole app over.
 *
 * Only display is forced — see parseDecimal above for why input cannot be.
 */
export const DECIMAL_SEPARATOR: string = ".";

/** Format a measurement without adding grouping separators.
 *
 * `toFixed` and `String` always emit a dot, which is why this is a replace
 * rather than an `Intl.NumberFormat`: Intl would also add thousands
 * separators, and "1.234,5 counts/g" is not what a calibration factor should
 * look like.
 */
export function formatDecimal(value: number | undefined | null, decimalPlaces?: number): string {
  if (value === undefined || value === null || Number.isNaN(value)) return "—";

  const formatted = decimalPlaces === undefined ? String(value) : value.toFixed(decimalPlaces);
  return formatted.replace(".", DECIMAL_SEPARATOR);
}

/** A shot clock, as m:ss.
 *
 * Seconds are floored, not rounded, so the display never shows a time the shot
 * has not reached yet — a timer that reads 0:30 at 29.6 s is lying about a
 * number people pull shots against.
 *
 * No sub-second digit on purpose. Telemetry arrives at 10 Hz, and a tenths
 * place flickering ten times a second is unreadable at a glance and adds
 * nothing: nobody dials a shot to the tenth.
 */
export function formatClock(ms: number | undefined | null): string {
  if (ms === undefined || ms === null || Number.isNaN(ms)) return "—";

  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** A duration in words, for copy that is READ ONCE — a limit being explained,
 *  not a clock being watched. formatClock is the one for live timers.
 *
 *  Whole minutes read as minutes because that is the unit these limits are
 *  chosen in; anything else keeps its seconds rather than rounding away the
 *  part that makes the number true.
 */
export function formatDuration(seconds: number | undefined | null): string {
  if (seconds === undefined || seconds === null || Number.isNaN(seconds)) return "—";

  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total} second${total === 1 ? "" : "s"}`;

  const min = Math.floor(total / 60);
  const rest = total % 60;
  if (rest === 0) return `${min} minute${min === 1 ? "" : "s"}`;
  return `${min} min ${rest} s`;
}
