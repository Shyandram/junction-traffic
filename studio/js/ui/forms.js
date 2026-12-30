// Small DOM helpers and an auto-generated settings form.

export function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
    else if (key === "dataset") Object.assign(node.dataset, value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

// One choice of an enum option: its label when the catalog has one (the code goes in the tooltip), otherwise the code itself.
export function enumOptionAttrs(option, value) {
  const label = option.labels?.[value];
  return { value, text: label || value, title: label && value ? value : "" };
}

export function formatValue(field, value) {
  if (field.type === "select") return "";
  const number = Number(value);
  if (field.percent) return `${Math.round(number * 100)}%`;
  const digits = (String(field.step ?? 1).split(".")[1] ?? "").length;
  return `${number.toFixed(digits)}${field.unit ?? ""}`;
}

// fields: [{ key, label, type: number|range|select|checkbox, min, max, step, options, unit, percent, detailed }]
export function buildForm(host, fields, values, { onChange, showDetailed = () => true } = {}) {
  const current = { ...values };
  const rows = [];
  for (const field of fields) {
    const id = `field-${field.key}`;
    const output = el("output", { for: id });
    let input;
    if (field.type === "select") {
      input = el("select", { id }, field.options.map(([value, label]) => el("option", { value, text: label })));
      input.value = current[field.key];
    } else if (field.type === "checkbox") {
      input = el("input", { id, type: "checkbox" });
      input.checked = Boolean(current[field.key]);
    } else {
      input = el("input", { id, type: field.type === "range" ? "range" : "number", min: field.min, max: field.max, step: field.step ?? 1 });
      input.value = current[field.key];
    }
    const update = () => {
      const raw = field.type === "checkbox" ? input.checked : input.value;
      current[field.key] = field.type === "select" ? raw : field.type === "checkbox" ? raw : Number(raw);
      output.textContent = formatValue(field, current[field.key]);
      onChange?.(field.key, current[field.key], current);
      refresh();
    };
    input.addEventListener("input", update);
    output.textContent = formatValue(field, current[field.key]);
    const row = el("label", { class: `field${field.detailed ? " detailed" : ""}` }, el("span", {}, field.label, output), input);
    rows.push({ field, row });
    host.append(row);
  }
  const refresh = () => {
    for (const { field, row } of rows) row.hidden = Boolean(field.detailed) && !showDetailed(current);
  };
  refresh();
  return { values: () => ({ ...current }) };
}
