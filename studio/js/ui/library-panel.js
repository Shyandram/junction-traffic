// The 「參數庫」 tab: browse every class and variant of the parameter library with each value's status, source and model.
// The helpers up to LibraryPanel are pure (no DOM) so they are tested directly; the panel only turns their output into nodes.
// All data strings go in as text nodes (el's `text` and string children), never as HTML.
import { BEHAVIOUR_FIELDS, DOMAINS, FIELDS, STATUSES } from "../../../library/schema.js";
import { el } from "./forms.js";

export const STATUS_LABEL = { measured: "實測", derived: "推導", calibrated: "校正", assumed: "假設", legacy: "沿用", unavailable: "未取得" };
const DOMAIN_LABEL = { vehicle: "車輛", person: "人員", environment: "環境" };
const ROLE_LABEL = { dynamics: "動力學", contact: "接觸", crush: "壓潰", behaviour: "行為", friction: "摩擦", visibility: "能見度", structure: "結構", render: "繪製" };
const FIDELITY_LABEL = { light: "輕量", detailed: "詳細" };
const MODEL_STATUS_LABEL = { implemented: "已實作", planned: "規劃中" };
const ENGINE_LABEL = { sandbox: "沙盒", corridor: "走廊" };
const BEHAVIOUR_LABEL = {
  "sandbox.v0": "IDM 期望速度 v0", "sandbox.a": "IDM 加速度 a", "sandbox.comfort_decel_mps2": "IDM 舒適減速度 b", "sandbox.T": "IDM 時距 T",
  "sandbox.s0": "IDM 最小間距 s0", "sandbox.clearance": "側向餘裕 clearance", "sandbox.maxLaneOffset": "車道內偏移上限",
  "corridor.acceleration": "走廊 加速度", "corridor.max_decel_mps2": "走廊 最大減速度（煞車能力）", "corridor.comfort_decel_mps2": "走廊 舒適減速度", "corridor.gap": "走廊 最小淨距",
};

const isBehaviourKey = key => key.includes(".");
const usable = entry => typeof entry?.value === "number" && Number.isFinite(entry.value);

// "Physical" = the entries under `variant.physical`, whose keys are the schema's FIELDS (dimensions, mass, crush, tyres,
// person and environment properties). Behaviour-layer values, composition and occupancy shares, and the legacy snapshot are
// other layers and are not counted. Every status is present in the result, with 0 where none occurs.
// `library` gates the variants: only those that compiled count, so the tally matches what the engines can read.
export function statusCounts(library, data) {
  const counts = Object.fromEntries(STATUSES.map(status => [status, 0]));
  for (const variant of data.variants ?? []) {
    if (!library.index.has(variant.id)) continue;
    for (const [key, entry] of Object.entries(variant.physical ?? {})) {
      if (Object.hasOwn(FIELDS, key) && Object.hasOwn(counts, entry?.status)) counts[entry.status] += 1;
    }
  }
  return counts;
}

const toRow = (key, label, entry, fallbackFrom) => ({
  key, label, value: usable(entry) ? entry.value : null, unit: entry.unit ?? "", status: entry.status,
  source: entry.source ?? null, note: entry.note ?? "", fallbackFrom,
});

// One row per entry the variant or its class defines. Physical rows are the variant's own (the library never borrows a
// physical value across variants, so fallbackFrom is null and a missing value is an `unavailable` entry). Behaviour rows are
// keyed "<engine>.<key>"; one that the variant lacks comes from its class and carries that class id in fallbackFrom,
// exactly as compile.js resolves it.
export function variantRows(data, variantId) {
  const variant = (data.variants ?? []).find(item => item.id === variantId);
  if (!variant) return [];
  const cls = (data.classes ?? []).find(item => item.id === variant.class);
  const rows = [];
  for (const key of Object.keys(FIELDS)) {
    const entry = variant.physical?.[key];
    if (entry) rows.push(toRow(key, FIELDS[key].label, entry, null));
  }
  for (const [engine, keys] of Object.entries(BEHAVIOUR_FIELDS)) {
    for (const key of Object.keys(keys)) {
      const own = variant.behaviour?.[engine]?.[key];
      const inherited = cls?.behaviour?.[engine]?.[key];
      const fromClass = !usable(own) && inherited && (usable(inherited) || !own);
      const entry = fromClass ? inherited : own;
      if (!entry) continue;
      const id = `${engine}.${key}`;
      rows.push(toRow(id, BEHAVIOUR_LABEL[id] ?? id, entry, fromClass ? cls.id : null));
    }
  }
  return rows;
}

