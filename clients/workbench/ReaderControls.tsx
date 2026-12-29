import { platform, reduceMotion, Text, View } from "nsh";
import { Button, Progress, Toggle, ToggleGroup, ToolbarSeparator, Tooltip } from "nsh/base";
import { Icon } from "./Art";
import { tokens as t } from "./theme";

// Use the base controls for focus, keyboard navigation, accessibility and
// pressed states. These surfaces deliberately share the app's theme.
export const toolFocus = { borderColor: t.mistBlueText, boxShadow: "0 0 0 2px rgba(59,108,224,0.18)" };
export const rail = { flexDirection: "row", alignItems: "center", gap: 4 } as const;
export function hint(text: string) {
  return (
    <Tooltip placement="bottom" offset={6} delay={450}
      style={{ backgroundColor: t.ink, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 7, maxWidth: 270 }}>
      <Text style={{ color: t.paper, lineHeight: 18, fontSize: 12 }}>{text}</Text>
    </Tooltip>
  );
}
const toolHeight = platform.idiom === "desktop" ? 31 : 40;

export function Tool(p: {
  label?: string; icon?: string; name?: string; tip?: string; onPress: () => void; disabled?: boolean;
  selected?: boolean; kind?: "solid" | "brand" | "quiet" | "subtle" | "danger"; grow?: boolean; testID?: string;
}) {
  const solid = () => p.kind === "solid" || p.kind === "brand";
  const ink = () => solid() ? t.paper : p.kind === "danger" ? t.dangerText : p.selected || p.kind === "subtle" ? t.mistBlueText : t.secondary;
  return (
    <Button testID={p.testID} accessibilityLabel={p.name ?? p.label} disabled={p.disabled} selected={p.selected}
      tooltip={p.tip || (!p.label && p.name) ? hint((p.tip ?? p.name)!) : undefined}
      onPress={p.onPress}
      style={{
        ...rail, flexGrow: p.grow ? 1 : 0, justifyContent: "center", gap: 6, borderWidth: 1, borderColor: "transparent",
        paddingHorizontal: p.label ? (solid() ? 14 : 9) : 7, minHeight: solid() ? Math.max(37,toolHeight) : toolHeight, borderRadius: solid() ? 10 : 8,
        transitionProperty: "background-color, border-color, opacity",
        transitionDuration: reduceMotion() ? 0 : 130, transitionTimingFunction: "ease-out",
        backgroundColor: p.kind === "solid" ? t.ink : p.kind === "brand" ? t.mistBlueText :
          p.kind === "danger" ? t.dangerBg : p.kind === "subtle" ? t.mistBlueSoft : p.kind === "quiet" ? t.paperSubtle : "transparent",
      }}
      selectedStyle={{ backgroundColor: t.mistBlueSoft }}
      hoverStyle={solid() || p.kind === "danger" ? { opacity: 0.86 } : { backgroundColor: t.mistBlueSoft }}
      activeStyle={{ opacity: 0.69 }} focusVisibleStyle={toolFocus} disabledStyle={{ opacity: 0.38 }}>
      <If when={!!p.icon}><Icon name={p.icon!} size={15} color={ink()} /></If>
      <If when={!!p.label}>
        <Text style={{ color: ink(), fontWeight: 600, fontSize: solid() ? 14 : 13, numberOfLines: 1 }}>{p.label}</Text>
      </If>
    </Button>
  );
}
export function Rule() {
  return <ToolbarSeparator style={{ width: 1, height: 17, backgroundColor: t.borderStrong, marginHorizontal: 3 }} />;
}

export function Modes(p: {
  options: string[]; active: string; onChange: (value: string) => void; disabled?: boolean;
}) {
  return (
    <ToggleGroup disabled={p.disabled} style={{ ...rail, gap: 2, padding: 3, borderRadius: 10, backgroundColor: "#EDF1F8" }}>
      <Each of={p.options} key={(v) => v}>
        {(v) => (
          <Toggle pressed={p.active === v()} accessibilityLabel={v()} onChange={() => p.onChange(v())}
            style={{ justifyContent: "center", alignItems: "center", minHeight: toolHeight-3, paddingHorizontal: 10,
              borderWidth: 1, borderColor: "transparent", borderRadius: 8 }}
            pressedStyle={{ backgroundColor: t.paper, borderColor: t.divider, boxShadow: "0 1px 3px rgba(32,49,86,0.1)" }}
            hoverStyle={{ backgroundColor: t.glass }} activeStyle={{ opacity: 0.75 }}
            focusVisibleStyle={toolFocus} disabledStyle={{ opacity: 0.4 }}>
            <Text style={{ fontSize: 12.5, fontWeight: 600, color: p.active === v() ? t.ink : t.secondary }}>{v()}</Text>
          </Toggle>
        )}
      </Each>
    </ToggleGroup>
  );
}

export function Meter(p: { label: string; value: number; pending?: boolean; muted?: boolean }) {
  return (
    <View>
      <Progress value={p.value} indeterminate={p.pending} accessibilityLabel={p.label}
        trackStyle={{ backgroundColor: "#E9EEF7", height: 4, overflow: "hidden", borderRadius: 4 }}
        indicatorStyle={{ height: 4, borderRadius: 4, backgroundColor: p.muted ? t.tertiary : t.mistBlueText }} />
    </View>
  );
}
