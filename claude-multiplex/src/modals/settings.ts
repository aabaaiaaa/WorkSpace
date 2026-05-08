import { invoke } from "@tauri-apps/api/core";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";
import { buildBackdrop, parseWhitespaceArgs, escapeHtml } from "./_helpers";
import { refresh as refreshReposPanel } from "../panels/repos";
import { openWizardModal } from "./wizard";

interface Settings {
  default_cmd: string;
  default_model: string;
  default_effort: string;
  default_args: string[];
  default_cwd: string | null;
  default_auto_grid: string;
  notify_mode: string;
  terminal_cmd: string;
  terminal_args: string[];
  wizard_completed: boolean;
  tutorial_completed: boolean;
}

export async function openSettingsModal(): Promise<void> {
  let settings: Settings;
  try {
    settings = await invoke<Settings>("get_settings");
  } catch (e) {
    console.warn("get_settings failed:", e);
    settings = {
      default_cmd: "claude",
      default_model: "",
      default_effort: "",
      default_args: [],
      default_cwd: null,
      default_auto_grid: "3x3",
      notify_mode: "unfocused",
      terminal_cmd: "cmd.exe",
      terminal_args: [],
      wizard_completed: false,
      tutorial_completed: false,
    };
  }

  const modal = buildModal(settings);
  let backdrop: HTMLDivElement;

  return new Promise<void>(async (resolve) => {
    const close = () => {
      backdrop.remove();
      resolve();
    };
    backdrop = buildBackdrop(modal, close);
    document.body.appendChild(backdrop);

    // Browse button for cwd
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

    // Hooks section
    const hooksStatusEl = modal.querySelector(".hooks-status") as HTMLElement;
    refreshHooksStatus(hooksStatusEl);

    const installBtn = modal.querySelector("[data-action='install-hooks']") as HTMLButtonElement;
    installBtn.addEventListener("click", async () => {
      try {
        await invoke("install_hooks");
      } catch (e) {
        console.warn("install_hooks failed:", e);
      }
      await refreshHooksStatus(hooksStatusEl);
      window.dispatchEvent(new CustomEvent("cmx:hooks-status-changed"));
    });

    const uninstallBtn = modal.querySelector("[data-action='uninstall-hooks']") as HTMLButtonElement;
    uninstallBtn.addEventListener("click", async () => {
      try {
        await invoke("uninstall_hooks");
      } catch (e) {
        console.warn("uninstall_hooks failed:", e);
      }
      await refreshHooksStatus(hooksStatusEl);
      window.dispatchEvent(new CustomEvent("cmx:hooks-status-changed"));
    });

    // Scan roots
    const scanRootsList = modal.querySelector(".scan-roots-list") as HTMLElement;
    const refreshAllBtn = modal.querySelector(".refresh-all") as HTMLButtonElement;
    renderScanRoots(scanRootsList);
    const scanRootsStatus = modal.querySelector(".scan-roots-status") as HTMLElement;
    refreshAllBtn.addEventListener("click", async () => {
      let summary: string;
      try {
        const result = await invoke<{ perRoot: { added: number; skippedDuplicates: number; missing: boolean }[] }>(
          "refresh_all_scan_roots",
        );
        const totalRoots = result.perRoot.length;
        const addedSum = result.perRoot.reduce((n, r) => n + r.added, 0);
        const skippedSum = result.perRoot.reduce((n, r) => n + r.skippedDuplicates, 0);
        const missingCount = result.perRoot.filter(r => r.missing).length;
        const parts = [`refreshed ${totalRoots} root${totalRoots === 1 ? "" : "s"}`];
        if (addedSum > 0) parts.push(`+${addedSum} added`);
        if (skippedSum > 0) parts.push(`${skippedSum} duplicate${skippedSum === 1 ? "" : "s"} skipped`);
        if (missingCount > 0) parts.push(`${missingCount} missing`);
        summary = parts.join(" · ");
      } catch (e) {
        console.warn("refresh_all_scan_roots failed:", e);
        summary = `failed: ${e}`;
      }
      scanRootsStatus.textContent = summary;
      scanRootsStatus.removeAttribute("hidden");
      await renderScanRoots(scanRootsList);
      try {
        await refreshReposPanel();
      } catch (e) {
        console.warn("refresh repos panel failed:", e);
      }
    });

    // Cancel
    const cancelBtn = modal.querySelector("button.cancel") as HTMLButtonElement;
    cancelBtn.addEventListener("click", close);

    // Wizard button
    const wizardBtn = modal.querySelector("#run-wizard-btn") as HTMLButtonElement;
    wizardBtn.addEventListener("click", () => {
      close();
      openWizardModal("settings").catch(err => console.warn("wizard error:", err));
    });

    // Tutorial button
    const tutorialBtn = modal.querySelector("#run-tutorial-btn") as HTMLButtonElement;
    tutorialBtn.addEventListener("click", async () => {
      close();
      const { openTutorial } = await import("./tutorial");
      await openTutorial("settings");
    });

    // Open log folder button
    const openLogBtn = modal.querySelector("#open-log-folder-btn") as HTMLButtonElement;
    openLogBtn.addEventListener("click", async () => {
      try {
        const dir = await invoke<string>("get_log_dir");
        await invoke("open_in_file_explorer", { path: dir });
      } catch (e) {
        console.warn("open log folder failed:", e);
      }
    });

    // Version footer
    try {
      const info = await invoke<{ version: string; sha: string; build_date: string }>("get_app_info");
      const footer = modal.querySelector("#version-footer") as HTMLElement;
      footer.textContent = `claude-multiplex v${info.version} (${info.sha} / ${info.build_date})`;
    } catch (e) {
      console.warn("get_app_info failed:", e);
      // Leave the placeholder text in place.
    }

    // Save
    const saveBtn = modal.querySelector("button.primary") as HTMLButtonElement;
    const errorEl = modal.querySelector(".modal-error") as HTMLElement;
    saveBtn.addEventListener("click", async () => {
      const cmdInput = modal.querySelector("[data-field='cmd']") as HTMLInputElement;
      const modelInput = modal.querySelector("[data-field='model']") as HTMLInputElement;
      const effortSelect = modal.querySelector("[data-field='effort']") as HTMLSelectElement;
      const argsInput = modal.querySelector("[data-field='args']") as HTMLInputElement;
      const autoGridSelect = modal.querySelector("[data-field='auto-grid']") as HTMLSelectElement;
      const notifyModeSelect = modal.querySelector("[data-field='notify-mode']") as HTMLSelectElement;
      const terminalCmdInput = modal.querySelector("#terminal-cmd") as HTMLInputElement;
      const terminalArgsInput = modal.querySelector("#terminal-args") as HTMLInputElement;

      const updated: Settings = {
        default_cmd: cmdInput.value.trim() || "claude",
        default_model: modelInput.value.trim(),
        default_effort: effortSelect.value,
        default_args: parseWhitespaceArgs(argsInput.value),
        default_cwd: cwdInput.value.trim() || null,
        default_auto_grid: autoGridSelect.value || "3x3",
        notify_mode: notifyModeSelect.value || "unfocused",
        terminal_cmd: terminalCmdInput.value.trim() || "cmd.exe",
        terminal_args: parseWhitespaceArgs(terminalArgsInput.value),
        wizard_completed: settings.wizard_completed,
        tutorial_completed: settings.tutorial_completed,
      };

      try {
        await invoke("save_settings", { settings: updated });
        window.dispatchEvent(new CustomEvent("cmx:settings-changed"));
        close();
      } catch (e) {
        console.warn("save_settings failed:", e);
        errorEl.textContent = `Save failed: ${e}`;
      }
    });
  });
}

