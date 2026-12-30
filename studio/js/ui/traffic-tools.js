// Traffic tools for the sandbox, laid out like a city builder: the buttons live in the toolbar's trays (roads, traffic, events, layers),
// each tool's options open under them, and clickable markers sit on the junctions and roads themselves.
// Every edit goes to the running simulation at once (sandbox/rules.js); nothing needs a restart.
import { COMMON_SETTINGS, SCENARIOS } from "../../sandbox/scenarios.js";
import { BASIS_LABELS, POLICE_DISABLED_TEXT, POLICE_RELEASED, ROLE_LABELS, adjustPatch, batchOrder, directorBands, directorMarkers, laneHeadings, paramRows, placementPatch,
  rejectionText, rejectionsIn, removeAllPatch, removePatch, revertPatch, statusText } from "./director-tools.js";
import { buildForm, el } from "./forms.js";
import { iconSvg } from "./icons.js";

// Tool groups by tray, in the order they are shown: a plain heading over each set of related tools.
const TOOL_GROUPS = {
  roads: [{ title: "Junctions and signals", tools: ["select", "signals", "signs", "restrict", "connect", "timing"] }, { title: "Roads", tools: ["speed", "vehicles"] }],
  traffic: [{ title: "Traffic and weather", tools: ["traffic"] }],
  events: [{ title: "Traffic control", tools: ["direct"] }],
};
const trayOfTool = id => Object.keys(TOOL_GROUPS).find(tray => TOOL_GROUPS[tray].some(group => group.tools.includes(id)));
const REPLAY_NOTE = "Rules are locked during playback.";
const TOOLS = [
  { id: "select", label: "Inspect", hint: "Drag to rotate and scroll to zoom" },
  { id: "signals", label: "Signals", needs: "signalized",
    hint: "Select a signal to toggle it." },
  { id: "signs", label: "Priority signs", needs: "junction",
    hint: "Choose an approach sign to change priority." },
  { id: "restrict", label: "Junction rules", needs: "junction",
    hint: "Select a junction to edit its rules." },
  { id: "connect", label: "Connections", needs: "junction",
    hint: "Select an approach, then choose an outgoing lane." },
  { id: "speed", label: "Speed limits", needs: "lane", hint: "Select a speed limit on the road." },
  { id: "vehicles", label: "Vehicle access", needs: "lane", hint: "Select a vehicle type on the road." },
  { id: "timing", label: "Timing", needs: "signalized",
    hint: "Select a junction to edit signal timing." },
  { id: "direct", label: "Traffic control", needs: "road",
    hint: "Choose an obstruction for traffic control." },
  { id: "traffic", label: "Traffic and weather", hint: "Adjust demand, vehicle mix, pedestrians, weather and time without restarting." },
];
const INFO_VIEWS = [
  { id: "congestion", label: "Congestion", hint: "Colour road segments by average speed." },
  { id: "rules", label: "Rule changes", hint: "Blue indicates a custom speed limit." },
];
const SIGN_ORDER = ["none", "priority", "yield", "stop"];
const SIGN_LABELS = { none: "None", priority: "Priority", yield: "Yield", stop: "Stop" };
const TURN_LABELS = { left: "Left", through: "Straight", right: "Right", uturn: "U-turn" };
const TYPE_LABELS = { car: "Car", motorcycle: "Bike", heavy_vehicle: "Truck" };
const TYPE_NAMES = { car: "Cars", motorcycle: "Motorcycles", heavy_vehicle: "Heavy vehicles" };
const SPEEDS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110];
const LIVE_KEYS = ["demandScale", "motorcycleShare", "heavyShare", "pedestrianScale", "weather", "timeOfDay", "windSpeed"];
const MAX_MARKERS = 260;

const lift = (points, z = 0.12) => points.map(point => [point[0], point[1], (point[2] ?? 0) + z]);

export class TrafficTools {
  // mounts: { roads, traffic, events, layers }, one node in each tray for this class to fill.
  constructor(host, { renderer, toast, onOpenSettings = () => {}, say = (id, word) => word, mounts }) {
    this.say = say;   // what a person reads for an id (ui/names.js); the id stays on hover
    this.host = host;
    this.mounts = mounts;
    this.onOpenSettings = onOpenSettings;
    this.renderer = renderer;
    this.toast = toast;
    this.source = null;
    this.info = null;
    this.tool = "select";
    this.view = null;
    this.shown = null; // the tray on screen that holds tools
    this.junctionId = null;
    this.approachLane = null;
    this.markers = [];
    this.bandsCache = null;
    this.overlay = el("div", { class: "tool-overlay" });
    this.popover = el("div", { class: "tool-popover" });
    this.popover.hidden = true;
    this.panel = el("div", { class: "tool-panel" });
    this.panel.hidden = true;
    this.buttons = new Map();
    this.infoButtons = new Map();
    this.bars = {};
    this.notes = {};
    this.replayNote = REPLAY_NOTE; // the static site has no 「找場景」 to point at
    this.unavailable = {};
    this.confirms = [];
    for (const [tray, groups] of Object.entries(TOOL_GROUPS)) {
      this.bars[tray] = el("div", { class: "tool-bar", dataset: { tools: tray } }, groups.map(group => el("div", { class: "tool-group" }, el("h5", { text: group.title }),
        el("div", { class: "tool-buttons" }, group.tools.map(id => this.toolButton(id))))));
      // Shown instead of working tools when the source cannot edit rules while running (the core sandbox).
      this.unavailable[tray] = el("div", { class: "tool-unavailable", role: "note", hidden: true },
        el("p", { text: "Only the available settings can be changed here." }),
        el("button", { type: "button", class: "tool small", text: "Open Settings", onclick: () => this.onOpenSettings() }));
      this.notes[tray] = el("p", { class: "toolbar-note hint" });
      mounts[tray].append(this.notes[tray], this.unavailable[tray], this.bars[tray]);
    }
    // The two destructive actions ask inside the page first (a native confirm() would block the render loop and the test browser).
    this.bars.traffic.append(this.confirmed("Clear traffic", "Remove moving vehicles, wrecks and pedestrians. Parked obstacles remain.",
      "Remove vehicles and pedestrians?", () => this.clearTraffic()));
    this.bars.roads.append(this.confirmed("Reset rules", "Restore original traffic rules",
      "Restore all default traffic rules?", () => this.resetRules(), "danger"));
    this.legend = el("div", { class: "info-legend", hidden: true });
    mounts.layers.append(el("div", { class: "tool-bar", dataset: { tools: "layers" } }, el("div", { class: "tool-group" }, el("h5", { text: "Overlays" }),
      el("div", { class: "tool-buttons tool-buttons-wide" }, INFO_VIEWS.map(view => {
        const button = el("button", { class: "tool small", title: view.hint, onclick: () => this.setView(this.view === view.id ? null : view.id) },
          el("span", { text: view.label }));
        this.infoButtons.set(view.id, button);
        return button;
      })))), this.legend);
    host.append(this.overlay, this.popover);
    host.addEventListener("pointerdown", event => {
      if (!this.popover.hidden && !this.popover.contains(event.target) && !event.target.closest?.(".tool-marker")) {
        this.popover.hidden = true;
        this.popoverDirector = null;
      }
    });
    this.setSource(null);
  }

