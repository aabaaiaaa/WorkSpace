import { buildBackdrop } from "./_helpers";

export interface SlotCandidate {
  sessionId: string;
  name: string;
  state: string; // "idle" | "processing" | etc., or "resumable"
}

/**
 * Open the slot picker modal. Returns the picked sessionId or null on cancel.
 */
export async function openSlotPicker(
  slotIdx: number,
  candidates: SlotCandidate[],
): Promise<string | null> {
  const modal = buildModal(slotIdx, candidates);
  let backdrop: HTMLDivElement;

  return new Promise<string | null>(resolve => {
    const close = (sessionId: string | null) => {
      backdrop.remove();
      resolve(sessionId);
    };
    backdrop = buildBackdrop(modal, () => close(null));
    document.body.appendChild(backdrop);

    // Cancel button
    const cancelBtn = modal.querySelector("button.cancel") as HTMLButtonElement;
    cancelBtn.addEventListener("click", () => close(null));

    // Each candidate row
    modal.querySelectorAll<HTMLElement>("[data-session-id]").forEach(el => {
      el.addEventListener("click", () => {
        const id = el.dataset.sessionId;
        close(id ?? null);
      });
    });
  });
}

function buildModal(slotIdx: number, candidates: SlotCandidate[]): HTMLDivElement {
  const modal = document.createElement("div");
  modal.className = "modal slot-picker-modal";
  if (candidates.length === 0) {
    modal.innerHTML = `
      <h4>Assign session to slot ${slotIdx + 1}</h4>
      <div class="helper">No unassigned sessions. Free a slot first or create a new session.</div>
      <div class="actions">
        <button class="cancel">Close</button>
      </div>
    `;
    return modal;
  }
  const rows = candidates
    .map(
      c => `
        <div class="picker-row" data-session-id="${escapeHtml(c.sessionId)}">
          <span class="picker-dot state-${escapeHtml(c.state)}"></span>
          <span class="picker-name">${escapeHtml(c.name)}</span>
          <span class="picker-state">${escapeHtml(c.state)}</span>
        </div>
      `,
    )
    .join("");
  modal.innerHTML = `
    <h4>Assign session to slot ${slotIdx + 1}</h4>
    <div class="picker-rows">${rows}</div>
    <div class="actions">
      <button class="cancel">Cancel</button>
    </div>
  `;
  return modal;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
