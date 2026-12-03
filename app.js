// Логика страницы: только отрисовка. Решение «что показать и что очистить»
// принимает resolveView из ui-state.mjs — оно покрыто тестами.
import { resolveView } from "./ui-state.mjs";

const form = document.querySelector("form");
const button = form.querySelector("button");
const message = document.querySelector("#message");
const ready = document.querySelector("#ready");
const manual = document.querySelector("#manual");
const invalid = document.querySelector("#invalid");
const topicEl = document.querySelector("#topic");
const draftEl = document.querySelector("#draft");
const reasonEl = document.querySelector("#manual-reason");

function render(view) {
  ready.hidden = view.state !== "ready";
  manual.hidden = view.state !== "manual";
  invalid.hidden = view.state !== "invalid";
  topicEl.textContent = view.topic;
  draftEl.textContent = view.draft;
  reasonEl.textContent = view.reason;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  button.disabled = true;
  try {
    const response = await fetch("/api/triage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: message.value }),
    });
    const data = await response.json().catch(() => null);
    render(resolveView(response.status, data));
  } catch {
    render(resolveView(503, null));
  } finally {
    button.disabled = false;
  }
});