// The class's models in the class's own order. `references` and `model` are ids; sourceLink() resolves a reference.
export function classModels(data, classId) {
  const cls = (data.classes ?? []).find(item => item.id === classId);
  const byId = new Map((data.models ?? []).map(model => [model.id, model]));
  const out = [];
  for (const ref of cls?.models ?? []) {
    const model = byId.get(ref.model);
    if (!model) continue;
    out.push({
      role: model.role, model: model.id, label: model.label, status: model.status, fidelity: model.fidelity, summary: model.summary,
      equations: model.equations, assumptions: model.assumptions ?? [], validity: model.validity ?? [], references: model.references ?? [],
    });
  }
  return out;
}

// A link target only for http(s): a repo path, javascript:, data: or a malformed value yields null and shows as text.
function safeHttpUrl(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

export function sourceLink(data, sourceId) {
  const source = (data.sources ?? []).find(item => item.id === sourceId);
  if (!source) return { id: sourceId, title: String(sourceId), href: null, path: null, kind: null };
  const href = safeHttpUrl(source.url);
  return { id: source.id, title: source.title, href, path: href || typeof source.url !== "string" ? null : source.url, kind: source.kind };
}

// The shares this variant has in the class mix ("<class>") and in each host mix ("<class>@<host>").
export function compositionShares(data, variantId) {
  const variant = (data.variants ?? []).find(item => item.id === variantId);
  const out = [];
  for (const [key, shares] of Object.entries(data.composition ?? {})) {
    const [classId, host = null] = key.split("@");
    const entry = shares?.[variantId];
    if (classId === variant?.class && entry) out.push({ key, host, value: entry.value, status: entry.status, source: entry.source ?? null, note: entry.note ?? "" });
  }
  // The plain mix first, then the host mixes by host id, whatever order the data file lists them in.
  return out.sort((a, b) => (a.host ?? "").localeCompare(b.host ?? ""));
}

function formatValue(value) {
  return value === null ? "—" : String(Number(value.toPrecision(6)));
}

const tag = status => el("span", { class: `lib-tag lib-tag-${status}`, text: STATUS_LABEL[status] ?? status });

export class LibraryPanel {
  constructor(root, { library, data }) {
    this.root = root;
    this.library = library;
    this.data = data;
    this.selected = null;
    this.onlyNonMeasured = false;
    this.rowNodes = [];
    this.variantButtons = new Map();
    this.summary = el("p", { class: "lib-summary mono", role: "status" });
    this.filter = el("input", { type: "checkbox", id: "libraryNonMeasured" });
    this.filter.addEventListener("change", () => {
      this.onlyNonMeasured = this.filter.checked;
      this.applyFilter();
    });
    this.detail = el("div", { class: "lib-detail", "aria-live": "polite" }, el("p", { class: "hint", text: "從上方選一個型號，檢視每個值的狀態、出處與模型定義。" }));
    this.root.replaceChildren(
      el("h3", {}, "參數庫", el("small", { text: "值、狀態、出處與模型" })),
      this.summary,
      el("label", { class: "check", for: "libraryNonMeasured" }, this.filter, "只看非實測"),
      this.buildTree(),
      this.detail,
    );
    this.renderSummary();
  }

  // Built once: domain > class > variant. The tables are not built until a variant is selected.
  buildTree() {
    const { data } = this;
    const tree = el("div", { class: "lib-tree" });
    for (const domain of DOMAINS) {
      const classes = (data.classes ?? []).filter(cls => cls.domain === domain);
      if (!classes.length) continue;
      const group = el("details", { class: "lib-domain", open: true, dataset: { domain } }, el("summary", { text: DOMAIN_LABEL[domain] ?? domain }));
      for (const cls of classes) {
        const variants = (data.variants ?? []).filter(variant => variant.class === cls.id);
        const box = el("details", { class: "lib-class", dataset: { class: cls.id } },
          el("summary", { text: `${cls.label}（${variants.length}）`, onclick: () => this.select(cls.defaultVariant) }));
        const list = el("div", { class: "lib-variants" });
        for (const variant of variants) {
          const button = el("button", { type: "button", class: "lib-variant", dataset: { variant: variant.id }, "aria-pressed": "false",
            text: variant.label, onclick: () => this.select(variant.id) });
          this.variantButtons.set(variant.id, button);
          list.append(button);
        }
        box.append(list);
        group.append(box);
      }
      tree.append(group);
    }
    return tree;
  }

  renderSummary() {
    const counts = statusCounts(this.library, this.data);
    const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
    this.summary.textContent = `物理層 ${total} 筆：${STATUSES.map(status => `${STATUS_LABEL[status]} ${counts[status]}`).join("・")}`;
  }

  select(variantId) {
    const variant = (this.data.variants ?? []).find(item => item.id === variantId);
    if (!variant) return;
    this.selected = variantId;
    for (const [id, button] of this.variantButtons) button.setAttribute("aria-pressed", String(id === variantId));
    const cls = (this.data.classes ?? []).find(item => item.id === variant.class);
    this.rowNodes = [];
    // replaceChildren would insert the text "null" for a null child, so the optional parts are filtered out.
    this.detail.replaceChildren(...[
      el("h3", {}, variant.label, el("small", { class: "mono", text: variant.id })),
      variant.note ? el("details", { class: "lib-note" }, el("summary", { text: "型號說明" }), el("p", { text: variant.note })) : null,
      this.compositionNode(variantId),
      this.hintNode(variantId),
      this.tableNode(variantId),
      el("h3", {}, `${cls?.label ?? variant.class} 的模型定義`),
      ...classModels(this.data, variant.class).map(model => this.modelCard(model)),
    ].filter(Boolean));
    this.applyFilter();
  }

  compositionNode(variantId) {
    const shares = compositionShares(this.data, variantId);
    if (!shares.length) return null;
    const hostLabel = host => (this.data.classes ?? []).find(cls => cls.id === host)?.label ?? host;
    return el("ul", { class: "lib-composition" }, shares.map(share => el("li", {},
      `車流占比${share.host ? `（${hostLabel(share.host)}上）` : ""} ${(share.value * 100).toFixed(1)}% `, tag(share.status))));
  }

  // Behaviour rows (sandbox.*, corridor.*) sit in the same table; the sandbox does not read them yet.
  hintNode(variantId) {
    if (!variantRows(this.data, variantId).some(row => row.key.startsWith("sandbox."))) return null;
    return el("p", { class: "hint", text: "沙盒的駕駛常數（sandbox.*）目前仍取自類別的舊表，型號的行為層尚未接線，這裡的值不影響沙盒。" });
  }

  tableNode(variantId) {
    const body = el("tbody");
    for (const row of variantRows(this.data, variantId)) {
      const tr = el("tr", { class: `lib-row${row.status === "unavailable" ? " lib-missing" : ""}`, dataset: { key: row.key, status: row.status } },
        el("td", { class: "lib-item" },
          el("div", { class: "lib-label", text: row.label }),
          el("div", { class: "lib-key mono", text: row.key }),
          row.source ? this.sourceNode(row.source) : null,
          row.fallbackFrom ? el("div", { class: "lib-fallback", text: `沿用類別預設（${row.fallbackFrom}）` }) : null,
          row.note ? el("details", { class: "lib-note" }, el("summary", { text: "說明" }), el("p", { text: row.note })) : null),
        el("td", { class: "lib-value mono", text: row.value === null ? "—" : `${formatValue(row.value)}${row.unit ? ` ${row.unit}` : ""}` }),
        el("td", { class: "lib-status" }, tag(row.status)));
      this.rowNodes.push({ tr, status: row.status });
      body.append(tr);
    }
    return el("table", { class: "lib-table" },
      el("thead", {}, el("tr", {}, el("th", { text: "項目與出處" }), el("th", { text: "值" }), el("th", { text: "狀態" }))), body);
  }

  sourceNode(sourceId) {
    const source = sourceLink(this.data, sourceId);
    if (source.href) {
      return el("div", { class: "lib-source" },
        el("a", { href: source.href, target: "_blank", rel: "noopener", text: source.title, title: source.id }));
    }
    // A repo document (a path) or an unlinkable value shows as text.
    return el("div", { class: "lib-source", title: source.id }, source.title, source.path ? el("code", { text: ` ${source.path}` }) : null);
  }

  modelCard(model) {
    const planned = model.status !== "implemented";
    const list = items => (items.length ? el("ul", {}, items.map(item => el("li", { text: item }))) : el("p", { class: "hint", text: "（無）" }));
    return el("details", { class: `lib-model${planned ? " planned" : ""}`, dataset: { model: model.model } },
      el("summary", {},
        el("span", { class: "lib-role", text: ROLE_LABEL[model.role] ?? model.role }), " ",
        el("strong", { text: model.label }), " ",
        el("span", { class: `lib-model-status ${planned ? "planned" : "implemented"}`, text: MODEL_STATUS_LABEL[model.status] ?? model.status }), " ",
        el("span", { class: "lib-fidelity", text: FIDELITY_LABEL[model.fidelity] ?? model.fidelity })),
      el("p", { text: model.summary }),
      el("h4", { text: "方程式" }), el("pre", { class: "lib-equations", text: model.equations }),
      el("h4", { text: "假設" }), list(model.assumptions),
      el("h4", { text: "適用範圍" }), list(model.validity),
      el("h4", { text: "參考出處" }),
      el("ul", {}, model.references.map(id => el("li", {}, this.sourceNode(id)))));
  }

  applyFilter() {
    for (const { tr, status } of this.rowNodes) tr.hidden = this.onlyNonMeasured && status === "measured";
  }
}
