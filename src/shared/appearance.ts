/** How the window is themed: follow macOS, or hold one appearance. */
export type Appearance = "system" | "light" | "dark";

/** Paper's page color per appearance. The window is created in this color so
 *  it never flashes the other one before the first paint; styles.css's --bg
 *  must stay equal to it. */
export const WINDOW_BG = { light: "#f6f1e8", dark: "#1c1915" } as const;

/** The stored choice as a theme source; anything else follows macOS. */
export function themeSource(stored: unknown): Appearance {
  return stored === "light" || stored === "dark" ? stored : "system";
}
