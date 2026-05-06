import "./modals.css";

/**
 * Build a modal backdrop wrapping the given inner element. Append to document.body.
 * Closes on backdrop click and on Escape key.
 *
 * Returns the backdrop element (the caller can detach it via .remove()).
 */
export function buildBackdrop(modalEl: HTMLElement, onClose: () => void): HTMLDivElement {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  backdrop.appendChild(modalEl);
  backdrop.addEventListener("click", e => {
    if (e.target === backdrop) onClose();
  });
  const escListener = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      onClose();
    }
  };
  document.addEventListener("keydown", escListener);
  // Detach the keydown listener when the backdrop is removed from the DOM.
  // Use a MutationObserver on the body to catch the .remove() call.
  const obs = new MutationObserver(() => {
    if (!document.body.contains(backdrop)) {
      document.removeEventListener("keydown", escListener);
      obs.disconnect();
    }
  });
  obs.observe(document.body, { childList: true, subtree: true });
  return backdrop;
}

/**
 * Whitespace-split helper for args fields. Empty input → empty array.
 */
export function parseWhitespaceArgs(input: string): string[] {
  const trimmed = input.trim();
  return trimmed ? trimmed.split(/\s+/) : [];
}

/**
 * Escape HTML special characters for safe insertion into innerHTML attribute or text contexts.
 * Covers `&`, `<`, `>`, `"`. Single-quote not escaped (templates here use double quotes).
 */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
