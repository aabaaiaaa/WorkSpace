import { invoke } from "@tauri-apps/api/core";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";
import { buildBackdrop, parseWhitespaceArgs } from "./_helpers";

interface Settings {
  default_cmd: string;
  default_model: string;
  default_args: string[];
  default_cwd: string | null;
}

export async function openNewSessionModal(): Promise<void> {
  let settings: Settings;
  try {
    settings = await invoke<Settings>("get_settings");
  } catch (e) {
    console.warn("get_settings failed:", e);
    settings = { default_cmd: "claude", default_model: "", default_args: [], default_cwd: null };
  }

  const modal = buildModal(settings);
  let backdrop: HTMLDivElement;

  return new Promise<void>(resolve => {
    const close = () => {
      backdrop.remove();
      resolve();
    };
    backdrop = buildBackdrop(modal, close);
    document.body.appendChild(backdrop);

    // Browse button
    const browseBtn = modal.querySelector(".browse") as HTMLButtonElement;
    const cwdInput = modal.querySelector("[data-field='cwd']") as HTMLInputElement;
    browseBtn.addEventListener("click", async () => {
      try {
        const path = await openFolderDialog({
          directory: true,
          defaultPath: cwdInput.value || undefined,
        });
        if (typeof path === "string") cwdInput.value = path;
      } catch (e) {
        console.warn("folder dialog failed:", e);
      }
    });

    // Advanced toggle
    const advancedToggle = modal.querySelector(".advanced-toggle") as HTMLElement;
    const advancedFields = modal.querySelector(".advanced-fields") as HTMLElement;
    advancedToggle.addEventListener("click", () => {
      const isHidden = advancedFields.hasAttribute("hidden");
      if (isHidden) {
        advancedFields.removeAttribute("hidden");
        advancedToggle.textContent = "▾ Advanced options";
      } else {
        advancedFields.setAttribute("hidden", "");
        advancedToggle.textContent = "▸ Advanced options";
      }
    });

    // Cancel
    const cancelBtn = modal.querySelector("button.cancel") as HTMLButtonElement;
    cancelBtn.addEventListener("click", close);

    // Create
    const createBtn = modal.querySelector("button.primary") as HTMLButtonElement;
    const errorEl = modal.querySelector(".modal-error") as HTMLElement;
    createBtn.addEventListener("click", async () => {
      const cwd = cwdInput.value.trim();
      if (!cwd) {
        errorEl.textContent = "Working directory is required.";
        return;
      }
      const modelInput = modal.querySelector("[data-field='model']") as HTMLInputElement;
      const extraArgsInput = modal.querySelector("[data-field='extra-args']") as HTMLInputElement;

      const model = modelInput.value.trim() || settings.default_model;
      const extraArgs = parseWhitespaceArgs(extraArgsInput.value);

      const args: string[] = [];
      if (model) args.push("--model", model);
      args.push(...settings.default_args);
      args.push(...extraArgs);

      try {
        await invoke<string>("spawn_pty", {
          cmd: "",
          args,
          cwd,
          env: [],
          cols: 80,
          rows: 24,
        });
        close();
      } catch (e) {
        console.warn("spawn_pty failed:", e);
        errorEl.textContent = `Spawn failed: ${e}`;
      }
    });

    // Focus first field
    cwdInput.focus();
  });
}

function buildModal(settings: Settings): HTMLDivElement {
  const modal = document.createElement("div");
  modal.className = "modal new-session-modal";
  modal.innerHTML = `
    <h4>New Session</h4>
    <div class="field">
      <label>Working directory</label>
      <div class="field-row">
        <input type="text" data-field="cwd" value="${escapeHtml(settings.default_cwd ?? "")}" />
        <button class="browse">Browse…</button>
      </div>
      <div class="helper">Default: ${escapeHtml(settings.default_cwd ?? "(set in Settings)")}</div>
    </div>
    <div class="advanced-toggle">▸ Advanced options</div>
    <div class="advanced-fields" hidden>
      <div class="field">
        <label>Model</label>
        <input type="text" data-field="model" placeholder="(empty = use Settings default)" />
        <div class="helper">Inherits from Settings (currently: <code>${escapeHtml(settings.default_model || "(none)")}</code>)</div>
      </div>
      <div class="field">
        <label>Additional args</label>
        <input type="text" data-field="extra-args" placeholder="e.g., --no-color --verbose" />
      </div>
    </div>
    <div class="modal-error"></div>
    <div class="actions">
      <button class="cancel">Cancel</button>
      <button class="primary">Create</button>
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
