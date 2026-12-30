// Draws the city-builder shell (shell-model.js holds its state): the scene fills the window, one toolbar at the bottom opens one tray
// above it, and charts, tables and comparisons are full pages that go back to the running scene.
import { mountIcons } from "./icons.js";
import { PAGES, TABS, TRAYS, createShellModel, trayOfTab } from "./shell-model.js";

export const PHONE_WORKSPACE = "(max-width: 700px)";

export function initShell({ source = () => null, onTray = () => {} } = {}) {
  const $ = id => document.getElementById(id);
  const model = createShellModel();
  const header = $("workspaceHeader"), tray = $("workspacePanel"), dock = $("workspaceTransport"), page = $("pageHost");
  const sitePreview = $("sitePreviewDock");
  const layout = document.querySelector(".layout"), stage = document.querySelector(".stage");
  const tabList = tray.querySelector(".tabs");
  const tabs = Array.from(tabList.querySelectorAll("[data-tab]"));
  const panels = Array.from(tray.querySelectorAll(".tab-panel"));
  const buttons = Array.from(document.querySelectorAll("[data-tool]"));
  // Full-window surfaces over the scene. The results and the mechanics charts show and hide themselves.
  const overlays = [$("experimentResults"), $("mechanicsCharts")];
  const surfaces = [page, ...overlays];
  const behind = [header, stage, dock, tray, $("statusStrip"), $("selectionCard")];
  let outsideFocus = document.body, chosen = "scenes";
  mountIcons();
  $("statusButton").addEventListener("click", () => {
    const card = $("statusCard");
    card.hidden = !card.hidden;
    $("statusButton").setAttribute("aria-expanded", String(!card.hidden));
  });
  $("statusStrip").addEventListener("keydown", event => {
    if (event.key !== "Escape" || $("statusCard").hidden) return;
    event.preventDefault();
    $("statusButton").click();
    $("statusButton").focus();
  });

  function placeTray() {
    const button = buttons.find(node => node.dataset.tool === model.tray);
    if (!button) return;
    const box = button.getBoundingClientRect();
    tray.style.setProperty("--tray-x", `${Math.max(8, Math.min(box.left - 8, window.innerWidth - tray.offsetWidth - 8))}px`);
    // A tall tray stops under the status strip and the view buttons, wherever these stand above it.
    const own = tray.getBoundingClientRect();
    const under = [$("statusButton"), document.querySelector(".camera-bar")].map(node => node.getBoundingClientRect())
      .filter(rect => rect.height && rect.left < own.right && rect.right > own.left && rect.top < own.bottom).map(rect => rect.bottom);
    if (under.length) tray.style.setProperty("--tray-max", `${Math.floor(own.bottom - Math.max(...under) - 6)}px`);
    else tray.style.removeProperty("--tray-max");
  }

  function render() {
    const name = model.tray, current = model.tab;
    const changed = tray.dataset.open !== (current ?? "");
    tray.hidden = !name;
    tray.dataset.open = current ?? "";
    layout.dataset.tray = name ?? "";
    for (const button of buttons) button.setAttribute("aria-expanded", String(button.dataset.tool === name));
    // The chosen panel is the live one even with the tray shut: a phone fills the site form in without covering the map with it.
    if (current) chosen = current;
    for (const panel of panels) {
      panel.hidden = panel.dataset.panel !== chosen;
      panel.classList.toggle("active", !panel.hidden);
    }
    if (name) {
      $("workspaceHeading").textContent = TRAYS[name].label;
      for (const tab of tabs) {
        const selected = tab.dataset.tab === current;
        tab.classList.toggle("active", selected);
        tab.setAttribute("aria-selected", String(selected));
        tab.tabIndex = selected ? 0 : -1;
        tab.dataset.other = String(!TRAYS[name].tabs.includes(tab.dataset.tab));
      }
      tabList.hidden = TRAYS[name].tabs.length < 2;
      $("tabHelp").textContent = $(`tab-${current}`)?.dataset.help ?? "";
      if (changed) tray.querySelector(".tray-body").scrollTop = 0;
      placeTray();
    }
    onTray(name, name ? current : null);
  }

  // The preview's map goes with the form: another tab's content would leave it without one.
  function leaveForm(tab) {
    if (tab && tab !== "core" && !sitePreview.hidden) sitePreview.dispatchEvent(new Event("site-preview-dismiss"));
  }

  function focusTray() {
    const tab = tabList.hidden ? null : tabs.find(node => node.getAttribute("aria-selected") === "true");
    (tab ?? $("workspaceHeading")).focus();
  }

  // focus: open the tray and move into it; without it only the tab is chosen, so nothing covers the scene.
  function selectTab(name, { focus = false, trigger = document.activeElement } = {}) {
    if (PAGES[name]) return openPage(name, trigger);
    if (!trayOfTab(name)) return;
    leaveForm(name);
    if (focus) model.openTab(name, trigger);
    else {
      model.setTab(name);
      chosen = name;
    }
    render();
    if (focus) focusTray();
  }

  function closeDrawer({ restoreFocus = true } = {}) {
    if (!model.tray) return;
    const { focus } = model.closeTray();
    const inside = tray.contains(document.activeElement);
    const name = layout.dataset.tray;
    render();
    if (restoreFocus || inside) {
      const fallback = buttons.find(node => node.dataset.tool === name);
      (focus?.isConnected && focus.getClientRects().length ? focus : fallback)?.focus();
    }
  }

  for (const button of buttons) {
    button.addEventListener("click", () => {
      const { opened, focus } = model.toggleTray(button.dataset.tool, button);
      if (opened) leaveForm(model.tab);
      render();
      if (opened) focusTray();
      else (focus ?? button).focus();
    });
  }
  tray.querySelector("[data-close-drawer]").addEventListener("click", () => closeDrawer());
  tabList.addEventListener("click", event => {
    const tab = event.target.closest("[data-tab]");
    if (tab) selectTab(tab.dataset.tab, { focus: true, trigger: undefined });
  });
  tabList.addEventListener("keydown", event => {
    // Tabs can be hidden (no server); keys skip them and the other trays' tabs.
    const shown = tabs.filter(tab => !tab.hidden && tab.dataset.other !== "true");
    const index = shown.indexOf(event.target);
    const targets = { ArrowLeft: index + shown.length - 1, ArrowRight: index + 1, Home: 0, End: shown.length - 1 };
    if (index < 0 || !Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    selectTab(shown[targets[event.key] % shown.length].dataset.tab, { focus: true, trigger: undefined });
  });
  $("openSceneLibrary").addEventListener("click", event => selectTab("scenes", { focus: true, trigger: event.currentTarget }));
  tray.addEventListener("site-preview-map-request", () => {
    if (sitePreview.hidden) return;
    if (window.matchMedia(PHONE_WORKSPACE).matches) closeDrawer({ restoreFocus: false });
    sitePreview.focus();
  });
  sitePreview.addEventListener("site-preview-form-request", () => {
    selectTab("core", { focus: true });
    tray.querySelector("[data-site-import] .site-input input")?.focus();
  });

  // ---- full pages ------------------------------------------------------------------------------
  function cover(covered) {
    for (const node of behind) node.inert = covered;
    layout.classList.toggle("is-covered", covered);
  }

  // The scene stops while a page is read and goes on when the user comes back.
  function sync({ sceneReplaced = false } = {}) {
    const shown = surfaces.some(node => !node.hidden);
    if (shown && !model.page) {
      const name = !page.hidden ? page.dataset.page : overlays.find(node => !node.hidden).id;
      const { pause } = model.openPage(name, outsideFocus, { playing: source()?.status === "playing" });
      if (pause) source().pause();
      cover(true);
    } else if (!shown && model.page) {
      const { resume, focus } = model.closePage({ sceneReplaced });
      cover(false);
      if (resume) source()?.play();
      if (!sceneReplaced && focus?.isConnected && focus.getClientRects().length) focus.focus();
    }
  }

  function openPage(name, trigger = document.activeElement) {
    if (trigger && !surfaces.some(node => node.contains(trigger))) outsideFocus = trigger;
    page.dataset.page = name;
    for (const panel of page.querySelectorAll(".page-panel")) panel.hidden = panel.dataset.panel !== name;
    $("pageTitle").textContent = PAGES[name];
    page.hidden = false;
    sync();
    $("pageBack").focus();
  }

  // The topmost surface first: results opened from the experiment page go back to it.
  function closeTop() {
    const overlay = overlays.find(node => !node.hidden);
    if (overlay) overlay.querySelector(".exr-close")?.click();
    else page.hidden = true;
    sync();
  }

  function closePage({ sceneReplaced = false } = {}) {
    if (!model.page) return;
    for (const overlay of overlays) if (!overlay.hidden) overlay.querySelector(".exr-close")?.click();
    page.hidden = true;
    sync({ sceneReplaced });
  }

  for (const button of document.querySelectorAll("[data-page]")) button.addEventListener("click", () => openPage(button.dataset.page, button));
  $("pageBack").addEventListener("click", closeTop);
  new MutationObserver(() => sync()).observe($("experimentResults"), { attributes: true, attributeFilter: ["hidden"] });
  new MutationObserver(() => sync()).observe($("mechanicsCharts"), { attributes: true, attributeFilter: ["hidden"] });
  document.addEventListener("focusin", event => {
    if (!surfaces.some(node => node.contains(event.target))) outsideFocus = event.target;
  });

  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    if (model.page) {
      event.preventDefault();
      event.stopPropagation();
      closeTop();
    } else if (model.tray && (tray.contains(event.target) || dock.contains(event.target) || event.target === document.body || event.target.id === "view")) {
      event.preventDefault();
      event.stopPropagation();
      closeDrawer();
    }
  }, true);

  // The toolbar and the header's heights, for everything that must stay clear of them.
  const measure = new ResizeObserver(() => {
    const root = document.documentElement.style;
    root.setProperty("--dock-h", `${dock.offsetHeight}px`);
    root.setProperty("--head-h", `${header.offsetHeight}px`);
    placeTray();
  });
  measure.observe(dock);
  measure.observe(header);
  measure.observe(tray);
  window.addEventListener("resize", placeTray);
  // The strip and the view buttons appear and wrap with the scene.
  const above = new ResizeObserver(() => { if (model.tray) placeTray(); });
  for (const node of [$("statusButton"), document.querySelector(".camera-bar")]) above.observe(node);

  new MutationObserver(() => { $("backToScene").hidden = !source(); })
    .observe(layout, { attributes: true, attributeFilter: ["class"] });

  render();
  return { selectTab, closeDrawer, openPage, closePage, get tray() { return model.tray; }, get tab() { return model.tab; }, get covered() { return Boolean(model.page); } };
}