async function refreshHooksStatus(el: HTMLElement): Promise<void> {
  try {
    const status = await invoke<string>("hooks_health");
    el.dataset.status = status;
    el.textContent =
      status === "healthy"
        ? "● Healthy"
        : status === "drifted"
        ? "⚠ Drifted (entries differ from expected)"
        : "⚠ Missing (hooks not installed in claude settings)";
  } catch (e) {
    console.warn("hooks_health failed:", e);
    el.dataset.status = "missing";
    el.textContent = "✗ Status check failed";
  }
}

function buildModal(settings: Settings): HTMLDivElement {
  const modal = document.createElement("div");
  modal.className = "modal settings-modal";
  modal.innerHTML = `
    <h4>Settings</h4>
    <div class="field">
      <label>Default model</label>
      <input type="text" data-field="model" value="${escapeHtml(settings.default_model)}" placeholder="opus / sonnet / haiku / (empty)" />
      <div class="helper">Adds <code>--model &lt;value&gt;</code> to every new session. Empty = no override.</div>
    </div>
    <div class="field">
      <label>Default effort</label>
      <select data-field="effort" class="select">
        <option value=""${settings.default_effort === "" ? " selected" : ""}>(use Claude's default)</option>
        <option value="low"${settings.default_effort === "low" ? " selected" : ""}>low</option>
        <option value="medium"${settings.default_effort === "medium" ? " selected" : ""}>medium</option>
        <option value="high"${settings.default_effort === "high" ? " selected" : ""}>high</option>
        <option value="xhigh"${settings.default_effort === "xhigh" ? " selected" : ""}>xhigh</option>
        <option value="max"${settings.default_effort === "max" ? " selected" : ""}>max</option>
      </select>
      <div class="helper">Adds <code>--effort &lt;level&gt;</code> to every new session. Empty = no override.</div>
    </div>
    <div class="field">
      <label>Default Auto grid (max per page)</label>
      <select data-field="auto-grid" class="select">
        <option value="1x2"${settings.default_auto_grid === "1x2" ? " selected" : ""}>1×2 (2 panes/page)</option>
        <option value="2x2"${settings.default_auto_grid === "2x2" ? " selected" : ""}>2×2 (4 panes/page)</option>
        <option value="3x3"${settings.default_auto_grid === "3x3" || !["1x2","2x2","3x3"].includes(settings.default_auto_grid) ? " selected" : ""}>3×3 (9 panes/page)</option>
      </select>
      <div class="helper">Auto mode caps each page at this size; further sessions paginate.</div>
    </div>
    <div class="section-divider"></div>
    <div class="section-title">Notifications</div>
    <div class="field">
      <label>Notify on attention</label>
      <select data-field="notify-mode" class="select">
        <option value="unfocused"${settings.notify_mode === "unfocused" || !["always","unfocused"].includes(settings.notify_mode) ? " selected" : ""}>Only when app is unfocused</option>
        <option value="always"${settings.notify_mode === "always" ? " selected" : ""}>Always</option>
      </select>
      <div class="helper">Fire desktop notifications when Claude needs your input.</div>
    </div>
    <details class="advanced">
      <summary>Advanced</summary>
      <div class="field">
        <label>Default cmd</label>
        <input type="text" data-field="cmd" value="${escapeHtml(settings.default_cmd)}" />
        <div class="helper">Production users: <code>claude</code>. Tests can override (e.g., <code>cmd.exe</code>).</div>
      </div>
      <div class="field">
        <label>Default additional args</label>
        <input type="text" data-field="args" value="${escapeHtml(settings.default_args.join(" "))}" placeholder="e.g., --no-color" />
        <div class="helper">Whitespace-split. Applied to every new session.</div>
      </div>
      <div class="field">
        <label>Terminal cmd</label>
        <input id="terminal-cmd" type="text" placeholder="cmd.exe" value="${escapeHtml(settings.terminal_cmd)}" />
        <div class="helper">cmd.exe and pwsh.exe open at the selected path automatically. For Windows Terminal, use <code>wt.exe</code>.</div>
      </div>
      <div class="field">
        <label>Terminal args</label>
        <input id="terminal-args" type="text" placeholder="(empty)" value="${escapeHtml(settings.terminal_args.join(" "))}" />
        <div class="helper">Whitespace-split. For Windows Terminal at a path, use <code>-d .</code></div>
      </div>
      <div class="field">
        <label>Default working directory</label>
        <div class="field-row">
          <input type="text" data-field="cwd" value="${escapeHtml(settings.default_cwd ?? "")}" />
          <button class="browse">Browse…</button>
        </div>
        <div class="helper">Pre-fills the working directory field in the New Session modal.</div>
      </div>
      <div class="field">
        <label>Hooks</label>
        <div class="hooks-status" data-status="missing">…</div>
        <div class="hooks-actions">
          <button data-action="install-hooks">Install</button>
          <button data-action="uninstall-hooks">Uninstall</button>
        </div>
        <div class="helper">Hooks let claude-multiplex track session state from Claude Code's lifecycle events.</div>
      </div>
      <div class="field">
        <label>Scan roots</label>
        <div class="scan-roots-actions">
          <button class="refresh-all" type="button">Refresh all</button>
        </div>
        <div class="scan-roots-status" hidden></div>
        <div class="scan-roots-list">…</div>
        <div class="helper">Folders scanned for repos. Click <code>×</code> to remove.</div>
      </div>
      <div class="field">
        <label>Tools</label>
        <div class="advanced-actions">
          <button id="run-wizard-btn" type="button">Run setup wizard…</button>
          <button id="run-tutorial-btn" type="button">Run tutorial…</button>
          <button id="open-log-folder-btn" type="button">Open log folder</button>
        </div>
      </div>
    </details>
    <div class="settings-version-footer" id="version-footer">claude-multiplex …</div>
    <div class="modal-error"></div>
    <div class="actions">
      <button class="cancel">Cancel</button>
      <button class="primary">Save</button>
    </div>
  `;
  return modal;
}

