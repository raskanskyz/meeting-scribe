import { useLayoutEffect } from "react";
import { themeColors, themeVars } from "../../../shared/theme";

/** Draws the stored theme over Paper, again when macOS or Settings turns the
 *  window light or dark. Paper, and a bad stored value, set nothing. */
export function useTheme(stored: unknown) {
  useLayoutEffect(() => {
    const colors = themeColors(stored);
    if (!colors) return;
    const root = document.documentElement;
    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    let set: string[] = [];
    const draw = () => {
      const vars = themeVars(colors, dark.matches ? "dark" : "light");
      set = Object.keys(vars);
      for (const name of set) root.style.setProperty(name, vars[name]);
      root.dataset.themed = "";
    };
    draw();
    dark.addEventListener("change", draw);
    return () => {
      dark.removeEventListener("change", draw);
      for (const name of set) root.style.removeProperty(name);
      delete root.dataset.themed;
    };
  }, [stored]);
}