  toolButton(id) {
    const tool = TOOLS.find(item => item.id === id);
    const icon = el("i", { "aria-hidden": "true" });
    icon.innerHTML = iconSvg(id);
    const button = el("button", { class: "tool", title: tool.hint, "aria-pressed": "false",
      onclick: () => this.setTool(this.tool === tool.id ? "select" : tool.id) }, icon, el("span", { text: tool.label }));
    this.buttons.set(id, button);
    return button;
  }

  confirmed(label, title, question, action, extra = "") {
    const button = el("button", { type: "button", class: `tool small ${extra}`, title, onclick: () => this.askConfirm(box, button, question, label, action) },
      el("span", { text: label }));
    const box = el("div", { class: "tool-confirm", role: "alertdialog", "aria-label": "Confirm", hidden: true });
    this.confirms.push({ box, button });
    return el("div", { class: "tool-group tool-reset" }, button, box);
  }

  // Called by the shell with the tab on screen: a tool stays active only while its tray shows it.
  showTray(tab) {
    this.shown = tab === "display" ? "layers" : TOOL_GROUPS[tab] ? tab : null;
    if (this.tool !== "select" && trayOfTool(this.tool) !== this.shown) this.setTool("select");
    if (this.shown === "traffic" && this.source && this.info && this.tool !== "traffic") this.setTool("traffic");
  }

  // --- source and state ----------------------------------------------------------------------------

  setSource(source) {
    if (this.source && this.source.onRules) this.source.onRules = null;
    this.source = source?.kind === "sandbox" ? source : null;
    this.info = this.source?.rulesInfo ?? null;
    this.pendingDirectors = null;
    this.popoverDirector = null;
    this.headings = null;
    this.junctionId = null;
    this.approachLane = null;
    this.syncTools();
    if (this.tool !== "select" && this.buttons.get(this.tool)?.disabled) this.setTool("select");
    for (const note of Object.values(this.notes)) {
      note.hidden = !!this.source;
      note.textContent = source ? this.replayNote : "Choose a scenario first.";
    }
    this.cancelConfirm();
    this.syncCapability();
    if (this.source) {
      this.source.onRules = info => {
        // A description pushed before the patch was applied (an obstruction change) is not its answer: wait for
        // the version the patch produced.
        const pending = this.pendingDirectors && info.version > (this.pendingDirectors.before?.version ?? -1) ? this.pendingDirectors : null;
        if (pending) this.pendingDirectors = null;
        this.info = info;
        this.headings = null;
        this.syncCapability();
        this.refresh();
        if (this.shown === "traffic" && this.tool !== "traffic") this.setTool("traffic");
        if (pending) this.checkRejected(pending, info);
      };
    }
    this.setView(null);
    this.setTool("select");
    this.showTray(this.shown === "layers" ? "display" : this.shown);
  }

  // A source with no rules description (the core sandbox) cannot edit anything while it runs: every tool but 檢視 is greyed out and
  // says so, instead of looking clickable and failing. (The toast in setTool stays as a fallback.)
  // The tools the C++ core cannot honour at a tick boundary (v0.8, source.disabledTools: tool id -> reason in words) are greyed with the
  // reason as their hint; a core session without live controls (an old package) greys everything but 檢視 (syncCapability).
  syncTools() {
    const reasons = this.source?.engine === "core" ? this.source.disabledTools ?? {} : {};
    for (const [id, button] of this.buttons) {
      const tool = TOOLS.find(item => item.id === id);
      button.title = reasons[id] ? `Unavailable · ${reasons[id]}` : tool.hint;
    }
  }

  syncCapability() {
    const capable = Boolean(this.info) || !this.source;
    const core = this.source?.engine === "core";
    const reasons = core ? this.source.disabledTools ?? {} : {};
    this.syncTools();
    for (const [id, button] of this.buttons) {
      const off = id !== "select" && !capable || Boolean(reasons[id]) || (id === "direct" && core);
      button.disabled = off;
      button.setAttribute("aria-disabled", String(off));
    }
    for (const [id, button] of this.infoButtons) {
      const off = !capable || (core && id === "congestion");
      button.disabled = off;
      button.setAttribute("aria-disabled", String(off));
      if (core && id === "congestion") button.title = "Lane speeds unavailable in the core sandbox.";
    }
    for (const { button } of this.confirms) {
      button.disabled = !capable;
      button.setAttribute("aria-disabled", String(!capable));
    }
    for (const node of Object.values(this.unavailable)) node.hidden = capable;
    for (const bar of Object.values(this.bars)) bar.hidden = !this.source;
    for (const button of this.infoButtons.values()) if (!this.source) button.disabled = true;
  }

