import { invoke } from "@tauri-apps/api/core";
import { buildBackdrop } from "./_helpers";

export type WizardSource = "first-launch" | "settings";

interface WizardState {
  source: WizardSource;
  currentStep: number;
  totalSteps: 6;
}

async function setWizardCompleted(value: boolean): Promise<void> {
  try {
    const s = await invoke<Record<string, unknown>>("get_settings");
    s.wizard_completed = value;
    await invoke("save_settings", { settings: s });
  } catch (e) {
    console.warn("could not flag wizard_completed:", e);
  }
}

function renderStep1Welcome(container: HTMLElement, _state: WizardState): { canProceed: boolean } {
  container.innerHTML = `
    <h2>Welcome to claude-multiplex</h2>
    <p>This quick wizard helps you set up the app.</p>
    <p>You can run it again any time from Settings.</p>
  `;
  return { canProceed: true };
}

interface ClaudeDetection {
  found: boolean;
  version: string | null;
  path: string | null;
}

async function renderStep2ClaudeAndHooks(
  container: HTMLElement,
  _state: WizardState,
  setCanProceed: (can: boolean) => void,
): Promise<{ onAdvance?: () => Promise<void> }> {
  container.innerHTML = `
    <h2>Step 2: Detect Claude Code CLI</h2>
    <div class="wizard-detect-status">Checking…</div>
    <button class="wizard-recheck" type="button" hidden>Re-check</button>
    <label class="wizard-hooks-row" hidden>
      <input type="checkbox" class="wizard-install-hooks" checked />
      Install hooks (recommended) — lets the app track session state.
    </label>
    <div class="wizard-step2-help" hidden>
      <a class="wizard-claude-install-link" href="https://docs.claude.com/en/docs/claude-code/setup" target="_blank">
        How to install Claude Code →
      </a>
    </div>
  `;

  const status = container.querySelector(".wizard-detect-status") as HTMLElement;
  const recheck = container.querySelector(".wizard-recheck") as HTMLButtonElement;
  const hooksRow = container.querySelector(".wizard-hooks-row") as HTMLElement;
  const hooksCheckbox = container.querySelector(".wizard-install-hooks") as HTMLInputElement;
  const help = container.querySelector(".wizard-step2-help") as HTMLElement;

  async function check(): Promise<void> {
    status.textContent = "Checking…";
    recheck.hidden = true;
    hooksRow.hidden = true;
    help.hidden = true;
    setCanProceed(false);

    let detection: ClaudeDetection;
    try {
      detection = await invoke<ClaudeDetection>("detect_claude_cli");
    } catch (e) {
      console.warn("detect_claude_cli failed:", e);
      detection = { found: false, version: null, path: null };
    }

    if (detection.found) {
      const versionStr = detection.version ?? "(unknown version)";
      const pathStr = detection.path ? ` at <code>${detection.path}</code>` : "";
      status.innerHTML = `✅ Claude Code <code>${versionStr}</code> detected${pathStr}`;
      hooksRow.hidden = false;
      setCanProceed(true);
    } else {
      status.innerHTML = `❌ Claude Code CLI not found.`;
      help.hidden = false;
      recheck.hidden = false;
      setCanProceed(false);
    }
  }

  recheck.addEventListener("click", () => {
    void check();
  });
  void check();

  return {
    onAdvance: async () => {
      if (hooksCheckbox.checked) {
        try {
          await invoke("install_hooks");
        } catch (e) {
          window.alert(`Installing hooks failed: ${e}. You can install them later from Settings.`);
        }
      }
    },
  };
}

