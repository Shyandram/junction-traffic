// Small form-row factories for the builder inspector. Unlike forms.js buildForm they return a handle with set(), so the inspector can
// refresh a value in place (after undo, or when another field changed it) without rebuilding the row and losing keyboard focus.
import { el } from "./forms.js";

export function numberField({ key, label, min, max, step = 1, unit = "", assumed = false, onInput, onCommit, onClear }) {
  const input = el("input", { type: "number", min, max, step, "aria-label": label, dataset: { field: key } });
  const badge = el("span", { class: "bld-badge", text: "假設", title: "沒有出處的預設值", hidden: !assumed });
  input.addEventListener("input", () => { if (input.value !== "" && Number.isFinite(input.valueAsNumber)) onInput?.(input.valueAsNumber); });
  input.addEventListener("change", () => { if (input.value === "") onClear?.(); onCommit?.(); });
  const row = el("label", { class: "bld-field" }, el("span", { class: "bld-label" }, label, unit ? el("small", { text: unit }) : null, badge), input);
  return { row, input, set(value, isAssumed = false) { if (document.activeElement !== input) input.value = value ?? ""; badge.hidden = !isAssumed; } };
}

export function selectField({ key, label, options, onInput }) {
  const input = el("select", { "aria-label": label, dataset: { field: key } }, options.map(([value, text]) => el("option", { value, text })));
  input.addEventListener("change", () => onInput?.(input.value));
  const row = el("label", { class: "bld-field" }, el("span", { class: "bld-label" }, label), input);
  return { row, input, set(value) { input.value = value; } };
}

export function checkField({ key, label, onInput }) {
  const input = el("input", { type: "checkbox", "aria-label": label, dataset: { field: key } });
  input.addEventListener("change", () => onInput?.(input.checked));
  const row = el("label", { class: "bld-check" }, input, el("span", { text: label }));
  return { row, input, set(value) { input.checked = Boolean(value); } };
}

export const section = (title, ...children) => el("section", { class: "bld-section" }, el("h3", { text: title }), ...children);
export const hint = text => el("p", { class: "hint", text });
export const actionButton = (text, onClick, attributes = {}) => el("button", { type: "button", text, "aria-label": attributes["aria-label"] ?? text, onclick: onClick, ...attributes });