  askConfirm(box, button, message, label, action) {
    this.cancelConfirm();
    const done = () => this.cancelConfirm();
    const confirm = el("button", { type: "button", class: "tool small danger", text: label, onclick: () => { done(); action(); button.focus(); } });
    box.replaceChildren(el("p", { text: message }), el("div", { class: "tool-confirm-actions" }, confirm,
      el("button", { type: "button", class: "tool small", text: "Cancel", onclick: () => { done(); button.focus(); } })));
    box.hidden = false;
    button.hidden = true;
    confirm.focus();
    this.confirmTimer = setTimeout(done, 10000);
  }

  cancelConfirm() {
    clearTimeout(this.confirmTimer);
    for (const { box, button } of this.confirms) {
      box.hidden = true;
      button.hidden = false;
    }
  }

  get rules() {
    return this.info?.rules ?? { junctions: {}, movements: {}, lanes: {} };
  }

  junction(id = this.junctionId) {
    return this.info?.junctions.find(item => item.id === id) ?? null;
  }

  junctionRule(id) {
    return this.rules.junctions?.[id] ?? {};
  }

  apply(patch, message) {
    if (!this.source) return;
    this.source.applyRules(patch);
    if (message) this.toast(message);
  }

  setTool(id) {
    const tool = TOOLS.find(item => item.id === id) ?? TOOLS[0];
    // The core sandbox sends no rule description, so there is nothing for these tools to edit yet: say so instead of failing silently.
    if (tool.needs && this.source && !this.info) {
      this.toast("Unavailable for this simulation.", true);
      return;
    }
    if (tool.needs && this.info && !this.available(tool.needs)) {
      this.toast(tool.needs === "lane" ? "No editable lanes." : tool.needs === "signalized" ? "No signalised junctions."
        : tool.needs === "road" ? "No roads." : "No junctions.", true);
      return;
    }
    this.tool = tool.id;
    for (const [key, button] of this.buttons) {
      button.classList.toggle("active", key === this.tool);
      button.setAttribute("aria-pressed", String(key === this.tool));
    }
    if (this.tool === "timing" && !this.junction()?.signalized) this.junctionId = this.info?.junctions.find(item => item.signalized)?.id ?? null;
    if (this.tool !== "connect") this.approachLane = null;
    this.popover.hidden = true;
    this.popoverDirector = null;
    this.refresh();
  }

  available(needs) {
    if (needs === "lane" || needs === "road") return (this.info?.lanes.length ?? 0) > 0;
    if (needs === "signalized") return this.info?.junctions.some(item => item.signalized);
    return (this.info?.junctions.length ?? 0) > 0;
  }

  setView(id) {
    this.view = id;
    for (const [key, button] of this.infoButtons) button.classList.toggle("active", key === id);
    this.source?.watchLaneStats?.(id === "congestion");
    this.bandsCache = null;
    this.refresh();
  }

  refresh() {
    this.bandsCache = null;
    this.buildMarkers();
    this.renderPanel();
    this.refreshDirectorPopover();
  }

  clearTraffic() {
    if (!this.source) return;
    this.source.clearTraffic();
    this.toast(this.source.engine === "core" ? "Clear request sent." : "Traffic cleared. Parked obstacles remain.");
  }

  resetRules() {
    if (!this.source) return;
    this.source.replaceRules({});
    this.toast("Original rules restored.");
  }

  // --- markers on the map ----------------------------------------------------------------------------

