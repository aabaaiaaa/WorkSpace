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
        // 2-6 added in subsequent tasks (T15-T19)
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
