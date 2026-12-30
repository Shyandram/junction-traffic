import assert from "node:assert/strict";
import { test } from "node:test";
import { PAGES, TABS, TRAYS, createShellModel, trayOfTab } from "./shell-model.js";

test("every tab belongs to one tray and no page is also a tray tab", () => {
  const tabs = Object.values(TRAYS).flatMap(tray => tray.tabs);
  assert.equal(new Set(tabs).size, tabs.length);
  for (const tab of tabs) assert.ok(TABS[tab], tab);
  for (const page of Object.keys(PAGES)) assert.ok(!tabs.includes(page), page);
  assert.equal(trayOfTab("settings"), "traffic");
  assert.equal(trayOfTab("library"), null);
});

test("a tool button opens its tray, a second press closes it and gives the focus back", () => {
  const shell = createShellModel();
  assert.deepEqual(shell.toggleTray("traffic", "btn-traffic"), { opened: "traffic" });
  assert.deepEqual([shell.tray, shell.tab], ["traffic", "traffic"]);
  assert.deepEqual(shell.toggleTray("traffic", "btn-traffic"), { opened: null, focus: "btn-traffic" });
  assert.equal(shell.tray, null);
});

test("one tray at a time; focus returns to the button of the tray that is closed, and each tray keeps its tab", () => {
  const shell = createShellModel();
  shell.toggleTray("traffic", "btn-traffic");
  shell.openTab("settings");
  shell.toggleTray("layers", "btn-layers");
  assert.equal(shell.tray, "layers");
  assert.deepEqual(shell.closeTray(), { focus: "btn-layers" });
  shell.toggleTray("traffic", "btn-traffic");
  assert.equal(shell.tab, "settings");
  assert.deepEqual(shell.closeTray(), { focus: "btn-traffic" });
  assert.deepEqual(shell.closeTray(), {}, "nothing to close");
});

test("openTab opens the tray that holds the tab and remembers who asked", () => {
  const shell = createShellModel();
  shell.openTab("core", "openSceneLibrary");
  assert.deepEqual([shell.tray, shell.tab], ["place", "core"]);
  assert.deepEqual(shell.closeTray(), { focus: "openSceneLibrary" });
  assert.equal(shell.openTab("nowhere"), false);
});

test("setTab switches without opening, so a phone's scene is not covered", () => {
  const shell = createShellModel();
  assert.equal(shell.setTab("core"), true);
  assert.equal(shell.tray, null);
  shell.toggleTray("place", "btn-place");
  assert.equal(shell.tab, "core");
});

test("a full page pauses the run and going back resumes it, with the tray as it was", () => {
  const shell = createShellModel();
  shell.toggleTray("analyze", "btn-analyze");
  assert.deepEqual(shell.openPage("library", "page-library", { playing: true }), { pause: true });
  assert.equal(shell.page, "library");
  assert.deepEqual(shell.openPage("results", "exp-row", { playing: false }), { pause: false }, "page to page keeps the first answer");
  assert.deepEqual(shell.closePage(), { resume: true, focus: "page-library" });
  assert.deepEqual([shell.page, shell.tray], [null, "analyze"]);
});

test("a page opened from a paused scene does not start it, and a replaced scene is not resumed", () => {
  const shell = createShellModel();
  assert.deepEqual(shell.openPage("experiment", "a", { playing: false }), { pause: false });
  assert.deepEqual(shell.closePage(), { resume: false, focus: "a" });
  shell.openPage("compare", "b", { playing: true });
  assert.deepEqual(shell.closePage({ sceneReplaced: true }), { resume: false, focus: "b" });
  assert.deepEqual(shell.closePage(), { resume: false });
});
