// The time table under the canvas (design 4.5): one row per event and per ego script row, a bar over the run's time axis. Drag a bar
// to move it, drag its ends to change start or end; with the keyboard, focus a bar and press the left or right arrow (1 s, with Shift
// 0.1 s). Clicking a bar selects the thing it belongs to. All changes go through the history, so undo covers them.
import { resizeTimelineItem, shiftTimelineItem, timelineItems, timelineLayout, TICK_S } from "./builder-events.js";
import { el } from "./forms.js";

const DRAG_PX = 3;

export function createTimeline(host, { history, controller }) {
  const axis = el("div", { class: "bld-axis", "aria-hidden": "true" });
  const rows = el("div", { class: "bld-timeline-rows", role: "list" });
  const empty = el("p", { class: "hint", text: "放入事件或主車腳本後，時間會顯示在這裡，可以拖移。" });
  host.append(el("h3", { class: "bld-timeline-title", text: "時間表" }), axis, rows, empty);
  let shape = "", values = "";

  const selectionOf = item => (item.source === "event" ? { type: "event", id: item.id } : { type: "ego" });
  const trackWidth = bar => bar.closest(".bld-track").getBoundingClientRect().width || 1;

  function startDrag(event, item, bar, mode) {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const duration = history.doc.run.duration_s;
    const live = timelineItems(history.doc).find(row => row.key === item.key) ?? item; // the bar may have moved since it was built
    const start = { x: event.clientX, doc: history.doc, moved: false };
    bar.setPointerCapture?.(event.pointerId);
    const move = e => {
      const dx = e.clientX - start.x;
      if (!start.moved && Math.abs(dx) < DRAG_PX) return;
      start.moved = true;
      const delta = dx / trackWidth(bar) * duration;
      history.execute("移動時間", () => {
        if (mode === "move") return shiftTimelineItem(start.doc, item.key, delta);
        const base = mode === "from" ? live.from_s : (live.until_s ?? duration);
        return resizeTimelineItem(start.doc, item.key, mode, base + delta);
      }, { merge: `timeline:${item.key}` });
    };
    const up = () => {
      bar.removeEventListener("pointermove", move);
      bar.removeEventListener("pointerup", up);
      bar.removeEventListener("pointercancel", up);
      history.seal();
      if (!start.moved) controller.select(selectionOf(item));
    };
    bar.addEventListener("pointermove", move);
    bar.addEventListener("pointerup", up);
    bar.addEventListener("pointercancel", up);
  }

  function build(items, duration) {
    axis.replaceChildren(...[0, 0.25, 0.5, 0.75, 1].map(f => el("span", { class: "bld-tick", style: `left:${f * 100}%`, text: `${Math.round(duration * f * 10) / 10} s` })));
    rows.replaceChildren(...timelineLayout(items, duration).map(item => {
      const bar = el("button", { type: "button", class: `bld-bar bld-bar-${item.kind}${item.open ? " is-open" : ""}`, style: `left:${item.left}%;width:${item.width}%`, dataset: { key: item.key },
        "aria-label": `${item.label}，從 ${item.from_s} 秒${item.until_s === null ? "" : `到 ${item.until_s} 秒`}。左右方向鍵移動，Shift 為 0.1 秒`,
        title: `${item.label}：${item.from_s} s${item.until_s === null ? "" : ` – ${item.until_s} s`}` });
      bar.addEventListener("pointerdown", e => startDrag(e, item, bar, "move"));
      bar.addEventListener("keydown", e => {
        const step = e.shiftKey ? TICK_S : 1;
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault(); e.stopPropagation();
          history.execute("移動時間", d => shiftTimelineItem(d, item.key, e.key === "ArrowLeft" ? -step : step), { merge: `timeline:${item.key}` });
          history.seal();
          host.querySelector(`[data-key="${item.key}"]`)?.focus();
        } else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); controller.select(selectionOf(item)); }
      });
      const track = el("div", { class: "bld-track" }, bar);
      if (item.until_s !== null || item.kind !== "pedestrian") {
        for (const edge of ["from", "until"]) {
          const handle = el("span", { class: `bld-edge bld-edge-${edge}`, "aria-hidden": "true" });
          handle.addEventListener("pointerdown", e => startDrag(e, item, handle, edge));
          bar.append(handle);
        }
      }
      return el("div", { class: "bld-trow", role: "listitem" }, el("span", { class: "bld-tlabel", text: item.label }), track);
    }));
  }

  return {
    render() {
      const items = timelineItems(history.doc);
      const duration = history.doc.run.duration_s;
      empty.hidden = items.length > 0;
      axis.hidden = rows.hidden = items.length === 0;
      const nextShape = JSON.stringify([items.map(item => [item.key, item.kind, item.label]), duration, items.map(item => item.until_s === null)]);
      const nextValues = JSON.stringify(items.map(item => [item.from_s, item.until_s]));
      if (nextShape !== shape) {
        shape = nextShape; values = nextValues;
        const focused = host.contains(document.activeElement) ? document.activeElement.dataset?.key : null;
        build(items, duration);
        if (focused) host.querySelector(`[data-key="${focused}"]`)?.focus();
      } else if (nextValues !== values) {
        // same bars, new times: move them where they are, so a drag in progress keeps its element
        values = nextValues;
        for (const item of timelineLayout(items, duration)) {
          const bar = rows.querySelector(`[data-key="${item.key}"]`);
          if (!bar) continue;
          bar.style.left = `${item.left}%`;
          bar.style.width = `${item.width}%`;
          bar.title = `${item.label}：${item.from_s} s${item.until_s === null ? "" : ` – ${item.until_s} s`}`;
          bar.setAttribute("aria-label", `${item.label}，從 ${item.from_s} 秒${item.until_s === null ? "" : `到 ${item.until_s} 秒`}。左右方向鍵移動，Shift 為 0.1 秒`);
        }
      }
    },
  };
}
