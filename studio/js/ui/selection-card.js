// The floating card of the selected thing (a vehicle, a signal, a lane or a junction): beside it, movable, closable, and never over
// it (card-place.js). Its buttons stay put while the numbers refresh, so keyboard focus survives a running simulation.
import { glance, splitDetails, tidy } from "./card-details.js";
import { placeCard, sheetHeight, sheetSide } from "./card-place.js";
import { el } from "./forms.js";
import { PHONE_WORKSPACE } from "./shell.js";

export function createSelectionCard(host, { onClose, laneName, names = () => null }) {
  const title = host.querySelector("#selectionTitle"), body = host.querySelector("#selectedBody"), actions = host.querySelector("#selectionActions");
  const head = host.querySelector("#selectionHead"), close = host.querySelector("#selectionClose");
  let key = null, spot = null, held = false, drag = null;
  // Kept across refreshes (only its list is rewritten), so that it stays open and a click on it is not lost.
  const list = el("dl", { class: "kv stacked" }), fold = el("details", { class: "card-details" }, el("summary", { text: "Details" }), list);
  body.after(fold);

  function hide() {
    if (host.hidden) return;
    const focused = host.contains(document.activeElement);
    host.hidden = true;
    key = spot = drag = null;
    held = false; // × is pressed with the pointer over the card
    if (focused) document.getElementById("view").focus();
  }

  // content: { key, title, rows: [[name, value, alert?]], stacked?, note?, footnotes?, actions?: () => Node[] }. `key` names what is shown and what it can do.
  function show(shown) {
    const split = splitDetails(shown, laneName), said = names();
    const whole = said ? said.card(split) : split;
    const content = glance(whole);
    if (!content.details.length) fold.hidden = true;
    else {
      fold.hidden = false;
      list.replaceChildren(...tidy(content.details, said?.plain, laneName).flatMap(([name, value, id]) => [el("dt", { text: name }), el("dd", { text: value, title: id })]));
    }
    if (content.key !== key) {
      if (content.key.split("|")[0] !== key?.split("|")[0]) spot = null;
      key = content.key;
      fold.open = false;
      actions.replaceChildren(...(content.actions?.() ?? []));
    }
    host.classList.toggle("is-glance", content.rows !== whole.rows); // a vehicle's three lines
    title.textContent = content.title;
    title.title = content.title === split.title ? "" : split.title; // the ids, for looking up
    body.className = content.rows.length ? "" : "hint";
    body.replaceChildren(content.rows.length ? el("dl", { class: content.stacked ? "kv stacked" : "kv" }, content.rows.flatMap(([name, value, alert]) => [el("dt", { text: name }),
      el("dd", { text: String(value), class: alert ? "alert" : "" })])) : el("p", { text: content.note ?? "" }),
      ...(content.footnotes ?? []).map(text => el("p", { class: "hint", text })));
    host.hidden = false;
  }

  // anchor: { x, y, r } in the window, or null when the object is off screen; area: the part of the window the card may use.
  function place(anchor, area, avoid) {
    if (host.hidden) return;
    const phone = window.matchMedia(PHONE_WORKSPACE).matches;
    host.classList.toggle("is-sheet", phone);
    if (!phone) host.style.maxHeight = "";
    if (phone) {
      host.dataset.side = sheetSide(anchor, area);
      host.style.left = host.style.top = "";
      const cap = window.innerHeight * (fold.open ? 0.52 : 0.34);
      const height = sheetHeight(anchor, host.getBoundingClientRect(), host.dataset.side, { min: 196, cap });
      host.style.maxHeight = height === null ? "" : `${height}px`;
      return;
    }
    // Under the pointer or with the focus inside, it holds still so that its buttons do not move away.
    if (spot && (held || drag || host.contains(document.activeElement))) return;
    spot = placeCard(anchor, { w: host.offsetWidth, h: host.offsetHeight }, area, { previous: spot, avoid });
    move(spot);
  }
  const move = ({ x, y }) => {
    host.style.left = `${Math.round(x)}px`;
    host.style.top = `${Math.round(y)}px`;
  };
  const nudge = (x, y) => {
    spot = { x: Math.min(Math.max(8, x), window.innerWidth - host.offsetWidth - 8), y: Math.min(Math.max(8, y), window.innerHeight - 48) };
    move(spot);
  };

  host.addEventListener("pointerenter", () => { held = true; });
  host.addEventListener("pointerleave", () => { held = false; });
  head.addEventListener("pointerdown", event => {
    if (event.target.closest("button") || host.classList.contains("is-sheet")) return;
    const box = host.getBoundingClientRect();
    drag = { x: event.clientX - box.left, y: event.clientY - box.top };
    head.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  head.addEventListener("pointermove", event => { if (drag) nudge(event.clientX - drag.x, event.clientY - drag.y); });
  for (const type of ["pointerup", "pointercancel"]) head.addEventListener(type, () => { drag = null; });
  head.addEventListener("keydown", event => {
    const step = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] }[event.key];
    if (!step || event.target !== head || !spot) return;
    event.preventDefault();
    event.stopPropagation();
    nudge(spot.x + step[0], spot.y + step[1]);
  });
  close.addEventListener("click", () => { hide(); onClose(); });
  host.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    close.click();
  });
  return { show, hide, place };
}
