const RTL_LETTER = /[\u0590-\u05FF\u0600-\u06FF]/g;
const LTR_LETTER = /[A-Za-z\u00C0-\u024F]/g;

/**
 * Direction for one row of meeting text, by which script most of its letters
 * are in. Decided per row because one meeting mixes Hebrew and English rows,
 * and by majority instead of dir="auto"'s first strong letter because a Hebrew
 * sentence that opens with an English term ("API ...") would lay out left to
 * right. A tie goes right to left: it only happens in a Hebrew meeting.
 */
export function textDir(text: string): "rtl" | "ltr" {
  const rtl = text.match(RTL_LETTER)?.length ?? 0;
  if (rtl === 0) return "ltr";
  const ltr = text.match(LTR_LETTER)?.length ?? 0;
  return rtl >= ltr ? "rtl" : "ltr";
}
