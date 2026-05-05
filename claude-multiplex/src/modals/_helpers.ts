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