interface ScanRootView {
  id: string;
  path: string;
  lastScannedAtMs: number;
  exists: boolean;
}

async function renderScanRoots(container: HTMLElement): Promise<void> {
  let roots: ScanRootView[];
  try {
    roots = await invoke<ScanRootView[]>("list_scan_roots");
  } catch (e) {
    console.warn("list_scan_roots failed:", e);
    roots = [];
  }
  if (roots.length === 0) {
    container.innerHTML = `<div class="helper">No scan roots yet. Use "Scan folder…" in the Repos panel.</div>`;
    return;
  }
  container.innerHTML = "";
  for (const r of roots) {
    const row = document.createElement("div");
    row.className = "scan-root-row";
    row.innerHTML = `
      <span class="scan-root-path${r.exists ? "" : " missing"}">${escapeHtml(r.path)}</span>
      <span class="scan-root-time">${new Date(r.lastScannedAtMs).toLocaleString()}</span>
      <button class="scan-root-remove" type="button" title="Remove from list">×</button>
    `;
    const removeBtn = row.querySelector(".scan-root-remove") as HTMLButtonElement;
    removeBtn.addEventListener("click", async () => {
      try {
        await invoke("remove_scan_root", { id: r.id });
      } catch (e) {
        console.warn("remove_scan_root failed:", e);
      }
      await renderScanRoots(container);
    });
    container.appendChild(row);
  }
}
