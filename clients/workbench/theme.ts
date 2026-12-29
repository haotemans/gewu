import { token, type TextStyle, type ViewStyle } from "nsh";

// The NSH theme is the source of truth for TSX, Canvas and nsh/base classes.
// Read tokens at render time so a system change never remounts an open editor.
export const tokens = {
  get canvas() { return token("background"); },
  get paper() { return token("card"); },
  get paperSubtle() { return token("muted"); },
  get glass() { return token("glass"); },
  get glassStrong() { return token("glass-strong"); },
  get glassTint() { return token("cover-sheen"); },
  get sidebar() { return token("sidebar"); },
  get inspector() { return token("inspector"); },
  get titlebar() { return token("titlebar"); },
  get hairline() { return token("border"); },
  get track() { return token("secondary"); },
  get hover() { return token("hover"); },
  get pressed() { return token("pressed"); },
  get selected() { return token("accent"); },
  get selectionText() { return token("accent-foreground"); },
  get focusHalo() { return "0 0 0 2px " + token("focus"); },
  get raised() { return "0 2px 4px " + token("shadow") + ", 0 12px 40px " + token("shadow-modal"); },
  get lift() { return "0 1px 3px " + token("shadow"); },
  get pageShadow() { return "0 2px 12px " + token("shadow"); },
  get scrim() { return token("scrim"); },
  get night() { return token("strong"); },
  get borderSubtle() { return token("border-subtle"); },
  get borderStrong() { return token("border-strong"); },
  get divider() { return token("divider"); },
  get ink() { return token("foreground"); },
  get secondary() { return token("muted-foreground"); },
  get tertiary() { return token("tertiary"); },
  get mistBlue() { return token("brand"); },
  get mistBlueText() { return token("primary"); },
  get mistBlueSoft() { return token("accent-soft"); },
  get mistBlueHover() { return token("accent-hover"); },
  get mistBlueBorder() { return token("accent-border"); },
  get lavender() { return token("violet"); },
  get lavenderText() { return token("violet-text"); },
  get lavenderSoft() { return token("violet-soft"); },
  get lavenderBorder() { return token("violet-border"); },
  get creamYellow() { return token("warning"); },
  get creamSoft() { return token("warning-soft"); },
  get creamText() { return token("warning-text"); },
  get blushPink() { return token("rose"); },
  get blushSoft() { return token("rose-soft"); },
  get blushText() { return token("rose-text"); },
  get emerald() { return token("success"); },
  get emeraldText() { return token("success-text"); },
  get dangerBg() { return token("danger-soft"); },
  get dangerText() { return token("destructive"); },
  get illustration() {
    return {
      spine: token("book-spine"), cover: token("book-cover"), edge: token("book-edge"), page: token("book-page"),
      line: token("book-line"), lineLight: token("book-line-light"), shade: token("book-shade"), ribbon: token("book-ribbon"),
    };
  },
  get bindings() { return [token("book-blue"),token("book-green"),token("book-purple"),token("book-copper"),token("book-baltic")]; },
  get brandGradient() { return "linear-gradient(95deg, " + tokens.mistBlue + ", " + tokens.lavender + ")"; },
  get brandGradientSoft() { return "linear-gradient(120deg, " + tokens.mistBlueSoft + ", " + tokens.lavenderSoft + ")"; },
} as const;

export const tabularNums: TextStyle = { fontVariant: ["tabular-nums"] };

export const ui = {
  paneBar: 48, inset: 16, gap: 8, radius: 8, field: 34, icon: 16,
  get caption() { return { fontSize: 12, lineHeight: 18, color: tokens.secondary }; },
  get text() { return { fontSize: 13.5, lineHeight: 20, color: tokens.ink }; },
  get section() { return { fontSize: 14, lineHeight: 21, fontWeight: 650, color: tokens.ink } as const; },
  get pane() { return { flex: 1, minWidth: 0, overflow: "hidden", backgroundColor: tokens.paper } as const; },
  get sidebar() { return { ...ui.pane, backgroundColor: tokens.sidebar }; },
  get panelHeader() {
    return {
      flexDirection: "row", alignItems: "center", minHeight: ui.paneBar, paddingHorizontal: ui.inset,
      borderBottomWidth: 1, borderColor: tokens.divider, gap: ui.gap,
    } as const;
  },
} as const;

export const glassStrongStyle = (): ViewStyle => ({
  backgroundColor: tokens.glassStrong, glassEffect: "regular", glassTintColor: tokens.glass,
  backdropFilter: "blur(26px) saturate(180%)", borderWidth: 1, borderColor: tokens.borderStrong,
  borderRadius: 16, borderCurve: "continuous", boxShadow: tokens.raised,
});

export const segmentedTrackStyle = (): ViewStyle => ({
  flexDirection: "row", alignItems: "center", padding: 3, borderRadius: 9,
  backgroundColor: tokens.track, borderWidth: 1, borderColor: tokens.divider, gap: 2,
});

export const segmentedActiveStyle = (): ViewStyle => ({
  backgroundColor: tokens.paper, boxShadow: tokens.lift,
});

export const citePillStyle = (): ViewStyle => ({
  flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, paddingVertical: 4,
  borderRadius: 999, backgroundColor: tokens.mistBlueSoft, borderWidth: 1,
  borderColor: tokens.mistBlueBorder, alignSelf: "flex-start",
});
