import { EVENT_COLORS, eventMovementPath, matchesEventSearch, WAIT_LABELS } from "../sources/common.js";
import { el } from "./forms.js";

const CATEGORIES = { collision: "碰撞", swerve: "閃車", meeting: "會車", control: "管制", flow: "流量", other: "其他" };
const PAGE_SIZE = 60;
const EMPTY = [];
const eventTime = event => Number.isFinite(event.time) ? `${event.time.toFixed(2)} s` : `#${event.tick ?? "—"}`;

export class EventTimeline {
  constructor(host, focus) {
    this.focus = focus;
    this.filter = new Set(["collision", "swerve", "meeting", "control"]);
    this.source = null;
    this.events = EMPTY;
    this.matches = [];
    this.scanned = 0;
    this.pageEnd = null;
    this.entries = new Map();
    this.active = null;

    this.search = host.querySelector("#eventSearch");
    this.list = host.querySelector("#eventList");
    this.detail = host.querySelector("#eventDetail");
    this.empty = host.querySelector("#eventEmpty");
    this.count = host.querySelector("#eventCount");
    this.newer = host.querySelector("#eventNewer");
    this.older = host.querySelector("#eventOlder");
    this.range = host.querySelector("#eventRange");
    this.detail.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      const button = this.entries.get(this.active)?.firstElementChild;
      this.clearDetails();
      (button ?? this.search).focus();
    });
    this.filters = new Map(Object.entries(CATEGORIES).map(([key, label]) => [
      key, el("button", { type: "button", onclick: () => {
        if (this.filter.has(key)) this.filter.delete(key);
        else this.filter.add(key);
        this.updateFilters();
        this.rebuild();
      } }, el("i", { style: `background:${EVENT_COLORS[key]}`, "aria-hidden": "true" }), label),
    ]));
    host.querySelector("#eventFilters").replaceChildren(...this.filters.values());
    this.updateFilters();
    this.search.addEventListener("input", () => this.rebuild());
    this.newer.addEventListener("click", () => this.showPage((this.pageEnd ?? this.matches.length) + PAGE_SIZE));
    this.older.addEventListener("click", () => this.showPage((this.pageEnd ?? this.matches.length) - PAGE_SIZE));
  }

  updateFilters() {
    for (const [key, button] of this.filters) {
      const active = this.filter.has(key);
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    }
  }

  setSource(source) {
    this.source = source;
    this.search.value = "";
    this.clearDetails();
    // Native recordings publish lifecycle events as their base timeline.
    if (source.scene?.manifest?.sumo_replay) this.filter.add("flow");
    this.updateFilters();
    this.rebuild();
  }

  rebuild() {
    this.scanned = 0;
    this.matches = [];
    this.pageEnd = null;
    this.update(true);
  }

  update(force = false) {
    const events = this.source?.events ?? EMPTY;
    if (events !== this.events || events[0] !== this.first || events.length < this.scanned) {
      this.events = events;
      this.first = events[0];
      if (this.active && !events.includes(this.active)) this.clearDetails();
      this.scanned = 0;
      this.matches = [];
      this.pageEnd = null;
      force = true;
    }
    if (!force && this.scanned === events.length) return;
    const query = this.search.value.trim();
    for (let i = this.scanned; i < events.length; i++) {
      const event = events[i];
      if (this.filter.has(event.category) && matchesEventSearch(event, query)) this.matches.push(event);
    }
    this.scanned = events.length;
    this.renderPage();
  }

  showPage(end) {
    this.pageEnd = end >= this.matches.length ? null : end;
    this.renderPage();
    this.list.scrollTop = 0;
  }

  renderPage() {
    const end = this.pageEnd ?? this.matches.length;
    const start = Math.max(0, end - PAGE_SIZE);
    const events = this.matches.slice(start, end).reverse();
    const visible = new Set(events);
    for (const [event, node] of this.entries) {
      if (visible.has(event)) continue;
      node.remove();
      this.entries.delete(event);
    }
    events.forEach((event, index) => {
      let node = this.entries.get(event);
      if (!node) {
        node = el("li", {}, el("button", { type: "button", class: "event-row",
          style: `border-inline-start-color:${EVENT_COLORS[event.category]}`, onclick: click => {
            this.focus(event);
            if (click.detail === 0) this.detailHeading?.focus();
          },
          "aria-current": String(event === this.active) },
        el("time", { text: eventTime(event) }),
        el("span", { class: "event-row-copy" }, el("b", { text: event.label }),
          el("span", { class: "event-caption", text: event.detail }))));
        this.entries.set(event, node);
      }
      if (this.list.children[index] !== node) this.list.insertBefore(node, this.list.children[index] ?? null);
    });
    this.count.textContent = `${this.matches.length} / ${this.events.length} 筆`;
    this.range.textContent = end ? `第 ${this.matches.length - end + 1}–${this.matches.length - start} 筆／共 ${this.matches.length} 筆` : "";
    this.empty.hidden = Boolean(end);
    this.empty.textContent = this.events.length ? "沒有符合搜尋與分類的事件。試著清除搜尋字，或點上方的分類開啟更多事件。" : "尚無事件。開始模擬後，碰撞、閃車、會車等事件會列在這裡；點一筆可跳到當時的畫面。";
    this.older.disabled = start === 0;
    this.newer.disabled = end === this.matches.length;
  }

  clearDetails() {
    this.entries.get(this.active)?.firstElementChild.setAttribute("aria-current", "false");
    this.active = null;
    this.detail.hidden = true;
    this.detail.replaceChildren();
  }

  showDetails(event, { scene, sampleTime, actorId, actorPresent, waitReason, movementId, isLive, outsideRecording }) {
    if (event !== this.active || scene !== this.detailScene) {
      this.clearDetails();
      this.active = event;
      this.detailScene = scene;
      const actors = (event.ids ?? []).map(id => el("button", {
        type: "button", text: id.replace(/^object:/, ""), title: `定位物件 ${id}`,
        dataset: { actor: id }, onclick: () => this.focus(event, { actorId: id }),
      }));
      const movements = (event.movementIds ?? []).map(id => el("button", {
        type: "button", text: id, title: `定位動線 ${id}`, disabled: !eventMovementPath(scene, id),
        dataset: { movement: id }, onclick: () => this.focus(event, { movementId: id }),
      }));
      const targetRow = (label, targets) => targets.length ? el("div", { class: "event-targets" },
        el("small", { text: label }), targets) : null;
      this.detailHeading = el("strong", { tabindex: "-1", text: `${eventTime(event)}・${event.label}` });
      this.eventStatus = el("p", { class: "event-status", role: "status" });
      this.detail.replaceChildren(this.detailHeading,
        ...(event.detail ? [el("p", { text: event.detail })] : []),
        ...[targetRow("物件", actors), targetRow("動線", movements)].filter(Boolean), this.eventStatus);
      this.detail.hidden = false;
      this.entries.get(event)?.firstElementChild.setAttribute("aria-current", "true");
    }
    for (const button of this.detail.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.actor === (actorId ?? "") ||
        button.dataset.movement === (movementId ?? "")));
    }
    const reason = waitReason ?? event.raw?.wait_reason ?? event.raw?.reason;
    this.eventStatus.textContent = [
      isLive ? "即時畫面" : outsideRecording ? "錄製範圍外"
        : Number.isFinite(sampleTime) && Math.abs(sampleTime - event.time) > 1e-6 ? `影格 ${sampleTime.toFixed(2)} s` : "",
      actorId && actorPresent === false ? "此影格無該物件" : "",
      reason ? `原因 ${WAIT_LABELS[reason] ?? reason}` : "",
    ].filter(Boolean).join("・");
    this.eventStatus.hidden = !this.eventStatus.textContent;
  }
}
