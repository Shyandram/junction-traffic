import { el } from "./forms.js";
import { installLink } from "./static-site.js";

const PAGE_SIZE = 12;
const SANDBOX_TOPICS = {
  junction: "道路與號誌",
  narrow: "道路與號誌",
  obstacle: "道路事件",
  crash: "碰撞與損壞",
};
const INCIDENT_TOPICS = new Set(["碰撞與損壞", "碰撞物理基準", "道路事件"]);

export function sceneMatches(scene, text, topic) {
  const query = text.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const searchable = [scene.label, scene.description, scene.group, scene.id].join(" ").toLocaleLowerCase();
  const matchesTopic = topic === "incident" ? INCIDENT_TOPICS.has(scene.group) :
    topic === "sandbox" ? Boolean(scene.sandbox) : scene.group === topic;
  return (!topic || matchesTopic) &&
    query.every(term => searchable.includes(term));
}

export class ScenarioLibrary {
  constructor(host, scenarios, { onSandbox, onCustomizeSandbox, onCore, onCoreRun, onSite, staticSite = false }) {
    this.host = host;
    this.staticSite = staticSite;
    this.sandboxes = scenarios.map(scenario => ({ id: scenario.id, label: scenario.label, description: scenario.summary,
      group: SANDBOX_TOPICS[scenario.id] ?? "沙盒", sandbox: scenario }));
    this.core = [];
    this.onSandbox = onSandbox;
    this.onCustomizeSandbox = onCustomizeSandbox;
    this.onCore = onCore;
    this.onCoreRun = onCoreRun ?? onCore;
    this.coreNotice = null;
    this.limit = PAGE_SIZE;
    this.search = el("input", { type: "search", "aria-label": "搜尋案例", placeholder: "搜尋案例、道路或事件", autocomplete: "off" });
    this.topic = el("select", { "aria-label": "案例類別" });
    this.site = el("button", { type: "button", class: "library-site", text: "使用自訂地點", onclick: () => onSite() });
    this.site.hidden = true;
    this.siteCrash = el("button", { type: "button", text: "在自訂地點設定追撞", hidden: true, onclick: () => onSite("crash") });
    this.incidents = el("button", { type: "button", text: "事故與應變", "aria-pressed": "false", onclick: () => {
      this.topic.value = this.topic.value === "incident" ? "" : "incident";
      this.search.value = "";
      reset();
    } });
    this.results = el("div", { class: "card-list" });
    this.more = el("button", { type: "button", class: "wide", text: "顯示更多案例", onclick: () => {
      this.limit += PAGE_SIZE;
      this.render({ focusFirstNew: true });
    } });
    this.count = el("p", { class: "hint", role: "status" });
    const reset = () => {
      this.limit = PAGE_SIZE;
      this.render();
    };
    this.search.addEventListener("input", reset);
    this.topic.addEventListener("change", reset);
    this.host.replaceChildren(el("div", { class: "template-entry" }, this.incidents, this.site, this.siteCrash),
      el("div", { class: "library-tools" }, this.search, this.topic, this.count), this.results, this.more);
    this.setCore([]);
  }

  // No local service (or the static site): explain where the core cases went instead of silently omitting them.
  setCoreUnavailable(staticSite) {
    this.coreNotice = el("div", { class: "library-notice", role: "note" },
      el("strong", { text: "核心案例需要本機服務" }),
      el("span", { text: staticSite
        ? "靜態版提供瀏覽器內的 JavaScript 沙盒（早期引擎）、C++ 核心的預錄重播和本機 JSONL 重播。事故、救援、號誌與實地選址等約 90 個可調參數重跑的核心案例，需在本機執行 Studio。"
        : "目前只能開啟本機 JSONL 重播。沙盒和核心案例都需要本機服務，請啟動 node studio/server.mjs 後重新整理。" }),
      staticSite ? el("span", {}, " ", installLink()) : null);
    this.render();
  }

