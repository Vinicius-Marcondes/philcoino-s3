import { useTheme, type ThemePref } from "../theme.js";
import { Segmented } from "./Common.js";
import * as I from "./Icons.js";

const OPTIONS: { value: ThemePref; label: string; icon: (p: { size?: number }) => React.ReactNode }[] = [
  { value: "light", label: "Light", icon: I.Sun },
  { value: "dark", label: "Dark", icon: I.Moon },
  { value: "system", label: "System", icon: I.Monitor },
];

/** Light, dark or the OS. `compact` is icons only, for the signed-out page,
 *  where there is no menu to put the labelled one in. */
export function ThemeSwitch({ compact }: { compact?: boolean }) {
  const pref = useTheme((s) => s.pref);
  const setPref = useTheme((s) => s.setPref);
  return (
    <Segmented
      label="Appearance"
      size="sm"
      value={pref}
      onChange={setPref}
      options={OPTIONS.map((o) => ({
        value: o.value,
        title: compact === true ? o.label : undefined,
        label: (
          <>
            <o.icon size={13} />
            {compact !== true && o.label}
          </>
        ),
      }))}
    />
  );
}
