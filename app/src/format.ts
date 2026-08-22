/** Parse a number the way the user typed it, not the way JavaScript wants it.
 *
 * iOS shows the DEVICE LOCALE's decimal separator on the numeric keypad — a
 * comma in most of Europe and Latin America — and there is no React Native prop
 * to force a dot. Number("121,6") is NaN, so a comma typed on that keyboard was
 * silently rejected on blur and the field snapped back to its old value with no
 * explanation.
 *
 * Accepting both is better than fighting the keyboard: it also survives the user
 * changing region, and a dot typed on a comma locale still works.
 */
export function parseDecimal(text: string): number {
  const normalized = text.trim().replace(",", ".");
  return normalized === "" ? Number.NaN : Number(normalized);
}

/** Format a measurement without adding grouping separators.
 *
 * JavaScript always emits a dot from toFixed/String, while decimal-pad uses
 * the device's separator. Keep the fallback here so every caller behaves
 * sensibly before native locale data is available (or on an incomplete web
 * implementation).
 */
export function formatDecimal(
  value: number | undefined | null,
  decimalPlaces?: number,
  decimalSeparator?: string | null,
): string {
  if (value === undefined || value === null || Number.isNaN(value)) return "—";

  const separator = decimalSeparator === "," || decimalSeparator === "." ? decimalSeparator : ".";
  const formatted = decimalPlaces === undefined ? String(value) : value.toFixed(decimalPlaces);
  return formatted.replace(".", separator);
}