  buildMarkers() {
    this.overlay.replaceChildren();
    this.markers = [];
    if (!this.info || !this.source) return;
    const add = (point, node, onclick, z = 1.2) => {
      if (this.markers.length >= MAX_MARKERS) return;
      node.classList.add("tool-marker");
      if (onclick) node.addEventListener("click", event => { event.stopPropagation(); onclick(event, node); });
      this.overlay.append(node);
      this.markers.push({ point: [point[0], point[1], (point[2] ?? 0) + z], node });
    };
    const rules = this.rules;
    const tool = this.tool;
    if (tool === "signals" || tool === "restrict" || tool === "timing") {
      for (const junction of this.info.junctions) {
        if (tool !== "restrict" && !junction.signalized) continue;
        const rule = this.junctionRule(junction.id);
        let node;
        if (tool === "signals") {
          const off = rule.signals === "off";
          node = el("button", { class: `junction-badge${off ? " off" : " on"}`, title: `${junction.id} · Signal ${off ? "Off" : "Active"} (toggle)` },
            el("i"), el("span", { text: off ? "Signal off" : "Signal on" }));
          add(junction.center, node, () => this.apply({ junctions: { [junction.id]: { signals: off ? null : "off" } } },
            `${junction.id} signal ${off ? "Restored" : "Disabled · obey signs"}`), 3);
        } else {
          const count = tool === "restrict"
            ? ["blockBox", "turnOnRed", "pedestrians"].filter(key => rule[key] !== undefined).length : rule.timing ? 1 : 0;
          node = el("button", { class: `junction-badge${junction.id === this.junctionId ? " selected" : ""}${count ? " custom" : ""}`,
            title: `${junction.id} (edit)` }, el("span", { text: `${tool === "timing" ? "Phases" : "Rules"}${count ? " ✱" : ""}` }));
          add(junction.center, node, () => { this.junctionId = junction.id; this.refresh(); }, 3);
        }
      }
    }
    if (tool === "signs") {
      for (const junction of this.info.junctions) {
        const lit = junction.signalized && this.junctionRule(junction.id).signals !== "off";
        for (const approach of junction.approaches) {
          const sign = this.junctionRule(junction.id).signs?.[approach.lane_id] ?? "none";
          const back = 4, side = approach.width_m / 2 + 1.4;
          const point = [approach.point[0] - Math.cos(approach.yaw) * back + Math.sin(approach.yaw) * side,
            approach.point[1] - Math.sin(approach.yaw) * back - Math.cos(approach.yaw) * side, approach.point[2] ?? 0];
          const node = el("button", { class: `sign sign-${sign}${lit ? " muted" : ""}`,
            title: `${approach.lane_id}：${SIGN_LABELS[sign]}${lit ? " (inactive while signals operate)" : ""}` }, el("span", { text: { none: "＋", priority: "", yield: "Yield", stop: "Stop" }[sign] }));
          add(point, node, () => {
            const next = SIGN_ORDER[(SIGN_ORDER.indexOf(sign) + 1) % SIGN_ORDER.length];
            this.apply({ junctions: { [junction.id]: { signs: { [approach.lane_id]: next === "none" ? null : next } } } });
          }, 1.6);
        }
      }
    }
    if (tool === "connect") {
      for (const junction of this.info.junctions) {
        for (const approach of junction.approaches) {
          const selected = approach.lane_id === this.approachLane;
          const removed = approach.movements.filter(movement => rules.movements?.[movement.id] === false).length;
          const node = el("button", { class: `node-dot${selected ? " selected" : ""}${removed ? " custom" : ""}`, title: `${approach.lane_id} · select approach` },
            el("span", { text: approach.movements.map(movement => ({ left: "↰", through: "↑", right: "↱", uturn: "↶" }[movement.turn])).join("") }));
          add(approach.point, node, () => { this.approachLane = selected ? null : approach.lane_id; this.junctionId = junction.id; this.refresh(); }, 0.6);
          if (!selected) continue;
          for (const movement of approach.movements) {
            const allowed = rules.movements?.[movement.id] !== false;
            const target = el("button", { class: `node-dot target${allowed ? "" : " removed"}`,
              title: `${TURN_LABELS[movement.turn]} → ${movement.outgoing_lane_id}：${allowed ? "Connected · select to remove" : "Removed · select to restore"}` },
              el("span", { text: allowed ? TURN_LABELS[movement.turn] : "✕" }));
            add(movement.path.at(-1), target, () => this.toggleMovement(approach, movement), 0.6);
          }
        }
      }
    }
    if (tool === "direct") {
      for (const marker of directorMarkers(this.info)) {
        if (marker.kind === "director") {
          const row = marker.director;
          const node = el("button", { class: `director-badge ${row.role}${row.origin === "auto" ? " auto" : ""}${row.id === this.popoverDirector ? " selected" : ""}`,
            title: `${marker.label} ${row.id} (edit or withdraw)` }, el("i", { text: "⚑" }), el("span", { text: marker.label }));
          add(marker.point, node, (event, target) => this.directorPopover(row.id, target), 2.2);
        } else {
          const police = marker.kind === "add-police";
          const node = el("button", { class: `director-add${police ? " police" : ""}`,
            title: police ? `${marker.id} · assign officer` : `${marker.id} · assign flagger` }, el("span", { text: marker.label }));
          add(marker.point, node, () => this.placeDirector(marker), police ? 3 : 1.8);
        }
      }
    }
    if (tool === "speed" || tool === "vehicles") {
      for (const lane of this.info.lanes) {
        if (lane.length_m < 8) continue;
        const rule = rules.lanes?.[lane.id] ?? {};
        let node;
        if (tool === "speed") {
          const mps = Number.isFinite(rule.speed_mps) ? rule.speed_mps : lane.speed_limit_mps;
          node = el("button", { class: `speed-sign${Number.isFinite(rule.speed_mps) ? " custom" : ""}`, title: `${lane.id}：speed limit ${mps ? Math.round(mps * 3.6) : "—"} km/h` },
            el("span", { text: mps ? String(Math.round(mps * 3.6)) : "—" }));
          add(lane.point, node, (event, marker) => this.speedPopover(lane, marker), 1.4);
        } else {
          const types = rule.types ?? ["car", "motorcycle", "heavy_vehicle"];
          node = el("button", { class: `type-sign${rule.types ? " custom" : ""}`, title: `${lane.id}：${types.map(type => TYPE_NAMES[type]).join("、") || "No access"}` },
            Object.entries(TYPE_LABELS).map(([type, label]) => el("span", { class: types.includes(type) ? "" : "no", text: label })));
          add(lane.point, node, (event, marker) => this.typePopover(lane, marker), 1.4);
        }
      }
    }
  }

  toggleMovement(approach, movement) {
    const allowed = this.rules.movements?.[movement.id] !== false;
    const remaining = approach.movements.filter(item => item.id !== movement.id && this.rules.movements?.[item.id] !== false).length;
    if (allowed && remaining === 0) {
      this.toast("Keep at least one connection.", true);
    }
    this.apply({ movements: { [movement.id]: allowed ? false : null } },
      `${approach.lane_id} ${TURN_LABELS[movement.turn]}${allowed ? "Removed" : "Restored"}`);
  }

  openPopover(marker, content, className = "") {
    this.popover.className = `tool-popover${className ? ` ${className}` : ""}`;
    this.popover.replaceChildren(...content);
    this.popover.hidden = false;
    const box = marker.getBoundingClientRect();
    const host = this.host.getBoundingClientRect();
    this.popover.style.left = `${Math.min(host.width - this.popover.offsetWidth - 10, Math.max(8, box.left - host.left - 80))}px`;
    this.popover.style.top = `${Math.max(8, box.top - host.top - this.popover.offsetHeight - 10)}px`;
  }

  speedPopover(lane, marker) {
    const rule = this.rules.lanes?.[lane.id] ?? {};
    const current = Number.isFinite(rule.speed_mps) ? Math.round(rule.speed_mps * 3.6) : null;
    const set = value => {
      this.apply({ lanes: { [lane.id]: { speed_mps: value === null ? null : value / 3.6 } } },
        `${lane.id} speed limit${value === null ? "Reset" : ` ${value} km/h`}`);
      this.popover.hidden = true;
    };
    this.openPopover(marker, [
      el("b", { title: lane.id, text: `${this.say(lane.id, "Lane")} speed limit` }),
      el("div", { class: "speed-grid" }, SPEEDS.map(value => el("button", { class: `speed-sign small${current === value ? " active" : ""}`,
        onclick: () => set(value) }, el("span", { text: String(value) })))),
      el("button", { text: `Default (${lane.speed_limit_mps ? Math.round(lane.speed_limit_mps * 3.6) : "None"})`, class: current === null ? "active" : "", onclick: () => set(null) }),
    ]);
  }