  setCore(catalog) {
    this.coreNotice = null;
    this.site.hidden = !catalog.some(entry => entry.id === "package-site");
    // Capability launchers which depend on a selected file also remain in the core tools.
    this.core = catalog.filter(entry => entry.kind !== "report" && !["package-site", "live-manifest", "live-resume",
      "stream-corridor-manifest"].includes(entry.id));
    const lastTopic = this.topic.value;
    const groups = [...new Set([...this.sandboxes, ...this.core].map(entry => entry.group))];
    this.topic.replaceChildren(el("option", { value: "", text: "所有類別" }), el("option", { value: "sandbox", text: "沙盒" }),
      el("option", { value: "incident", text: "事故與應變" }),
      ...groups.map(group => el("option", { value: group, text: group })));
    if (lastTopic === "sandbox" || lastTopic === "incident" || groups.includes(lastTopic)) this.topic.value = lastTopic;
    this.render();
  }

  // The atlas's entries, in the order the library lists them (sandbox scenes first).
  items() { return [...this.sandboxes, ...this.core]; }

  // Open one entry exactly as its card does ("先設定" when configure is set). Returns false for an unknown id.
  launch(id, { configure = false } = {}) {
    const item = this.items().find(entry => entry.id === id);
    if (!item) return false;
    if (item.sandbox) (configure ? this.onCustomizeSandbox : this.onSandbox)(item.sandbox);
    else (configure ? this.onCore : this.onCoreRun)(item.id);
    return true;
  }

  highlight(id) {
    this.selected = id;
    for (const card of this.results.querySelectorAll(".card")) {
      const selected = card.dataset.id === id;
      card.classList.toggle("active", selected);
      card.setAttribute("aria-current", String(selected));
    }
  }

  render({ focusFirstNew = false } = {}) {
    this.incidents.setAttribute("aria-pressed", String(this.topic.value === "incident"));
    this.siteCrash.hidden = this.site.hidden || this.topic.value !== "incident";
    const filtered = [...this.sandboxes, ...this.core].filter(item => sceneMatches(item, this.search.value, this.topic.value));
    this.results.replaceChildren(...filtered.slice(0, this.limit).map(item => {
      const recording = item.kind === "recording";
      const presentation = item.sandbox ? (this.staticSite ? "JavaScript 沙盒（早期引擎，即時）" : "沙盒（本機 C++ 核心）")
        : recording ? `C++ 核心預錄 · ${item.group}` : `核心 · ${item.group}`;
      const start = () => item.sandbox ? this.onSandbox(item.sandbox) : this.onCoreRun(item.id);
      const configure = () => item.sandbox ? this.onCustomizeSandbox(item.sandbox) : this.onCore(item.id);
      const card = el("button", { type: "button", class: `card${item.id === this.selected ? " active" : ""}`, dataset: { id: item.id },
        "aria-current": String(item.id === this.selected),
        title: item.sandbox ? (this.staticSite ? "在瀏覽器內立即開始" : "在本機 C++ 核心開始模擬") : recording ? "播放這段 C++ 核心預錄（不能改參數重跑）" : "以預設設定在核心執行，完成後自動開啟重播",
        onclick: start },
      el("small", { class: "case-kind", text: presentation }), el("strong", { text: item.label }),
      item.description ? el("span", { text: item.description }) : null);
      return el("div", { class: "template-card" }, card, el("div", { class: "template-actions" },
        el("button", { type: "button", class: "primary", text: recording ? "播放" : "開始", title: item.sandbox ? "立即開始模擬" : recording ? "播放預錄重播" : "以預設設定在核心執行，完成後自動開啟重播",
          "aria-label": `${recording ? "播放" : "開始"}${item.label}`, onclick: start }),
        recording ? el("button", { type: "button", text: "先設定", disabled: true, title: "預錄重播不能改參數；要改參數重跑，需在本機執行 Studio", "aria-label": `${item.label}不能先設定` })
          : el("button", { type: "button", text: "先設定", title: "先調整參數，再開始", "aria-label": `先設定${item.label}`, onclick: configure })));
    }));
    if (this.coreNotice && (!this.topic.value || this.topic.value === "incident" || this.topic.value === "sandbox")) this.results.prepend(this.coreNotice);
    this.count.textContent = filtered.length ? `顯示 ${Math.min(this.limit, filtered.length)}／${filtered.length} 個案例` : "找不到符合條件的案例。";
    this.more.hidden = filtered.length <= this.limit;
    if (focusFirstNew) this.results.querySelectorAll(".card")[this.limit - PAGE_SIZE]?.focus();
  }
}
