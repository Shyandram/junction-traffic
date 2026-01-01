export const NARROW_WORKSPACE = "(max-width: 1080px)";
const FOCUSABLE = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]';

export function initWorkspaceLayout() {
  const narrow = window.matchMedia(NARROW_WORKSPACE);
  const header = document.getElementById("workspaceHeader");
  const stage = document.querySelector(".stage");
  const transport = document.getElementById("workspaceTransport");
  const workspace = document.getElementById("workspacePanel");
  const inspector = document.getElementById("inspectorPanel");
  const backdrop = document.getElementById("drawerBackdrop");
  const sitePreview = document.getElementById("sitePreviewDock");
  const tabList = workspace.querySelector(".tabs");
  const tabs = Array.from(tabList.querySelectorAll("[data-tab]"));
  const tabHelp = document.getElementById("tabHelp");
  const triggers = Array.from(header.querySelectorAll("[data-open-drawer]"));
  const drawers = new Map([[workspace.id, workspace], [inspector.id, inspector]]);
  let activeDrawer = null;
  let returnFocus = null;

  function focusDrawer(drawer) {
    const first = drawer === workspace
      ? tabList.querySelector('[aria-selected="true"]')
      : drawer.querySelector("[data-close-drawer]");
    first.focus();
  }

  function syncDrawers() {
    backdrop.hidden = !activeDrawer;
    for (const node of [header, stage, transport]) node.inert = Boolean(activeDrawer);
    for (const drawer of drawers.values()) {
      const open = drawer === activeDrawer;
      drawer.classList.toggle("is-open", open);
      drawer.inert = Boolean(activeDrawer) && !open;
      if (open) {
        drawer.setAttribute("role", "dialog");
        drawer.setAttribute("aria-modal", "true");
      } else {
        drawer.removeAttribute("role");
        drawer.removeAttribute("aria-modal");
      }
    }
    for (const trigger of triggers) {
      trigger.setAttribute("aria-expanded", String(trigger.dataset.openDrawer === activeDrawer?.id));
    }
  }

  function closeDrawer({ restoreFocus = true } = {}) {
    if (!activeDrawer) return;
    const trigger = triggers.find(button => button.dataset.openDrawer === activeDrawer.id);
    const previousFocus = returnFocus;
    activeDrawer = null;
    returnFocus = null;
    syncDrawers();
    if (restoreFocus) {
      const focusTarget = previousFocus?.getClientRects().length ? previousFocus : trigger;
      focusTarget?.focus();
    }
  }

  function openDrawer(id, trigger = document.activeElement) {
    const drawer = drawers.get(id);
    if (!drawer) return;
    if (narrow.matches) {
      if (drawer !== activeDrawer) {
        returnFocus = activeDrawer ? null : trigger;
        activeDrawer = drawer;
        syncDrawers();
      }
      focusDrawer(drawer);
    } else if (drawer === workspace) {
      focusDrawer(drawer);
    } else {
      drawer.querySelector("h2").focus();
    }
  }

  function selectTab(name, { focus = false, trigger = document.activeElement } = {}) {
    const selected = tabs.find(tab => tab.dataset.tab === name);
    if (!selected) return;
    const changed = selected.getAttribute("aria-selected") !== "true";
    for (const tab of tabs) {
      const current = tab === selected;
      tab.classList.toggle("active", current);
      tab.setAttribute("aria-selected", String(current));
      tab.tabIndex = current ? 0 : -1;
      const panel = document.getElementById(tab.getAttribute("aria-controls"));
      panel.classList.toggle("active", current);
      panel.hidden = !current;
    }
    if (tabHelp) tabHelp.textContent = selected.dataset.help ?? "";
    if (changed) workspace.scrollTop = 0;
    if (name !== "core" && !sitePreview.hidden) sitePreview.dispatchEvent(new Event("site-preview-dismiss"));
    if (focus) openDrawer(workspace.id, trigger);
  }

  tabList.addEventListener("click", event => {
    const tab = event.target.closest("[data-tab]");
    if (tab) selectTab(tab.dataset.tab);
  });
  tabList.addEventListener("keydown", event => {
    // Tabs can be hidden (the experiment tab without a server); keys skip them.
    const shown = tabs.filter(tab => !tab.hidden);
    const index = shown.indexOf(event.target);
    if (index < 0) return;
    const targets = {
      ArrowLeft: (index + shown.length - 1) % shown.length,
      ArrowRight: (index + 1) % shown.length,
      Home: 0,
      End: shown.length - 1,
    };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    selectTab(shown[targets[event.key]].dataset.tab, { focus: true });
  });

  for (const trigger of triggers) {
    trigger.addEventListener("click", () => openDrawer(trigger.dataset.openDrawer, trigger));
  }
  for (const drawer of drawers.values()) {
    drawer.querySelector("[data-close-drawer]").addEventListener("click", () => closeDrawer());
  }
  backdrop.addEventListener("click", () => closeDrawer());
  document.getElementById("openSceneLibrary").addEventListener("click", event => {
    selectTab("scenes", { focus: true, trigger: event.currentTarget });
  });
  workspace.addEventListener("site-preview-map-request", () => {
    if (sitePreview.hidden) return;
    closeDrawer({ restoreFocus: false });
    sitePreview.focus();
  });
  sitePreview.addEventListener("site-preview-form-request", () => {
    selectTab("core", { focus: true });
    workspace.querySelector("[data-site-import] .site-input input")?.focus();
  });

  document.addEventListener("keydown", event => {
    if (!activeDrawer) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeDrawer();
    } else if (event.key === "Tab") {
      const controls = Array.from(activeDrawer.querySelectorAll(FOCUSABLE))
        .filter(control => control.tabIndex >= 0 && control.getClientRects().length);
      const first = controls[0];
      const last = controls.at(-1);
      const current = document.activeElement;
      if (event.shiftKey && current === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first?.focus();
      }
    }
  }, true);

  narrow.addEventListener("change", () => {
    if (!narrow.matches) {
      closeDrawer({ restoreFocus: false });
      return;
    }
    const drawer = document.activeElement?.closest(".workspace-drawer");
    if (drawer) openDrawer(drawer.id);
  });

  return { selectTab, openDrawer, closeDrawer };
}
