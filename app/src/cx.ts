/** Join class names, dropping anything falsy.
 *
 * Exists so a conditional class can be written inline without the `&&` leaving
 * a literal "false" in the attribute. Deliberately not `clsx`: this is the
 * whole of what the app needs from it. */
export const cx = (...parts: (string | false | null | undefined)[]): string =>
  parts.filter(Boolean).join(" ");
