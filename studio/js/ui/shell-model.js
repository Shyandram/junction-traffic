// The city-builder shell's state, without the DOM: which tool tray is open, which full page, and where the focus goes back to.
// shell.js draws it. "Tab" names are the old side-panel tabs, so callers of selectTab keep working.
export const TRAYS = {
  place: { label: "Scenes", tabs: ["scenes", "core", "info"] },
  roads: { label: "Roads", tabs: ["roads"] },
  traffic: { label: "Traffic", tabs: ["traffic", "settings"] },
  events: { label: "Events", tabs: ["events"] },
  layers: { label: "Layers", tabs: ["display"] },
  analyze: { label: "Analysis", tabs: ["analyze"] },
};
export const TABS = { scenes: "Scene", core: "Advanced", info: "Scene data", roads: "Roads and rules", traffic: "Traffic and weather", settings: "Settings",
  events: "Events", display: "Display", analyze: "Charts and comparisons" };
export const PAGES = { experiment: "Experiments", results: "Results", mechanics: "Mechanics and sensors", compare: "Compare runs", library: "Parameter library" };

export const trayOfTab = tab => Object.keys(TRAYS).find(name => TRAYS[name].tabs.includes(tab)) ?? null;

export function createShellModel() {
  let tray = null, opener = null, page = null, pageOpener = null, wasPlaying = false;
  const tabs = Object.fromEntries(Object.entries(TRAYS).map(([name, value]) => [name, value.tabs[0]]));
  const open = (name, from) => {
    tray = name;
    if (from !== undefined) opener = from;
  };
  return {
    get tray() { return tray; },
    get tab() { return tray && tabs[tray]; },
    get page() { return page; },
    toggleTray(name, from) {
      if (tray !== name) { open(name, from); return { opened: name }; }
      tray = null;
      return { opened: null, focus: opener };
    },
    // Switches a tray to a tab without opening the tray.
    setTab(tab) {
      const name = trayOfTab(tab);
      if (name) tabs[name] = tab;
      return Boolean(name);
    },
    openTab(tab, from) {
      const name = trayOfTab(tab);
      if (!name) return false;
      tabs[name] = tab;
      open(name, from);
      return true;
    },
    closeTray() {
      if (!tray) return {};
      tray = null;
      return { focus: opener };
    },
    // A page covers the scene: the run stops while it is read and goes on when the user comes back.
    openPage(name, from, { playing = false } = {}) {
      const first = !page;
      if (first) { wasPlaying = playing; pageOpener = from; }
      page = name;
      return { pause: first && playing };
    },
    // sceneReplaced: the page put another scene on screen (a replay), so the old run's play state does not apply.
    closePage({ sceneReplaced = false } = {}) {
      if (!page) return { resume: false };
      page = null;
      return { resume: wasPlaying && !sceneReplaced, focus: pageOpener };
    },
  };
}
