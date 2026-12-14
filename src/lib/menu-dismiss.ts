"use client";

/**
 * ONE set of outside-click / Escape / scroll listeners for every popup menu
 * (the Text picker and the Email picker). Each open menu registers a single
 * close callback; only one menu is open at a time, so opening a new one
 * replaces the previous one. Installing the listeners once keeps the page under
 * the leak guard that trips at 100 mousedown handlers on long lists.
 */
export type CloseFn = (event: Event) => void;

let activeClose: CloseFn | null = null;
let listenersInstalled = false;

function handleDocumentMouseDown(event: MouseEvent) {
  activeClose?.(event);
}
function handleDocumentKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape") activeClose?.(event);
}
function handleWindowScroll(event: Event) {
  activeClose?.(event);
}

function ensureGlobalListeners() {
  if (listenersInstalled || typeof document === "undefined") return;
  listenersInstalled = true;
  document.addEventListener("mousedown", handleDocumentMouseDown);
  document.addEventListener("keydown", handleDocumentKeyDown);
  // Capture phase so a scrolling ancestor closes the menu before its own
  // scroll handler fires.
  window.addEventListener("scroll", handleWindowScroll, true);
}

/** Make this menu the one that closes on outside click / Escape / scroll. Returns the cleanup. */
export function registerOpenMenu(close: CloseFn): () => void {
  ensureGlobalListeners();
  activeClose = close;
  return () => {
    if (activeClose === close) activeClose = null;
  };
}
