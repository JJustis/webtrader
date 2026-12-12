// Exact port of c++trader/src/ui/Theme.h's color palette (itself
// matching COLORS in the original Python app) -- same hex values, so
// the web dashboard reads as the same app, not a generic redesign.
export const theme = {
  bg: "#0f1115",
  bgAlt: "#161923",
  panel: "#1b1f2a",
  panelAlt: "#222735",
  border: "#2a2f3d",
  fg: "#e6e9ef",
  fgDim: "#8b93a7",
  accent: "#4f8cff",
  accentAlt: "#7aa2ff",
  up: "#26c281",
  down: "#ff5c6c",
  warn: "#ffb454",
  grid: "#232838",
} as const;

// Alias matching the desktop app's Theme::Buy/Theme::Sell (= Up/Down).
export const buyColor = theme.up;
export const sellColor = theme.down;
