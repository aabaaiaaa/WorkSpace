import { invoke } from "@tauri-apps/api/core";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification as sendNotificationRaw,
} from "@tauri-apps/plugin-notification";
import { findSession, getAllSessions } from "./sessions";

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

async function onSessionStateChanged(detail: SessionStateTransition): Promise<void> {
  const { sessionId, prevState, newState } = detail;
  if (newState === "attention" && prevState !== "attention") {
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
        title: "Claude needs your input",
        body: entry?.name ?? sessionId,
      });
    }
  }
  await refreshTrayBadge();
}

async function refreshTrayBadge(): Promise<void> {
  const count = getAllSessions().filter(s => s.lastState === "attention").length;
  try {
    await invoke("set_attention_count", { count });
  } catch (e) {
    console.warn("set_attention_count failed:", e);
  }
}