async function renderStep3StarterFolder(
  container: HTMLElement,
  _state: WizardState,
  setCanProceed: (can: boolean) => void,
): Promise<void> {
  container.innerHTML = `
    <h2>Step 3: Add a starting folder</h2>
    <p>Add or scan a folder to populate the repos panel. You can skip this and add folders later.</p>
    <div class="wizard-step3-actions">
      <button type="button" class="wizard-add-folder">Add folder…</button>
      <button type="button" class="wizard-scan-folder">Scan folder…</button>
    </div>
    <div class="wizard-repo-count">0 repos detected</div>
  `;

  const countEl = container.querySelector(".wizard-repo-count") as HTMLElement;
  async function refreshCount(): Promise<void> {
    try {
      const repos = await invoke<unknown[]>("list_repos");
      countEl.textContent = `${repos.length} repo${repos.length === 1 ? "" : "s"} detected`;
    } catch (e) {
      console.warn("list_repos failed:", e);
    }
  }
  await refreshCount();

  const addBtn = container.querySelector(".wizard-add-folder") as HTMLButtonElement;
  const scanBtn = container.querySelector(".wizard-scan-folder") as HTMLButtonElement;

  // Reuse the existing Tauri dialog plugin.
  const { open: openDialog } = await import("@tauri-apps/plugin-dialog");

  addBtn.addEventListener("click", async () => {
    const picked = await openDialog({ directory: true });
    if (typeof picked !== "string") return;
    try {
      await invoke("add_folder", { path: picked });
      await refreshCount();
    } catch (e) {
      console.warn("add_folder failed:", e);
    }
  });

  scanBtn.addEventListener("click", async () => {
    const picked = await openDialog({ directory: true });
    if (typeof picked !== "string") return;
    try {
      await invoke("scan_for_repos", { rootPath: picked });
      await refreshCount();
    } catch (e) {
      console.warn("scan_for_repos failed:", e);
    }
  });

  setCanProceed(true); // Always skippable.
}

interface WizardSettings {
  default_model: string;
  default_auto_grid: string;
  notify_mode: string;
}

async function renderStep4Settings(
  container: HTMLElement,
  _state: WizardState,
  setCanProceed: (can: boolean) => void,
): Promise<void> {
  let current: WizardSettings;
  try {
    current = await invoke<WizardSettings>("get_settings");
  } catch (e) {
    console.warn("get_settings failed:", e);
    current = { default_model: "", default_auto_grid: "3x3", notify_mode: "unfocused" };
  }

  container.innerHTML = `
    <h2>Step 4: Defaults</h2>
    <label class="wizard-row">
      <span>Default model</span>
      <select class="wizard-default-model">
        <option value="">(use Claude's default)</option>
        <option value="opus">opus</option>
        <option value="sonnet">sonnet</option>
        <option value="haiku">haiku</option>
      </select>
    </label>
    <label class="wizard-row">
      <span>Default Auto-grid layout</span>
      <select class="wizard-default-auto-grid">
        <option value="2x2">2×2 (4 panes)</option>
        <option value="3x3">3×3 (9 panes)</option>
      </select>
    </label>
    <label class="wizard-row">
      <span>Notification mode</span>
      <select class="wizard-notify-mode">
        <option value="unfocused">When app is unfocused</option>
        <option value="always">Always</option>
      </select>
    </label>
  `;

  const modelSel = container.querySelector(".wizard-default-model") as HTMLSelectElement;
  const gridSel = container.querySelector(".wizard-default-auto-grid") as HTMLSelectElement;
  const notifySel = container.querySelector(".wizard-notify-mode") as HTMLSelectElement;
  modelSel.value = current.default_model;
  gridSel.value = current.default_auto_grid;
  notifySel.value = current.notify_mode;

  async function commit(): Promise<void> {
    try {
      const fresh = await invoke<Record<string, unknown>>("get_settings");
      fresh.default_model = modelSel.value;
      fresh.default_auto_grid = gridSel.value;
      fresh.notify_mode = notifySel.value;
      await invoke("save_settings", { settings: fresh });
    } catch (e) {
      console.warn("save_settings failed:", e);
    }
  }
  modelSel.addEventListener("change", () => void commit());
  gridSel.addEventListener("change", () => void commit());
  notifySel.addEventListener("change", () => void commit());

  setCanProceed(true);
}

function renderStep5Persistence(
  container: HTMLElement,
  _state: WizardState,
  setCanProceed: (can: boolean) => void,
): void {
  container.innerHTML = `
    <h2>Step 5: Sessions persist between launches</h2>
    <p>claude-multiplex remembers your Claude Code sessions. When you close and reopen the app:</p>
    <ul>
      <li>Previous sessions appear in the sidebar with a <em>"click to resume"</em> label.</li>
      <li>Clicking a resumable row resumes that conversation in place.</li>
      <li>Sessions hidden via the pane <code>−</code> button stay hidden until you click their sidebar row.</li>
    </ul>
    <p>You don't need to do anything for this to work — it's automatic.</p>
  `;
  setCanProceed(true);
}