  typePopover(lane, marker) {
    const rule = this.rules.lanes?.[lane.id] ?? {};
    const types = new Set(rule.types ?? ["car", "motorcycle", "heavy_vehicle"]);
    const commit = () => {
      const list = ["car", "motorcycle", "heavy_vehicle"].filter(type => types.has(type));
      this.apply({ lanes: { [lane.id]: { types: list.length === 3 ? null : list } } },
        list.length ? `${lane.id}：${list.map(type => TYPE_NAMES[type]).join("、")} allowed` : `${lane.id}：All vehicles blocked. Trips using this link will be rejected.`);
    };
    const buttons = Object.entries(TYPE_NAMES).map(([type, name]) => {
      const button = el("button", { class: types.has(type) ? "active" : "", text: name });
      button.addEventListener("click", () => {
        if (types.has(type)) types.delete(type); else types.add(type);
        button.classList.toggle("active", types.has(type));
        commit();
      });
      return button;
    });
    this.openPopover(marker, [el("b", { title: lane.id, text: `${this.say(lane.id, "Lane")} allowed types` }), el("div", { class: "row" }, buttons)]);
  }

  // --- options panel above the toolbar -------------------------------------------------------------

  renderPanel() {
    const tool = TOOLS.find(item => item.id === this.tool);
    const view = INFO_VIEWS.find(item => item.id === this.view);
    this.legend.hidden = !(this.source && view);
    if (view) this.legend.replaceChildren(el("b", { text: `Overlay · ${view.label}` }), el("span", { text: view.hint }));
    if (!this.source || this.tool === "select") {
      this.panel.hidden = true;
      return;
    }
    this.mounts[trayOfTool(this.tool)].append(this.panel);
    const body = [];
    const icon = el("i", { "aria-hidden": "true" });
    icon.innerHTML = iconSvg(tool.id);
    body.push(el("h4", {}, icon, tool.label), el("p", { class: "hint", text: tool.hint }));
    if (this.tool === "signs") body.push(this.signLegend());
    if (this.tool === "signals") body.push(this.signalList());
    if (this.tool === "restrict") body.push(this.restrictPanel());
    if (this.tool === "connect") body.push(this.connectPanel());
    if (this.tool === "timing") body.push(this.timingPanel());
    if (this.tool === "traffic") body.push(this.trafficPanel());
    if (this.tool === "direct") body.push(this.directorPanel());
    if (this.tool === "speed" || this.tool === "vehicles") {
      const key = this.tool === "speed" ? "speed_mps" : "types";
      const custom = Object.entries(this.rules.lanes ?? {}).filter(([, rule]) => rule[key] !== undefined).map(([id]) => id);
      body.push(el("p", { class: "hint", text: custom.length ? `Custom · ${custom.join("、")}` : "No custom rules." }));
      if (custom.length) {
        body.push(el("button", { text: "Reset all", onclick: () => this.apply({ lanes: Object.fromEntries(custom.map(id => [id, { [key]: null }])) }) }));
      }
    }
    this.panel.replaceChildren(...body);
    this.panel.hidden = false;
  }

  signLegend() {
    return el("div", { class: "legend" }, SIGN_ORDER.map(sign => el("span", {}, el("i", { class: `sign sign-${sign} tiny` }), SIGN_LABELS[sign])),
      el("p", { class: "hint", text: "Stop signs require a full stop. Yield signs give priority to other traffic." }));
  }

  signalList() {
    return el("div", { class: "list" }, this.info.junctions.filter(item => item.signalized).map(junction => {
      const off = this.junctionRule(junction.id).signals === "off";
      return el("div", { class: "row" }, el("span", { title: junction.id, text: this.say(junction.id, "Junction") }),
        el("button", { class: off ? "" : "active", text: off ? "Off" : "Active",
          onclick: () => this.apply({ junctions: { [junction.id]: { signals: off ? null : "off" } } }) }));
    }));
  }

  restrictPanel() {
    const junction = this.junction();
    if (!junction) return el("p", { class: "hint", text: "Select a junction on the map." });
    const rule = this.junctionRule(junction.id);
    const toggle = (key, label, on, patchOn, detail) => {
      const input = el("input", { type: "checkbox" });
      input.checked = on;
      input.addEventListener("change", () => this.apply({ junctions: { [junction.id]: { [key]: patchOn(input.checked) } } }));
      return el("label", { class: "check", title: detail }, input, label);
    };
    return el("div", { class: "list" },
      el("b", { title: junction.id, text: this.say(junction.id, "Junction") }),
      toggle("blockBox", "Block entry when the junction is obstructed", rule.blockBox !== false, checked => (checked ? null : false),
        "Disabling this permits vehicles to enter a blocked junction."),
      junction.signalized ? toggle("turnOnRed", "Right turn after stopping on red", rule.turnOnRed === true, checked => (checked ? true : null)) : null,
      junction.crosswalks.length ? toggle("pedestrians", `Allow pedestrians (${junction.crosswalks.length} crossings)`, rule.pedestrians !== false, checked => (checked ? null : false)) : null);
  }

  connectPanel() {
    const junction = this.junction();
    const approach = junction?.approaches.find(item => item.lane_id === this.approachLane);
    if (!approach) {
      const removed = Object.entries(this.rules.movements ?? {}).filter(([, value]) => value === false).map(([id]) => id);
      return el("div", {}, el("p", { class: "hint", text: removed.length ? `Removed · ${removed.join("、")}` : "Select an approach on the map." }),
        removed.length ? el("button", { text: "Restore connections", onclick: () => this.apply({ movements: Object.fromEntries(removed.map(id => [id, null])) }) }) : null);
    }
    return el("div", { class: "list" }, el("b", { title: approach.lane_id, text: `${this.say(approach.lane_id, "Approach")} turns` }), approach.movements.map(movement => {
      const allowed = this.rules.movements?.[movement.id] !== false;
      return el("div", { class: "row" }, el("span", { title: movement.outgoing_lane_id, text: `${TURN_LABELS[movement.turn]} → ${this.say(movement.outgoing_lane_id, "Exit lane")}` }),
        el("button", { class: allowed ? "active" : "danger", text: allowed ? "Connected" : "Removed", onclick: () => this.toggleMovement(approach, movement) }));
    }));
  }

