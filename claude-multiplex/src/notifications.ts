import { invoke } from "@tauri-apps/api/core";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification as sendNotificationRaw,
} from "@tauri-apps/plugin-notification";
import { findSession, getAllSessions } from "./sessions";
import { showToast } from "./panels/repos";

interface SettingsLike {
  notify_mode: string;
}

interface SessionStateTransition {
  sessionId: string;
  prevState: string;
  newState: string;
}

let permissionGranted = false;

function sendNotification(args: { title: string; body: string }): void {
  // Plan 10 test hook: record notification attempts so e2e specs can assert
  // without depending on the OS toast actually showing.
  const test = (window as unknown as { __cmxTest?: { notificationsLog?: { title: string; body: string }[] } }).__cmxTest;
  if (test?.notificationsLog) {
    test.notificationsLog.push({ title: args.title, body: args.body });
  }
  // Plan 11: in-app fallback toast — Windows silently drops OS toasts from
  // portable builds with no installer-registered Start Menu shortcut backing
  // the AUMID. Always show the in-app toast so users see notifications
  // regardless of OS toast delivery.
  showToast(`${args.title} — ${args.body}`, 6000);
  if (!permissionGranted) return;
  try {
    sendNotificationRaw(args);
  } catch (e) {
    console.warn("sendNotification failed:", e);
  }
}

export async function hydrateNotifications(): Promise<void> {
  try {
    permissionGranted = await isPermissionGranted();
    if (!permissionGranted) {
      const result = await requestPermission();
      permissionGranted = result === "granted";
    }
  } catch (e) {
    console.warn("notification permission check failed:", e);
  }

  window.addEventListener("cmx:session-state-transition", e => {
    const detail = (e as CustomEvent<SessionStateTransition>).detail;
    onSessionStateChanged(detail).catch(err => console.warn("notification handler failed:", err));
  });

  await refreshTrayBadge();
}

// "User's turn" states — assistant is not actively working, so the user can
// (or needs to) provide input. Transitions into this set should notify.
const USER_TURN_STATES = new Set(["idle", "waiting", "attention"]);

function titleFor(newState: string): string {
  switch (newState) {
    case "attention": return "Claude needs your input";
    case "waiting": return "Claude is waiting for you";
    case "idle": return "Claude is ready";
    default: return "Claude";
  }
}

async function onSessionStateChanged(detail: SessionStateTransition): Promise<void> {
  const { sessionId, prevState, newState } = detail;
  // Notify when entering a user-turn state from a non-user-turn state, except
  // for the initial Spawning → Idle (that's just session setup; the user
  // already knows they just spawned it).
  const enteringUserTurn =
    USER_TURN_STATES.has(newState) &&
    !USER_TURN_STATES.has(prevState) &&
    prevState !== "spawning";
  if (enteringUserTurn) {
    let mode = "unfocused";
    try {
      const settings = await invoke<SettingsLike>("get_settings");
      mode = settings.notify_mode;
    } catch (e) {
      console.warn("get_settings (notify_mode) failed:", e);
    }
    const shouldFire =
      mode === "always" ||
      (mode !== "always" && !document.hasFocus());
    if (shouldFire) {
      const entry = findSession(sessionId);
      // Always invoke the wrapper so the test recorder logs even when OS
      // permission is denied; the wrapper itself skips the OS call if not granted.
      sendNotification({
        title: titleFor(newState),
        body: entry?.name ?? sessionId,
      });
      // Plan 11: flash the taskbar to grab attention. Windows' FlashWindowEx
      // is a no-op when the window already has focus, so calling it
      // unconditionally is safe and lets notify_mode="always" still produce
      // taskbar attention when the user briefly looks elsewhere.
      try {
        await invoke("flash_taskbar");
      } catch (e) {
        console.warn("flash_taskbar failed:", e);
      }
      // Plan 11: flash the pane outline so the user can spot which session
      // wants their input even when multiple panes are visible.
      const pane = document.querySelector<HTMLElement>(`.pane[data-session-id="${sessionId}"]`);
      if (pane) {
        pane.classList.remove("attention-flash");
        // Force reflow so a re-trigger of the animation actually restarts it.
        void pane.offsetWidth;
        pane.classList.add("attention-flash");
        window.setTimeout(() => pane.classList.remove("attention-flash"), 2200);
      }
    }
  }
  await refreshTrayBadge();
}

async function refreshTrayBadge(): Promise<void> {
  const count = getAllSessions().filter(s => USER_TURN_STATES.has(s.lastState)).length;
  try {
    await invoke("set_attention_count", { count });
  } catch (e) {
    console.warn("set_attention_count failed:", e);
  }
}
