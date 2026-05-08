import { invoke } from "@tauri-apps/api/core";

export type TutorialSource = "first-launch" | "settings";

interface TutorialStep {
  targetSelector?: string;
  centered?: boolean;
  title: string;
  body: string;
  arrow?: "top" | "bottom" | "left" | "right";
}

const TUTORIAL_STEPS: TutorialStep[] = [
  {
    targetSelector: "#repos-new-session",
    title: "Start a session from a repo",
    body: "Select a repo or a sub-folder in the panel below this button, then click here. The session opens with that folder as its working directory.",
    arrow: "bottom",
  },
  {
    targetSelector: "#sessions-new-session",
    title: "Start a session anywhere",
    body: "This opens the New Session dialog where you can pick any working directory, override the model, and add args.",
    arrow: "bottom",
  },
  {
    targetSelector: "#layout-mode",
    title: "Switch grid layouts",
    body: "Auto fits the number of panes you have open. Fixed layouts (1×2, 2×2, 3×3) keep the grid shape regardless of session count — extras paginate.",
    arrow: "bottom",
  },
  {
    targetSelector: "#settings",
    title: "Settings",
    body: "Defaults for new sessions, hooks management, terminal command, and re-running this tutorial all live in here.",
    arrow: "bottom",
  },
  {
    centered: true,
    title: "You're all set",
    body: "Enjoy claude-multiplex! Please report any bugs you find.",
  },
];

async function setTutorialCompleted(value: boolean): Promise<void> {
  try {
    const s = await invoke<Record<string, unknown>>("get_settings");
    s.tutorial_completed = value;
    await invoke("save_settings", { settings: s });
  } catch (e) {
    console.warn("could not flag tutorial_completed:", e);
  }
}

export async function openTutorial(source: TutorialSource): Promise<void> {
  return new Promise(resolve => {
    let currentStep = 0;

    const backdrop = document.createElement("div");
    backdrop.className = "tutorial-backdrop";

    const spotlight = document.createElement("div");
    spotlight.className = "tutorial-spotlight";

    const tooltip = document.createElement("div");
    tooltip.className = "tutorial-tooltip";

    backdrop.appendChild(spotlight);
    backdrop.appendChild(tooltip);
    document.body.appendChild(backdrop);

    const close = async () => {
      window.removeEventListener("resize", reposition);
      backdrop.remove();
      // Always flag tutorial_completed=true on close when triggered from
      // first-launch (Skip or Finish). From Settings, leave the flag alone —
      // user explicitly opened it; they're done re-watching regardless.
      if (source === "first-launch") {
        await setTutorialCompleted(true);
      }
      resolve();
    };

    function renderStep(): void {
      const step = TUTORIAL_STEPS[currentStep];
      const isLast = currentStep === TUTORIAL_STEPS.length - 1;
      tooltip.innerHTML = `
        <div class="tutorial-title">${step.title}</div>
        <div class="tutorial-body">${step.body}</div>
        <div class="tutorial-buttons">
          <button class="tutorial-skip" type="button">Skip</button>
          <button class="tutorial-next" type="button">${isLast ? "Finish" : "Next"}</button>
        </div>
      `;
      tooltip.querySelector(".tutorial-skip")!.addEventListener("click", () => void close());
      tooltip.querySelector(".tutorial-next")!.addEventListener("click", () => {
        if (currentStep < TUTORIAL_STEPS.length - 1) {
          currentStep += 1;
          renderStep();
        } else {
          void close();
        }
      });

      if (step.centered) {
        spotlight.style.display = "none";
        tooltip.style.left = "50%";
        tooltip.style.top = "50%";
        tooltip.style.transform = "translate(-50%, -50%)";
      } else if (step.targetSelector) {
        const target = document.querySelector(step.targetSelector) as HTMLElement | null;
        if (!target) {
          // Target missing — skip this step.
          if (currentStep < TUTORIAL_STEPS.length - 1) {
            currentStep += 1;
            renderStep();
          } else {
            void close();
          }
          return;
        }
        const rect = target.getBoundingClientRect();
        spotlight.style.display = "block";
        spotlight.style.left = rect.left - 4 + "px";
        spotlight.style.top = rect.top - 4 + "px";
        spotlight.style.width = rect.width + 8 + "px";
        spotlight.style.height = rect.height + 8 + "px";

        const arrow = step.arrow ?? "bottom";
        tooltip.style.transform = "none";
        const margin = 8;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const tw = tooltip.offsetWidth;
        const th = tooltip.offsetHeight;

        if (arrow === "bottom" || arrow === "top") {
          // Default-align tooltip's left to target's left; if that overflows
          // the viewport on the right, right-align the tooltip to target's right.
          let left = rect.left;
          if (left + tw + margin > vw) {
            left = Math.max(margin, rect.right - tw);
          }
          left = Math.max(margin, left);
          tooltip.style.left = left + "px";
          if (arrow === "bottom") {
            let top = rect.bottom + 12;
            if (top + th + margin > vh) {
              // Flip above the target if no room below.
              top = Math.max(margin, rect.top - th - 12);
            }
            tooltip.style.top = top + "px";
          } else {
            let top = rect.top - th - 12;
            if (top < margin) {
              top = rect.bottom + 12;
            }
            tooltip.style.top = top + "px";
          }
        } else if (arrow === "right") {
          let left = rect.right + 12;
          if (left + tw + margin > vw) {
            // Flip to left side if no room on right.
            left = Math.max(margin, rect.left - tw - 12);
          }
          tooltip.style.left = left + "px";
          tooltip.style.top = Math.max(margin, Math.min(rect.top, vh - th - margin)) + "px";
        } else if (arrow === "left") {
          let left = rect.left - tw - 12;
          if (left < margin) {
            left = rect.right + 12;
          }
          tooltip.style.left = left + "px";
          tooltip.style.top = Math.max(margin, Math.min(rect.top, vh - th - margin)) + "px";
        }
      }
    }

    function reposition(): void {
      renderStep();
    }
    window.addEventListener("resize", reposition);

    renderStep();
  });
}
