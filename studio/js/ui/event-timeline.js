import { EVENT_COLORS, eventMovementPath, matchesEventSearch, WAIT_LABELS } from "../sources/common.js";
import { el } from "./forms.js";
import { incidentTracker } from "../accident-accounting.js";

const CATEGORIES = { collision: "Collision", swerve: "Avoidance", meeting: "Passing", control: "Control", flow: "Flow", other: "Other" };
const PAGE_SIZE = 60;
const EMPTY = [];
// The line under an event: an accident of more than one contact says how many vehicles and raw contact rows it holds.
export const incidentText = event => (event.incident?.touches > 1
  ? `${event.detail}・Incident · ${event.incident.ids.size} participants, ${event.incident.touches} contact records` : event.detail);
const eventTime = event => Number.isFinite(event.time) ? `${event.time.toFixed(2)} s` : `#${event.tick ?? "—"}`;

// What moment the picture stands at, when it is not the event's own.
export function momentText(event, sampleTime) {
  if (!Number.isFinite(sampleTime) || Math.abs(sampleTime - event.time) <= 1e-6) return "";
  const removes = event.marker === "cleared" || event.raw?.type === "despawn" || event.raw?.type === "exit";
  if (event.raw?.type === "arrival_requested" && sampleTime > event.time) return `Entry delayed. Showing arrival at ${sampleTime.toFixed(2)} s`;
  return removes && sampleTime < event.time ? `Removed at ${event.time.toFixed(2)} s. Showing last frame at ${sampleTime.toFixed(2)} s`
    : `Frame ${sampleTime.toFixed(2)} s`;
}

export class EventTimeline {
  // plain(text): the text with ids put in words (ui/names.js); the ids stay on hover.
  // units(text): its measures in the scene's units; the hover text has them too, only the downloads stay in SI.
  constructor(host, focus, plain = text => text, units = text => text) {
    this.focus = focus;
    this.units = units;
    this.plain = text => units(plain(text));
    this.filter = new Set(["collision", "swerve", "meeting", "control"]);
    this.source = null;
    this.events = EMPTY;
    this.matches = [];
    this.scanned = 0;
    this.filteredOut = this.searchedOut = 0;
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
    this.filteredOut = this.searchedOut = 0;
    this.matches = [];
    this.pageEnd = null;
    this.update(true);
  }

  update(force = false) {
    const events = this.source?.events ?? EMPTY;
    const tracker = incidentTracker(events);
    if (tracker.merges !== this.merges || events !== this.events || events[0] !== this.first || events.length < this.scanned) {
      this.merges = tracker.merges;
      this.events = events;
      this.first = events[0];
      if (this.active && !events.includes(this.active)) this.clearDetails();
      this.scanned = 0;
      this.filteredOut = this.searchedOut = 0;
      this.matches = [];
      this.pageEnd = null;
      force = true;
    }
    if (!force && this.scanned === events.length) return;
    const query = this.search.value.trim();
    for (let i = this.scanned; i < events.length; i++) {
      const event = events[i];
      if (event.incidentRepeat) continue; // one row per accident: the first contact stands for it
      if (!this.filter.has(event.category)) this.filteredOut += 1;
      else if (!this.matching(event, query)) this.searchedOut += 1;
      else this.matches.push(event);
    }
    this.scanned = events.length;
    this.renderPage();
  }

  // By the words the row shows, or by the ids behind them.
  matching(event, query) {
    if (matchesEventSearch(event, query)) return true;
    const words = text => this.plain(text);
    return matchesEventSearch({ ...event, label: `${event.label} ${CATEGORIES[event.category] ?? ""}`, detail: words(event.detail), ids: (event.ids ?? []).map(words), movementIds: (event.movementIds ?? []).map(words) }, query);
  }

  // The captions again: the names they are said with have changed (the first frame of a scene brings its map).
  relabel() {
    for (const [event, node] of this.entries) node.querySelector(".event-caption").textContent = this.plain(incidentText(event));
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
          el("span", { class: "event-caption", title: this.units(incidentText(event) ?? ""), text: this.plain(incidentText(event)) }))));
        this.entries.set(event, node);
      }
      const caption = event.incident && node.querySelector(".event-caption"), text = incidentText(event);
      if (caption && caption.title !== text) { caption.title = text; caption.textContent = this.plain(text); } // an accident grows as later frames arrive
      if (this.list.children[index] !== node) this.list.insertBefore(node, this.list.children[index] ?? null);
    });
    const { filteredOut, searchedOut } = this;
    const hidden = [filteredOut && `Filtered ${filteredOut}`, searchedOut && `Unmatched ${searchedOut}`].filter(Boolean);
    const accidents = incidentTracker(this.source?.events ?? EMPTY).count(); // of the whole list, whatever is filtered
    this.count.textContent = [`Showing ${this.matches.length}`, ...(accidents ? [`Crashes ${accidents}`] : []), ...hidden].join("・");
    this.range.textContent = end ? `${this.matches.length - end + 1}–${this.matches.length - start} of ${this.matches.length}` : "";
    this.empty.hidden = Boolean(end);
    this.empty.textContent = !this.events.length ? "No events yet. Select an event during playback to review it."
      : !searchedOut ? `${filteredOut} events hidden by category.`
        : `No events match (${hidden.join("、")}). Clear filters to try again.`;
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
    let fresh = false;
    if (event !== this.active || scene !== this.detailScene) {
      this.clearDetails();
      this.active = event;
      this.detailScene = scene;
      const actors = (event.ids ?? []).map(id => el("button", {
        type: "button", text: this.plain(id.replace(/^object:/, "")), title: `Locate ${id}`,
        dataset: { actor: id }, onclick: () => this.focus(event, { actorId: id }),
      }));
      const movements = (event.movementIds ?? []).map(id => el("button", {
        type: "button", text: this.plain(id), title: `Locate path ${id}`, disabled: !eventMovementPath(scene, id),
        dataset: { movement: id }, onclick: () => this.focus(event, { movementId: id }),
      }));
      const targetRow = (label, targets) => targets.length ? el("div", { class: "event-targets" },
        el("small", { text: label }), targets) : null;
      this.detailHeading = el("strong", { tabindex: "-1", text: `${eventTime(event)}・${event.label}` });
      this.eventStatus = el("p", { class: "event-status", role: "status" });
      this.detail.replaceChildren(this.detailHeading,
        ...(event.detail ? [el("p", { title: this.units(incidentText(event)), text: this.plain(incidentText(event)) })] : []),
        ...[targetRow("Object", actors), targetRow("Movement", movements)].filter(Boolean), this.eventStatus);
      this.detail.hidden = false;
      fresh = true;
      this.entries.get(event)?.firstElementChild.setAttribute("aria-current", "true");
    }
    for (const button of this.detail.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.actor === (actorId ?? "") ||
        button.dataset.movement === (movementId ?? "")));
    }
    const reason = waitReason ?? event.raw?.wait_reason ?? event.raw?.reason;
    this.eventStatus.textContent = [
      isLive ? "Live" : outsideRecording ? "Outside recording"
        : momentText(event, sampleTime),
      actorId && actorPresent === false ? event.raw?.type === "arrival_requested" ? "Vehicle did not enter" : "No object in this frame" : "",
      reason ? `Reason ${WAIT_LABELS[reason] ?? reason}` : "",
    ].filter(Boolean).join("・");
    this.eventStatus.hidden = !this.eventStatus.textContent;
    if (fresh) this.detail.scrollIntoView?.({ block: "nearest" }); // once it says everything
  }
}