  timingPanel() {
    const junction = this.junction();
    if (!junction?.signalized) return el("p", { class: "hint", text: "Choose a junction to edit its phases." });
    const rule = this.junctionRule(junction.id);
    const draft = this.timingDraft?.junction === junction.id ? this.timingDraft
      : (this.timingDraft = { junction: junction.id, ...structuredClone(rule.timing ?? junction.baseTiming ?? { steps: [], yellow: 3, allRed: 2 }) });
    const groups = [...junction.vehicleGroups, ...junction.walkGroups];
    const walk = new Set(junction.walkGroups);
    const host = el("div", { class: "timing" });
    const cycleOf = () => draft.steps.reduce((sum, step) => sum + step.green + draft.yellow + draft.allRed, 0);
    const render = () => {
      const cycle = cycleOf();
      const title = el("b", { title: junction.id, text: `${this.say(junction.id, "Junction")} · Cycle ${cycle} s` });
      host.replaceChildren(
        el("div", { class: "row" }, title, rule.timing ? el("small", { class: "custom-tag", text: "Custom" }) : null),
        ...draft.steps.map((step, index) => el("div", { class: "step" },
          el("div", { class: "row" }, el("span", { text: `Phase ${index + 1}` }),
            el("input", { type: "range", min: 4, max: 90, step: 1, value: step.green, oninput: event => {
              step.green = Number(event.target.value);
              event.target.nextElementSibling.textContent = `${step.green} s`;
              title.textContent = `${this.say(junction.id, "Junction")} · Cycle ${cycleOf()} s`;
            } }),
            el("output", { text: `${step.green} s` }),
            el("button", { text: "↑", title: "Move up", disabled: index === 0, onclick: () => { draft.steps.splice(index - 1, 0, draft.steps.splice(index, 1)[0]); render(); } }),
            el("button", { text: "✕", title: "Delete phase", disabled: draft.steps.length <= 1, onclick: () => { draft.steps.splice(index, 1); render(); } })),
          el("div", { class: "chips" }, groups.map(id => el("button", { class: step.groups.includes(id) ? "active" : "", title: id, text: `${walk.has(id) ? "Pedestrian " : ""}${this.say(id, `Signal ${groups.indexOf(id) + 1}`)}`,
            onclick: () => {
              if (step.groups.includes(id)) step.groups = step.groups.filter(item => item !== id); else step.groups.push(id);
              render();
            } }))))),
        el("div", { class: "row" },
          el("button", { text: "+ Phase", onclick: () => { draft.steps.push({ groups: [], green: 15 }); render(); } }),
          el("label", {}, "Amber ", el("input", { type: "number", min: 2, max: 6, step: 1, value: draft.yellow, onchange: event => { draft.yellow = Number(event.target.value); render(); } })),
          el("label", {}, "All red ", el("input", { type: "number", min: 0, max: 6, step: 1, value: draft.allRed, onchange: event => { draft.allRed = Number(event.target.value); render(); } }))),
        el("div", { class: "row" },
          el("button", { class: "primary", text: "Apply", onclick: () => {
            const conflicting = this.conflictingStep(junction, draft);
            if (conflicting) return this.toast(conflicting, true);
            const { junction: id, ...timing } = draft;
            this.apply({ junctions: { [id]: { timing: structuredClone(timing) } } }, `${id} timing applied (cycle ${cycleOf()} s)`);
          } }),
          el("button", { text: "Restore", onclick: () => {
            this.timingDraft = null;
            this.apply({ junctions: { [junction.id]: { timing: null } } }, `${junction.id} timing restored`);
          } })),
      );
    };
    render();
    return host;
  }

  // A step that gives green to two vehicle groups whose movements cross is allowed (the engine still makes
  // them yield), but a group never served at all is reported.
  conflictingStep(junction, draft) {
    if (!draft.steps.length) return "Keep at least one phase.";
    const served = new Set(draft.steps.flatMap(step => step.groups));
    const missing = junction.vehicleGroups.filter(id => !served.has(id));
    if (missing.length) return `Groups ${missing.join("、")} have no green phase. Vehicles will wait indefinitely.`;
    return null;
  }

  trafficPanel() {
    const host = el("div", { class: "live-form" });
    const core = this.source.engine === "core";
    const scenario = SCENARIOS.find(item => item.id === this.source.scenarioId);
    const keys = core ? this.source.liveKeys : LIVE_KEYS;
    const fields = [...COMMON_SETTINGS, ...(core ? scenario?.settings ?? [] : [])].filter(field => keys.includes(field.key));
    const values = this.source.settings ?? {};
    buildForm(host, fields, values, {
      onChange: (key, value) => {
        clearTimeout(this.liveTimer);
        this.liveTimer = setTimeout(() => this.source?.setLive({ [key]: value }), key === "weather" ? 0 : 200);
      },
    });
    host.append(el("p", { class: "hint", text: core
      ? "Changes take effect after the computed interval."
      : "Weather transitions take 60 seconds. Rain and snow accumulate over time. Change physics and scenario parameters in Settings." }));
    return host;
  }

  // --- per-frame update ------------------------------------------------------------------------------

  // Positions the map markers and returns the bands for the renderer (lane colours, connections).
  update(sample) {
    if (!this.source || !this.info) return null;
    for (const marker of this.markers) {
      const point = this.renderer.project(marker.point);
      if (!point || point[0] < -40 || point[1] < -40 || point[0] > this.host.clientWidth + 40 || point[1] > this.host.clientHeight + 40) {
        marker.node.style.display = "none";
        continue;
      }
      marker.node.style.display = "";
      marker.node.style.transform = `translate(${point[0]}px, ${point[1]}px) translate(-50%, -50%)`;
    }
    if (this.tool === "timing" && sample) this.paintTimingState(sample.observation.signals);
    this.observedDirectors = sample?.observation?.directors ?? null;
    if (this.tool === "direct") this.paintDirectorStatus();
    return this.bands();
  }

