import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";

export interface TerminalHandle {
  term: Terminal;
  fit: FitAddon;
}

export function mountTerminal(container: HTMLElement): TerminalHandle {
  const term = new Terminal({
    fontFamily: "Cascadia Mono, Consolas, monospace",
    fontSize: 13,
    theme: { background: "#1e1e1e", foreground: "#d4d4d4" },
    cursorBlink: true,
    convertEol: false,
    scrollback: 100_000,
  });

  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(container);

  try {
    term.loadAddon(new WebglAddon());
  } catch (e) {
    console.warn("WebGL addon failed; falling back to canvas/dom renderer", e);
  }

  fit.fit();
  window.addEventListener("resize", () => fit.fit());

  return { term, fit };
}
