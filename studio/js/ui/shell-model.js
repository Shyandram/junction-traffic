// The city-builder shell's state, without the DOM: which tool tray is open, which full page, and where the focus goes back to.
// shell.js draws it. "Tab" names are the old side-panel tabs, so callers of selectTab keep working.
export const TRAYS = {
  place: { label: "地點", tabs: ["scenes", "core", "info"] },
  roads: { label: "畫路", tabs: ["roads"] },
  traffic: { label: "車流", tabs: ["traffic", "settings"] },
  events: { label: "事件", tabs: ["events"] },
  layers: { label: "圖層", tabs: ["display"] },
  analyze: { label: "分析", tabs: ["analyze"] },
};
export const TABS = { scenes: "場景", core: "進階", info: "場景資料", roads: "道路與規則", traffic: "車流與天氣", settings: "調整",
  events: "事件", display: "顯示", analyze: "圖表與比較" };
export const PAGES = { experiment: "實驗", results: "實驗結果", mechanics: "力學與感測圖", compare: "比較重播", library: "參數庫" };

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