  paintTimingState(signals) {
    const now = performance.now();
    if (now - (this.paintedAt ?? 0) < 250) return;
    this.paintedAt = now;
    for (const chip of this.panel.querySelectorAll(".timing .chips button")) {
      const id = chip.textContent.replace(/^Pedestrian /, "");
      chip.dataset.state = signals?.[id]?.state ?? "";
    }
  }

  bands() {
    const stats = this.view === "congestion" ? this.source.laneStats : null;
    const showDirectors = (this.tool === "direct" || this.view === "rules") && this.observedDirectors?.length;
    const directing = showDirectors ? JSON.stringify(this.observedDirectors.map(item => [item.id, item.states])) : "";
    const key = `${this.tool}|${this.view}|${this.approachLane}|${this.info.version}|${stats ? JSON.stringify(stats) : ""}|${directing}`;
    if (this.bandsCache?.key === key) return this.bandsCache.bands;
    const bands = [];
    const rules = this.rules;
    const movements = this.info.junctions.flatMap(junction => junction.approaches.flatMap(approach => approach.movements));
    if (this.tool === "connect") {
      for (const junction of this.info.junctions) {
        for (const approach of junction.approaches) {
          const selected = approach.lane_id === this.approachLane;
          for (const movement of approach.movements) {
            const allowed = rules.movements?.[movement.id] !== false;
            if (!selected && allowed && this.approachLane) continue;
            bands.push({ points: lift(movement.path, 0.16), width: selected ? 0.9 : 0.5,
              rgba: allowed ? [0.35, 0.9, 0.55, selected ? 0.85 : 0.45] : [1, 0.35, 0.3, 0.8], dash: allowed ? null : [1.2, 0.8] });
          }
        }
      }
    }
    if (this.view === "congestion") {
      const color = (entry, limit) => {
        if (!entry) return [0.6, 0.62, 0.6, 0.35];
        const ratio = Math.min(1, entry[1] / Math.max(2, limit ?? entry[2] ?? 13.9));
        return ratio > 0.7 ? [0.3, 0.85, 0.45, 0.75] : ratio > 0.35 ? [1, 0.8, 0.25, 0.8] : [1, 0.3, 0.25, 0.85];
      };
      for (const lane of this.info.lanes) bands.push({ points: lift(lane.line), width: Math.min(2.4, lane.width_m * 0.55), rgba: color(stats?.[lane.id], lane.speed_limit_mps) });
      for (const movement of movements) if (stats?.[movement.id]) bands.push({ points: lift(movement.path), width: 1.4, rgba: color(stats[movement.id], 8) });
    }
    if (this.view === "rules") {
      for (const lane of this.info.lanes) {
        const rule = rules.lanes?.[lane.id];
        if (Number.isFinite(rule?.speed_mps)) bands.push({ points: lift(lane.line), width: 1.6, rgba: [0.4, 0.65, 1, 0.65] });
        if (rule?.types) bands.push({ points: lift(lane.line, 0.18), width: 0.7, rgba: [0.75, 0.55, 1, 0.85], dash: [2, 1.2] });
      }
      for (const movement of movements) {
        if (rules.movements?.[movement.id] === false) bands.push({ points: lift(movement.path), width: 0.6, rgba: [1, 0.35, 0.3, 0.85], dash: [1.2, 0.8] });
      }
    }
    if (showDirectors) bands.push(...directorBands(this.info, this.observedDirectors));
    this.bandsCache = { key, bands };
    return bands;
  }

  // --- traffic direction (G19, spec §4.4) --------------------------------------------------------------------

  // A director patch: applied, then checked against the rules description that comes back. An entry the engine
  // rejects is reported (toast) and the patch is undone, so a rejected entry never lingers in the rules where a
  // later edit could bring it to life.
  applyDirectors(patch, message) {
    if (!this.source || !patch) return;
    this.pendingDirectors = { patch, before: this.info, message };
    this.source.applyRules(patch);
  }

  checkRejected({ patch, before, message }, info) {
    const rejected = rejectionsIn(info, patch);
    if (rejected.length) {
      this.toast(rejectionText(rejected[0].reason), true);
      this.source?.applyRules(revertPatch(before, patch));
      if (rejected.some(item => item.id === this.popoverDirector)) this.closeDirectorPopover();
      return;
    }
    if (message) this.toast(message);
  }

  placeDirector(marker) {
    if (marker.rejected) return this.toast(rejectionText(marker.rejected), true);
    const role = marker.kind === "add-police" ? "police" : "flagger";
    const patch = placementPatch(marker, role);
    const id = Object.keys(patch.directors)[0];
    this.applyDirectors(patch, `Deployed ${ROLE_LABELS[role]} ${id}${role === "police" ? ` (${marker.junction_id} overrides signals)` : ""}`);
  }

  directorRow(id) {
    return this.info?.directors?.find(item => item.id === id) ?? null;
  }

  observedOf(id) {
    return this.observedDirectors?.find(item => item.id === id) ?? null;
  }

  directorStatus(row) {
    if (!row) return "";
    if (row.status === "suppressed") return "Withdrawn (automatic)";
    if (row.status === "retired") return "Obstruction cleared.";
    if (row.status === "rejected") return rejectionText(row.reason);
    const observed = this.observedOf(row.id);
    if (!observed) return "Deployed";
    this.headings ??= laneHeadings(this.info);
    const metrics = this.source?.metrics?.directors?.[row.id] ?? null;
    const served = observed.kind === "segment" ? batchOrder(this.source?.events, row.id) : null;
    return statusText(observed, metrics, { names: this.headings, served });
  }