function renderStep6Finish(
  container: HTMLElement,
  _state: WizardState,
  setCanProceed: (can: boolean) => void,
): void {
  container.innerHTML = `
    <h2>All set!</h2>
    <p>You're ready to start using claude-multiplex.</p>
    <p>You can run this wizard again any time from Settings.</p>
  `;
  setCanProceed(true);
}

export async function openWizardModal(source: WizardSource): Promise<void> {
  return new Promise(resolve => {
    const state: WizardState = { source, currentStep: 1, totalSteps: 6 };

    const modal = document.createElement("div");
    modal.className = "modal wizard-modal";
    let backdrop: HTMLDivElement;
    const close = () => {
      backdrop.remove();
      resolve();
    };
    backdrop = buildBackdrop(modal, close);
    backdrop.classList.add("wizard-backdrop");
    document.body.appendChild(backdrop);

    modal.innerHTML = `
      <div class="wizard-progress">Step <span class="wizard-step-num">1</span> / 6</div>
      <div class="wizard-step-container"></div>
      <div class="wizard-footer">
        <button class="wizard-back" type="button" disabled>Back</button>
        <button class="wizard-next" type="button">Next</button>
        <button class="wizard-cancel" type="button">Cancel</button>
      </div>
    `;

    const stepContainer = modal.querySelector(".wizard-step-container") as HTMLElement;
    const stepNum = modal.querySelector(".wizard-step-num") as HTMLElement;
    const backBtn = modal.querySelector(".wizard-back") as HTMLButtonElement;
    const nextBtn = modal.querySelector(".wizard-next") as HTMLButtonElement;
    const cancelBtn = modal.querySelector(".wizard-cancel") as HTMLButtonElement;

    function setCanProceed(can: boolean): void {
      nextBtn.disabled = !can;
    }

    let pendingOnAdvance: (() => Promise<void>) | null = null;

    async function renderStep(n: number): Promise<void> {
      state.currentStep = n;
      stepNum.textContent = String(n);
      backBtn.disabled = n === 1;
      stepContainer.innerHTML = "";
      pendingOnAdvance = null;
      setCanProceed(false);

      switch (n) {
        case 1: {
          const { canProceed } = renderStep1Welcome(stepContainer, state);
          setCanProceed(canProceed);
          break;
        }
        case 2: {
          const result = await renderStep2ClaudeAndHooks(stepContainer, state, setCanProceed);
          pendingOnAdvance = result.onAdvance ?? null;
          // canProceed is set inside check() via the setCanProceed callback.
          break;
        }
        case 3: {
          await renderStep3StarterFolder(stepContainer, state, setCanProceed);
          break;
        }
        case 4: {
          await renderStep4Settings(stepContainer, state, setCanProceed);
          break;
        }
        case 5: {
          renderStep5Persistence(stepContainer, state, setCanProceed);
          break;
        }
        case 6: {
          renderStep6Finish(stepContainer, state, setCanProceed);
          break;
        }
        default:
          stepContainer.textContent = `Step ${n} (placeholder)`;
          setCanProceed(true);
      }

      nextBtn.textContent = n === state.totalSteps ? "Finish" : "Next";
    }

    backBtn.addEventListener("click", () => {
      void renderStep(state.currentStep - 1);
    });

    nextBtn.addEventListener("click", async () => {
      if (pendingOnAdvance) {
        nextBtn.disabled = true;
        try {
          await pendingOnAdvance();
        } catch (e) {
          console.warn("wizard advance hook failed:", e);
        }
      }
      if (state.currentStep < state.totalSteps) {
        void renderStep(state.currentStep + 1);
      } else {
        await setWizardCompleted(true);
        close();
      }
    });

    cancelBtn.addEventListener("click", async () => {
      const confirmed = window.confirm("Skip setup? You can run it again from Settings.");
      if (!confirmed) return;
      if (source === "first-launch") {
        await setWizardCompleted(true);
      }
      close();
    });

    void renderStep(1);
  });
}
