import { useEffect, type RefObject } from "react";

const FOCUSABLE =
  'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

let open = 0;

/** True while a dialog holds the keyboard. Page shortcuts wait for it to
 *  close: one that moved focus or opened another layer would leave the dialog
 *  armed out of sight. */
export const modalOpen = () => open > 0;

/** Keeps the keyboard inside an open dialog: focus moves in when it opens, Tab
 *  wraps at its ends, and focus goes back to where it was when it closes. */
export function useModalFocus(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    open += 1;
    const before = document.activeElement as HTMLElement | null;
    box.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const items = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (el) => el.getClientRects().length > 0,
      );
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const at = document.activeElement;
      const outside = !box.contains(at) || at === box;
      if (e.shiftKey ? outside || at === first : at === last) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (outside) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      open -= 1;
      document.removeEventListener("keydown", onKey);
      before?.focus();
    };
  }, [ref]);
}
