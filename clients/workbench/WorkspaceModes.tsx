import { cleanup, signal, Storage, Text, View } from "nsh";
import { Button, Popover, Toggle, ToggleGroup } from "nsh/base";
import { Icon } from "./Art";
import { hint, rail, toolFocus } from "./ReaderControls";
import { tokens as t } from "./theme";

export const workspaceModes = [
  { id: "research", label: "科研", icon: "network", detail: "文献、研读与引用" },
  { id: "work", label: "工作", icon: "folder-open", detail: "笔记与文件" },
  { id: "study", label: "学习", icon: "graduation-cap", detail: "伴读、练习与进度" },
] as const;
export type WorkspaceMode = typeof workspaceModes[number]["id"];
const storageKey = "gewu.workspace-mode";

// Layout is a device preference. It must never be part of a library or model request.
export function workspaceModePreference() {
  const current = signal<WorkspaceMode>("study"), temporary = signal(false);
  let changed = false, closed = false;
  cleanup(() => { closed = true; });
  void Storage.getItem(storageKey).then((saved) => {
    const match = workspaceModes.find((m) => m.id === saved);
    if (match && !closed && !changed) current.set(match.id);
  }).catch(() => { if (!closed && !changed) temporary.set(true); });
  let saving = Promise.resolve();
  function choose(next: WorkspaceMode) {
    changed = true;
    current.set(next);
    saving = saving.then(async () => {
      if (next !== current()) return;
      try {
        await Storage.setItem(storageKey, next);
        if (!closed && next === current()) temporary.set(false);
      } catch {
        if (!closed && next === current()) temporary.set(true);
      }
    });
  }
  return { current, choose, temporary };
}

export function WorkspaceModes(p: {
  preference: ReturnType<typeof workspaceModePreference>; room: number; locked?: string;
}) {
  const open = signal(false);
  const current = () => workspaceModes.find((m) => m.id === p.preference.current())!;
  const tooltip = (label: string) => hint(p.locked || label + (p.preference.temporary() ? " · 仅本次生效" : ""));
  function select(id: WorkspaceMode) {
    open.set(false);
    if (!p.locked) p.preference.choose(id);
  }
  return (
    <If when={p.room >= 805} else={
      <Popover open={open()} onOpenChange={(e) => open.set(e.open)}
        placement="bottom" align="start" margin={8} offset={6}
        popupStyle={{ width: 168, gap: 2, padding: 5, borderRadius: 11, backgroundColor: t.paper,
          borderColor: t.hairline, borderWidth: 1, boxShadow: t.raised }}
        trigger={
          <View testID="mode-trigger" accessibilityLabel={"切换模式 · " + current().label + "模式"}
            tooltip={tooltip("切换模式")} hoverStyle={{ backgroundColor: t.hover }} focusVisibleStyle={toolFocus()}
            style={{ ...rail, height: 30, justifyContent: "center", paddingHorizontal: p.room < 330 ? 4 : 8,
              backgroundColor: t.track, borderRadius: 8 }}>
            <Text style={{ fontSize: 13, fontWeight: 600, color: t.mistBlueText }}>{current().label}</Text>
            <If when={p.room >= 330}><Icon name="chevron-down" color={t.secondary} size={13} /></If>
          </View>
        }>
        <Each of={workspaceModes} key={(m) => m.id}>
          {(m) => (
            <Button accessibilityLabel={m().label + "模式"} disabled={!!p.locked} onPress={() => select(m().id)}
              tooltip={tooltip(m().detail)} hoverStyle={{ backgroundColor: t.hover }} focusVisibleStyle={toolFocus()}
              style={{ ...rail, height: 36, paddingHorizontal: 9, gap: 9, borderRadius: 7 }}>
              <Icon name={m().icon} size={16} color={t.secondary} />
              <Text style={{ flex: 1, fontSize: 13.5, color: t.ink }}>{m().label + "模式"}</Text>
              <If when={m().id === p.preference.current()}><Icon name="check" size={15} color={t.mistBlueText} /></If>
            </Button>
          )}
        </Each>
        <If when={!!p.locked}><Text style={{ fontSize: 12, color: t.secondary, padding: 6 }}>{p.locked}</Text></If>
      </Popover>
    }>
      <ToggleGroup accessibilityLabel="工作区模式" disabled={!!p.locked}
        style={{ ...rail, gap: 1, padding: 3, borderRadius: 10, backgroundColor: t.track }}>
        <Each of={workspaceModes} key={(m) => m.id}>
          {(m) => (
            <Toggle pressed={p.preference.current() === m().id} onChange={() => select(m().id)}
              accessibilityLabel={m().label + "模式"} tooltip={tooltip(m().detail)}
              style={{ height: 27, width: 49, alignItems: "center", justifyContent: "center", borderRadius: 7 }}
              pressedStyle={{ backgroundColor: t.paper, boxShadow: t.lift }} hoverStyle={{ backgroundColor: t.glass }}
              focusVisibleStyle={toolFocus()} disabledStyle={{ opacity: 0.6 }}>
              <Text style={{ fontSize: 13, fontWeight: p.preference.current() === m().id ? 650 : 500,
                color: p.preference.current() === m().id ? t.mistBlueText : t.secondary }}>{m().label}</Text>
            </Toggle>
          )}
        </Each>
      </ToggleGroup>
    </If>
  );
}
