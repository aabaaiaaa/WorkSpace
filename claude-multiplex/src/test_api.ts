import { invoke } from "@tauri-apps/api/core";
import * as reposPanel from "./panels/repos";
import { hydrateSidebar } from "./sidebar";

export interface CmxTest {
  refreshRepos: () => Promise<void>;
  refreshSessions: () => Promise<void>;
  refreshLayout: () => Promise<void>;
  getSettings: () => Promise<unknown>;
  // Plan 10: notification recorder for e2e verification.
  notificationsLog: { title: string; body: string }[];
  resetNotifications: () => void;
}

declare global {
  interface Window {
    __cmxTest?: CmxTest;
  }
}

export async function installTestApi(): Promise<void> {
  const log: { title: string; body: string }[] = [];
  window.__cmxTest = {
    refreshRepos: async () => {
      await reposPanel.refresh();
    },
    refreshSessions: async () => {
      hydrateSidebar();
    },
    refreshLayout: async () => {
      // No-op v1; layout-specific hook lands when needed.
    },
    getSettings: async () => {
      return await invoke("get_settings");
    },
    notificationsLog: log,
    resetNotifications: () => { log.length = 0; },
  };
  console.info("[plan-10] __cmxTest installed");
}
