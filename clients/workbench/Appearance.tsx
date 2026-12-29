import { cleanup, colorScheme, setColorScheme, signal, Storage, Text, View } from "nsh";
import { Toggle, ToggleGroup } from "nsh/base";
import { Icon } from "./Art";
import { rail, Tool, toolFocus } from "./ReaderControls";
import { tokens as t, ui } from "./theme";

const options = [
  { id: "system", label: "跟随系统", icon: "monitor" },
  { id: "light", label: "浅色", icon: "sun" },
  { id: "dark", label: "深色", icon: "moon" },
] as const;
type Appearance = typeof options[number]["id"];
const storageKey = "gewu.appearance";

export function appearancePreference() {
  const current = signal<Appearance>("system"), temporary = signal(false);
  let changed = false, closed = false;
  cleanup(() => { closed = true; });
  // A slow storage read must never replace a choice made after launch.
  void Storage.getItem(storageKey).then((saved) => {
    if (changed || closed || (saved !== "light" && saved !== "dark")) return;
    current.set(saved);
    setColorScheme(saved);
  }).catch(() => { if (!closed && !changed) temporary.set(true); });
  let saving = Promise.resolve();
  function choose(value: Appearance) {
    changed = true;
    current.set(value);
    setColorScheme(value);
    saving = saving.then(async () => {
      if (value !== current()) return;
      try {
        await Storage.setItem(storageKey,value);
        if (!closed && value === current()) temporary.set(false);
      } catch {
        if (!closed && value === current()) temporary.set(true);
      }
    });
  }
  return { current, choose, temporary };
}

type Props = { preference: ReturnType<typeof appearancePreference> };

export function AppearanceSwitch(p: Props) {
  return (
    <Tool icon={colorScheme() === "dark" ? "sun" : "moon"}
      name={colorScheme() === "dark" ? "切换到浅色外观" : "切换到深色外观"}
      onPress={() => p.preference.choose(colorScheme() === "dark" ? "light" : "dark")} />
  );
}

export function AppearanceSettings(p: Props) {
  return (
    <View style={{ gap: 9 }}>
      <Text role="header" style={ui.section}>界面外观</Text>
      <ToggleGroup accessibilityLabel="界面外观" style={{ ...rail, alignSelf: "flex-start", flexWrap: "wrap",
        padding: 3, gap: 2, backgroundColor: t.track, borderRadius: 9 }}>
        <Each of={options} key={(o) => o.id}>
          {(option) => {
            const selected = () => p.preference.current() === option().id;
            return (
              <Toggle accessibilityLabel={option().label} pressed={selected()}
                onChange={() => p.preference.choose(option().id)}
                style={{ ...rail, height: 32, paddingHorizontal: 10, gap: 6, borderRadius: 7 }}
                pressedStyle={{ backgroundColor: t.paper, boxShadow: t.lift }} focusVisibleStyle={toolFocus()}
                hoverStyle={{ backgroundColor: t.glass }} activeStyle={{ opacity: 0.72 }}>
                <Icon size={15} name={option().icon} color={selected() ? t.mistBlueText : t.secondary} />
                <Text style={{ ...ui.text, fontSize: 13, fontWeight: selected() ? 600 : 500,
                  color: selected() ? t.ink : t.secondary }}>{option().label}</Text>
              </Toggle>
            );
          }}
        </Each>
      </ToggleGroup>
      <If when={p.preference.temporary()}>
        <Text style={{ ...ui.caption, color: t.creamText }}>无法保存偏好，外观仅在本次窗口生效。</Text>
      </If>
    </View>
  );
}
