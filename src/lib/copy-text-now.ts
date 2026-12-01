/**
 * Copy text in the same tap. iOS Safari often rejects
 * navigator.clipboard.writeText, and waiting on that promise loses the
 * user gesture, so a hidden textarea + execCommand("copy") is the
 * reliable path. Returns true only when the copy succeeded.
 */
export function copyTextNow(text: string): boolean {
  if (!text || typeof document === "undefined") return false;

  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.setAttribute("aria-hidden", "true");
  field.setAttribute("tabindex", "-1");
  field.style.position = "fixed";
  field.style.top = "0";
  field.style.left = "0";
  field.style.width = "1px";
  field.style.height = "1px";
  field.style.padding = "0";
  field.style.margin = "0";
  field.style.border = "0";
  field.style.outline = "none";
  field.style.boxShadow = "none";
  field.style.background = "transparent";
  field.style.opacity = "0";
  field.style.pointerEvents = "none";
  // iOS Safari will not select a truly read-only field.
  (field as HTMLTextAreaElement & { contentEditable: string }).contentEditable = "true";

  const parent = document.body ?? document.documentElement;
  parent.appendChild(field);

  const selection = typeof document.getSelection === "function" ? document.getSelection() : null;
  const previous = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;

  field.focus();
  field.select();
  field.setSelectionRange(0, text.length);

  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }

  parent.removeChild(field);
  if (previous && selection) {
    try {
      selection.removeAllRanges();
      selection.addRange(previous);
    } catch {
      // Some browsers throw if the old range is no longer in the document.
    }
  }
  return ok;
}
