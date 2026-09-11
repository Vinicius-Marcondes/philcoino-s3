/* What this build calls itself.
 *
 * A leaf module like format.ts and cx.ts: it imports nothing and two places
 * import it — the About card in screens/Settings.tsx and the preamble in
 * shotCsv.ts. It exists at all because a shot file saved by an unknown build is
 * a shot file you cannot compare against anything.
 *
 * Injected by vite.config.ts, declared locally in the same style as
 * __MACHINE_HOST__ in store/machine.ts rather than in vite-env.d.ts — the
 * constant and the declaration stay in each other's sight that way.
 */
declare const __APP_VERSION__: string;

/** `1.0.0+750b273`, `1.0.0+750b273-dirty`, or `1.0.0-dev` from a hand-run vite.
 *  See scripts/version.sh for what each part means. */
export const APP_VERSION: string = __APP_VERSION__;
