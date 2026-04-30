import { mountTerminal } from "./terminal";

window.addEventListener("DOMContentLoaded", () => {
  const container = document.getElementById("term");
  if (!container) throw new Error("missing #term");
  const { term } = mountTerminal(container);
  term.writeln("Claude Multiplex spike — terminal mounted.");
  term.writeln("Local echo only (no PTY connected yet). Type to test.");
  term.write("$ ");
  term.onData(data => term.write(data));
});
