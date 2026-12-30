import { el } from "./forms.js";
import { installLink } from "./static-site.js";

const PAGE_SIZE = 12;
const SANDBOX_TOPICS = {
  junction: "Roads and signals",
  narrow: "Roads and signals",
  obstacle: "Road incidents",
  crash: "Crashes and damage",
};
const INCIDENT_TOPICS = new Set(["碰撞與損壞", "碰撞物理基準", "道路事件", "Crashes and damage", "Collision benchmarks", "Road incidents"]);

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
      group: SANDBOX_TOPICS[scenario.id] ?? "Sandbox", sandbox: scenario }));
    this.core = [];
    this.onSandbox = onSandbox;
    this.onCustomizeSandbox = onCustomizeSandbox;
    this.onCore = onCore;
    this.onCoreRun = onCoreRun ?? onCore;
    this.coreNotice = null;
    this.limit = PAGE_SIZE;
    this.search = el("input", { type: "search", "aria-label": "Search scenarios", placeholder: "Search scenarios, roads or incidents", autocomplete: "off" });
    this.topic = el("select", { "aria-label": "Categories" });
    this.site = el("button", { type: "button", class: "library-site", text: "Custom location", onclick: () => onSite() });
    this.site.hidden = true;
    this.siteCrash = el("button", { type: "button", text: "Set up a rear-end impact at a custom location", hidden: true, onclick: () => onSite("crash") });
    this.incidents = el("button", { type: "button", text: "Incidents and response", "aria-pressed": "false", onclick: () => {
      this.topic.value = this.topic.value === "incident" ? "" : "incident";
      this.search.value = "";
      reset();
    } });
    this.results = el("div", { class: "card-list" });
    this.more = el("button", { type: "button", class: "wide", text: "Show more", onclick: () => {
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
      el("strong", { text: "Start the local server to run C++ scenarios." }),
      el("span", { text: staticSite
        ? "Live JavaScript sandbox and recorded C++ runs. "
        : "Only local files are available." }),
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
    this.topic.replaceChildren(el("option", { value: "", text: "All categories" }), el("option", { value: "sandbox", text: "Sandbox" }),
      el("option", { value: "incident", text: "Incidents and response" }),
      ...groups.map(group => el("option", { value: group, text: group })));
    if (lastTopic === "sandbox" || lastTopic === "incident" || groups.includes(lastTopic)) this.topic.value = lastTopic;
    this.render();
  }

  // The atlas's entries, in the order the library lists them (sandbox scenes first).
  items() { return [...this.sandboxes, ...this.core]; }

  // Open one entry exactly as its card does ("Configure" when configure is set). Returns false for an unknown id.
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
      const presentation = item.sandbox ? (this.staticSite ? "JavaScript sandbox" : "Sandbox (local C++)")
        : recording ? `C++ replay · ${item.group}` : `Core · ${item.group}`;
      const start = () => item.sandbox ? this.onSandbox(item.sandbox) : this.onCoreRun(item.id);
      const configure = () => item.sandbox ? this.onCustomizeSandbox(item.sandbox) : this.onCore(item.id);
      const card = el("button", { type: "button", class: `card${item.id === this.selected ? " active" : ""}`, dataset: { id: item.id },
        "aria-current": String(item.id === this.selected),
        title: item.sandbox ? (this.staticSite ? "Run in your browser" : "Start a local C++ simulation") : recording ? "Play this C++ recording" : "Run with default settings",
        onclick: start },
      el("small", { class: "case-kind", text: presentation }), el("strong", { text: item.label }),
      item.description ? el("span", { text: item.description }) : null);
      return el("div", { class: "template-card" }, card, el("div", { class: "template-actions" },
        el("button", { type: "button", class: "primary", text: recording ? "Play" : "Start", title: item.sandbox ? "Start simulation" : recording ? "Play recording" : "Run with default settings",
          "aria-label": `${recording ? "Play" : "Start"}${item.label}`, onclick: start }),
        recording ? el("button", { type: "button", text: "Configure", disabled: true, title: "Recordings use fixed parameters", "aria-label": `${item.label}不能Configure ` })
          : el("button", { type: "button", text: "Configure", title: "Edit settings before starting", "aria-label": `Configure ${item.label}`, onclick: configure })));
    }));
    if (this.coreNotice && (!this.topic.value || this.topic.value === "incident" || this.topic.value === "sandbox")) this.results.prepend(this.coreNotice);
    this.count.textContent = filtered.length ? `Showing ${Math.min(this.limit, filtered.length)} / ${filtered.length} scenarios` : "No matching scenarios.";
    this.more.hidden = filtered.length <= this.limit;
    if (focusFirstNew) this.results.querySelectorAll(".card")[this.limit - PAGE_SIZE]?.focus();
  }
}