  adjustDirector(row, changes) {
    const patch = adjustPatch(row, changes, this.info);
    const id = Object.entries(patch.directors).find(([, entry]) => !entry?.suppressed)?.[0] ?? row.id;
    if (this.popoverDirector === row.id) this.popoverDirector = id;
    this.applyDirectors(patch, row.origin === "auto" ? `Manual flagger ${id}` : null);
  }

  withdrawDirector(row) {
    if (this.popoverDirector === row.id) this.closeDirectorPopover();
    this.applyDirectors(removePatch(row), `${ROLE_LABELS[row.role] ?? row.role} ${row.id} withdrawn`);
  }

  closeDirectorPopover() {
    this.popoverDirector = null;
    this.popover.hidden = true;
  }

  directorPopover(id, marker) {
    this.popoverDirector = id;
    this.popoverAnchor = marker;
    const content = this.directorPopoverContent(id);
    if (!content) return this.closeDirectorPopover();
    this.openPopover(marker, content, "director-pop");
  }

  // After a rules update the popover follows its director (an adjusted automatic flagger continues under its new
  // user ID); a director that is gone closes it.
  refreshDirectorPopover() {
    if (!this.popoverDirector || this.popover.hidden) return;
    const content = this.directorPopoverContent(this.popoverDirector);
    if (!content) return this.closeDirectorPopover();
    this.popover.replaceChildren(...content);
  }

  directorPopoverContent(id) {
    const row = this.directorRow(id);
    if (!row || row.status !== "active") return null;
    const role = ROLE_LABELS[row.role] ?? row.role;
    const status = el("small", { class: "director-status", dataset: { director: row.id }, text: this.directorStatus(row) });
    const content = [el("div", { class: "row" }, el("b", { title: row.id, text: role }),
      row.origin === "auto" ? el("small", { class: "custom-tag", text: "Automatic" }) : null), status];
    if (row.kind === "segment") {
      // The 員警 role is offered only once police is released (director-tools.js POLICE_RELEASED); until then it
      // shows disabled with the reason, unless this director already has it (a scene saved with one).
      content.push(el("div", { class: "row" }, el("span", { text: "Role" }), ["flagger", "police"].map(value => {
        const closed = value === "police" && !POLICE_RELEASED && row.role !== value;
        return el("button", { class: row.role === value ? "active" : "", text: ROLE_LABELS[value], disabled: closed,
          title: closed ? POLICE_DISABLED_TEXT : undefined,
          onclick: () => { if (!closed && row.role !== value) this.adjustDirector(row, { role: value }); } });
      })));
      const stored = this.info.rules?.directors?.[row.id] ?? {};
      for (const [key, label] of [["entry_shift_m", "Entry offset"], ["exit_shift_m", "Exit offset"]]) {
        const input = el("input", { type: "number", min: -30, max: 30, step: 1, value: stored[key] ?? 0,
          title: "Along the closed lane" });
        input.addEventListener("change", () => {
          const value = Math.max(-30, Math.min(30, Number(input.value) || 0));
          this.adjustDirector(row, { [key]: value });
        });
        content.push(el("label", { class: "row" }, el("span", { text: `${label} (m)` }), input));
      }
    }
    for (const param of paramRows(row, this.info)) {
      const nullable = param.key === "max_platoon";
      const shown = param.value === null ? 0 : param.value;
      const output = el("output", { text: nullable && param.value === null ? "Unlimited" : `${shown}${param.unit}` });
      const input = el("input", { type: "range", min: param.min, max: param.max, step: param.step, value: shown });
      input.addEventListener("input", () => {
        const value = Number(input.value);
        output.textContent = nullable && value === 0 ? "Unlimited" : `${value}${param.unit}`;
      });
      // Applied on release only: a changed entry restarts its director at all_stop (directors.js sync()).
      input.addEventListener("change", () => {
        const value = Number(input.value);
        this.adjustDirector(row, { params: { [param.key]: nullable && value === 0 ? null : value } });
      });
      const basis = el("small", { class: param.basis === "assumed" ? "basis assumed" : "basis", text: BASIS_LABELS[param.basis] ?? param.basis,
        title: param.basis === "assumed" ? "Assumed parameters. No field calibration." : "" });
      content.push(el("div", { class: "director-param" }, el("div", { class: "row" }, el("span", { text: param.label }), basis), el("div", { class: "row" }, input, output)));
    }
    content.push(el("div", { class: "row" },
      el("button", { text: "Restore defaults", onclick: () => this.adjustDirector(row, { params: Object.fromEntries(paramRows(row).map(param => [param.key, null])) }) }),
      el("button", { class: "danger", text: "Withdraw", onclick: () => this.withdrawDirector(row) })));
    return content;
  }

  directorPanel() {
    const rows = this.info?.directors ?? [];
    const host = el("div", { class: "list" });
    if (!rows.length) host.append(el("p", { class: "hint", text: "No active controllers. Select a marker to deploy one." }));
    for (const row of rows) {
      const active = row.status === "active";
      host.append(el("div", { class: `row director-row${active ? "" : " muted"}` },
        el("b", { title: row.id, text: ROLE_LABELS[row.role] ?? row.role }),
        el("span", { class: "director-status", dataset: { director: row.id }, text: this.directorStatus(row) }),
        active ? el("button", { class: "danger", text: "Withdraw", onclick: () => this.withdrawDirector(row) }) : null));
    }
    const removable = Object.keys(removeAllPatch(this.info).directors).length;
    if (removable) host.append(el("button", { class: "danger", text: "Withdraw all", onclick: () => {
      this.closeDirectorPopover();
      this.applyDirectors(removeAllPatch(this.info), "All controllers withdrawn.");
    } }));
    return host;
  }

  // Live status lines in the panel and the popover, a few times a second.
  paintDirectorStatus() {
    const now = performance.now();
    if (now - (this.directorPaintedAt ?? 0) < 250) return;
    this.directorPaintedAt = now;
    for (const node of [...this.panel.querySelectorAll(".director-status"), ...this.popover.querySelectorAll(".director-status")]) {
      const row = this.directorRow(node.dataset.director);
      if (row) node.textContent = this.directorStatus(row);
    }
  }
}
