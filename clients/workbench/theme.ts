import type { TextStyle, ViewStyle } from "nsh";

export const tokens = {
  // Surfaces
  canvas: "#F5F7FC",
  paper: "#FFFFFF",
  paperSubtle: "#F8FAFE",
  glass: "rgba(246, 248, 254, 0.76)",
  glassHeader: "rgba(246, 248, 254, 0.82)",
  glassStrong: "rgba(255, 255, 255, 0.90)",
  glassTint: "rgba(246, 248, 254, 0.42)",
  // Borders
  borderSubtle: "rgba(118, 134, 174, 0.16)",
  borderStrong: "rgba(118, 134, 174, 0.22)",
  divider: "rgba(118, 134, 174, 0.14)",
  // Typography
  ink: "#1C2130",
  secondary: "#5B647A",
  tertiary: "#8B94AA",
  // Brand accents
  mistBlue: "#5E8CF2",
  mistBlueText: "#3B6CE0",
  mistBlueSoft: "rgba(94, 140, 242, 0.12)",
  mistBlueHover: "rgba(94, 140, 242, 0.20)",
  mistBlueBorder: "rgba(94, 140, 242, 0.25)",
  lavender: "#9A86F2",
  lavenderText: "#6F58D9",
  lavenderSoft: "rgba(154, 134, 242, 0.13)",
  lavenderBorder: "rgba(154, 134, 242, 0.28)",
  // Functional accents
  creamYellow: "#F6D673",
  creamSoft: "rgba(246, 214, 115, 0.34)",
  creamText: "#9A7214",
  blushPink: "#F3A6C0",
  blushSoft: "rgba(243, 166, 192, 0.22)",
  blushText: "#B84A73",
  emerald: "#34D399",
  emeraldText: "#1F7A5A",
  dangerBg: "rgba(243, 166, 192, 0.20)",
  dangerText: "#A63D5B",
  // Gradients
  brandGradient: "linear-gradient(95deg, #5E8CF2 0%, #9A86F2 100%)",
  brandGradientSoft: "linear-gradient(120deg, rgba(94, 140, 242, 0.12) 0%, rgba(154, 134, 242, 0.14) 100%)",
  ambientAura:
    "radial-gradient(circle at 12% 8%, rgba(94, 140, 242, 0.12) 0%, transparent 52%), " +
    "radial-gradient(circle at 88% 12%, rgba(154, 134, 242, 0.13) 0%, transparent 50%), " +
    "radial-gradient(circle at 78% 92%, rgba(243, 166, 192, 0.09) 0%, transparent 48%), " +
    "radial-gradient(circle at 18% 88%, rgba(246, 214, 115, 0.09) 0%, transparent 50%)",
} as const;

export const tabularNums: TextStyle = {
  fontVariant: ["tabular-nums"],
};

export const glassPanelStyle: ViewStyle = {
  backgroundColor: tokens.glass,
  glassEffect: "regular",
  glassTintColor: tokens.glassTint,
  backdropFilter: "blur(22px) saturate(165%)",
  borderWidth: 1,
  borderColor: tokens.borderSubtle,
  borderRadius: 16,
  borderCurve: "continuous",
  boxShadow:
    "inset 0 1px 0 rgba(255, 255, 255, 0.90), 0 8px 30px rgba(42, 58, 102, 0.06), 0 1px 2px rgba(42, 58, 102, 0.04)",
  overflow: "hidden",
};

export const glassStrongStyle: ViewStyle = {
  backgroundColor: tokens.glassStrong,
  glassEffect: "regular",
  glassTintColor: "rgba(255, 255, 255, 0.65)",
  backdropFilter: "blur(26px) saturate(180%)",
  borderWidth: 1,
  borderColor: tokens.borderStrong,
  borderRadius: 16,
  borderCurve: "continuous",
  boxShadow:
    "inset 0 1px 0 rgba(255, 255, 255, 0.96), 0 14px 36px rgba(34, 48, 86, 0.14), 0 2px 6px rgba(34, 48, 86, 0.06)",
};

export const paperCardStyle: ViewStyle = {
  backgroundColor: tokens.paper,
  borderWidth: 1,
  borderColor: "rgba(118, 134, 174, 0.13)",
  borderRadius: 16,
  borderCurve: "continuous",
  boxShadow: "0 2px 12px rgba(34, 48, 86, 0.04)",
  overflow: "hidden",
};

export const segmentedTrackStyle: ViewStyle = {
  flexDirection: "row",
  alignItems: "center",
  padding: 3,
  borderRadius: 999,
  backgroundColor: "rgba(118, 134, 174, 0.11)",
  borderWidth: 1,
  borderColor: "rgba(118, 134, 174, 0.09)",
  gap: 2,
};

export const segmentedActiveStyle: ViewStyle = {
  backgroundColor: "#FFFFFF",
  boxShadow: "0 2px 8px rgba(34, 48, 86, 0.09), 0 0 0 0.5px rgba(118, 134, 174, 0.12)",
};

export const citePillStyle: ViewStyle = {
  flexDirection: "row",
  alignItems: "center",
  gap: 5,
  paddingHorizontal: 10,
  paddingVertical: 4,
  borderRadius: 999,
  backgroundColor: tokens.mistBlueSoft,
  borderWidth: 1,
  borderColor: "rgba(94, 140, 242, 0.24)",
  alignSelf: "flex-start",
};

export const notebookAccents = [
  tokens.mistBlue,
  tokens.lavender,
  tokens.blushPink,
  "#47A68F",
  "#E5A93B",
  "#6B7FF5",
] as const;

export const notebookSoftTints = [
  tokens.mistBlueSoft,
  tokens.lavenderSoft,
  tokens.blushSoft,
  "rgba(71, 166, 143, 0.13)",
  tokens.creamSoft,
  "rgba(107, 127, 245, 0.13)",
] as const;
