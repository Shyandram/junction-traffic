// 「駕駛一輛車」 at a loaded real place: choosing where to come in and leave, then the controls and the 「自車資訊」 panel of a
// PlaceDriveSource (../sources/place-drive.js). Needs the Studio server; main.js does not make this in the static export.
import { sinceStart } from "./progress.js";
import { TRAFFIC_WORDS } from "../traffic-words.js";
import { driveRows, driveStrip, endText, laneChoices, sideText, visibilityBands } from "../drive-info.js";
import { pedalsRows } from "../drive-pedals.js";
import { STEP, speedText, speedUnit } from "../units.js";
import { driveEnds, openPlaceDrive } from "../sources/place-drive.js";
import { el } from "./forms.js";

const PICK_PX = 26;
const ENTRY = [0.35, 0.85, 1, 0.95], EXIT = [1, 0.75, 0.2, 0.95];
const ring = (point, radius) => Array.from({ length: 25 }, (_, i) => [point[0] + radius * Math.cos(i * Math.PI / 12),
  point[1] + radius * Math.sin(i * Math.PI / 12), point[2] + 0.2]);

export function createDriveUi({ app, renderer, host, toast, setSource, setCamera, setHelp, backToReplay, openRun, label, picture, setPicture }) {
  const entryButton = el("button", { type: "button", id: "driveEntry", class: "primary drive-entry", text: "駕駛一輛車" });
  const panel = el("section", { id: "drivePanel", class: "drive-panel", "aria-label": "自車資訊" });
  const controls = el("div", { id: "driveControls", class: "drive-controls", role: "group", "aria-label": "駕駛操控" });
  // A phone, upright or lying flat: while driving the road is the picture. A one-line strip stands for the panel and the bars.
  const phone = globalThis.matchMedia?.("(max-width: 700px), (max-height: 500px)");
  const strip = el("div", { id: "driveStrip", class: "drive-strip", role: "group", "aria-label": "行車摘要" });
  const stripPlay = el("button", { type: "button", id: "driveStripPlay", onclick: () => { document.querySelector("#playButton").click(); update(); } });
  const stripSays = el("div", { class: "drive-strip-says" });
  const stripInfo = el("button", { type: "button", id: "driveStripInfo", text: "資訊", onclick: () => { infoOpen = !infoOpen; built = null; update(); } });
  const stripMenu = el("button", { type: "button", id: "driveStripMenu", text: "選單", title: "叫回上下的選單和時間軸",
    onclick: () => { menuOpen = !menuOpen; update(); } });
  strip.append(stripPlay, stripSays, stripInfo, stripMenu);
  entryButton.hidden = panel.hidden = controls.hidden = strip.hidden = true;
  host.append(entryButton, panel, controls, strip);
  let infoOpen = false, menuOpen = false, painted = "";
  phone?.addEventListener("change", () => { built = null; update(); });

  let setup = null; // choosing ends: { replay, found, entry, exit, traffic, radar, abort, status }
  let marks = true, collapsed = false, built = null;
  const driving = () => (app.source?.kind === "place-drive" ? app.source : null);
  const country = () => renderer.country; // of the place shown: it sets the unit read (units.js)

  // --- the entry button ----------------------------------------------------------------------------
  function offer() {
    const source = app.source;
    if (source?.kind !== "replay" || !source.runName) return false;
    if (source.again) return true; // a drive just watched: another one starts from the replay it came from
    if (source.drive === undefined) {
      source.drive = null;
      fetch(`/studio-api/runs/${encodeURIComponent(source.runName)}/drive`).then(response => (response.ok ? response.json() : null))
        .then(body => { source.drive = body; update(); }).catch(() => {});
    }
    return Boolean(source.drive?.ok);
  }

  // --- choosing the entry and the exit -------------------------------------------------------------
  async function begin() {
    let replay = app.source;
    if (replay.again) {
      replay = await openRun(replay.again.run, replay.again.osm);
      if (!replay || app.source !== replay) return;
    }
    replay.pause();
    setHelp(false);
    const mine = setup = { replay, status: "正在讀取入口和出口…" };
    update();
    // Nothing is counted while the server reads the map: the time gone by is shown.
    const stop = sinceStart(seconds => { if (setup === mine && !mine.found) { mine.status = `正在讀取入口和出口…已 ${seconds} 秒`; built = null; update(); } });
    try {
      const found = await driveEnds(replay.runName).finally(stop);
      if (setup !== mine || app.source !== replay) return;
      Object.assign(mine, { found, entry: found.entry, exit: found.exit, traffic: found.traffic, radar: false, level: "route", status: "" });
      setCamera("top", { manual: true });
      showAll([...found.entries, ...found.exits].map(row => row.point));
    } catch (error) {
      if (setup === mine) { setup = null; toast(`不能開車：${error.message}`, true); }
    }
    built = null;
    update();
  }

  // Another traffic may be another map (lanes are numbered anew): the ways are asked again, keeping the chosen ones if still there.
  async function retraffic(traffic) {
    const mine = setup;
    const had = mine.traffic;
    Object.assign(mine, { traffic, asking: true, status: "正在讀取這個車流的入口和出口…" });
    built = null;
    update();
    const stop = sinceStart(seconds => { if (setup === mine && mine.asking && mine.traffic === traffic) { mine.status = `正在讀取這個車流的入口和出口…已 ${seconds} 秒`; built = null; update(); } });
    try {
      const found = await driveEnds(mine.replay.runName, { traffic }).finally(stop);
      if (setup !== mine || mine.traffic !== traffic) return;
      const entry = found.reach[mine.entry] ? mine.entry : found.entry;
      const exit = found.reach[entry]?.includes(mine.exit) ? mine.exit : entry === found.entry ? found.exit : found.reach[entry]?.[0];
      Object.assign(mine, { found, entry, exit, asking: false, status: "" });
    } catch (error) {
      if (setup !== mine || mine.traffic !== traffic) return;
      // The ways already listed are those of the traffic chosen before: back to it.
      Object.assign(mine, { traffic: had, asking: false, status: "" });
      toast(`這個地點不能用「${TRAFFIC_WORDS[traffic]}」開車，已換回「${TRAFFIC_WORDS[had]}」。（${error.message}）`, true);
    }
    built = null;
    update();
  }

  // Every ring on screen, clear of the panel on the right.
  function showAll(points) {
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    const width = Math.max(...xs) - Math.min(...xs), height = Math.max(...ys) - Math.min(...ys);
    renderer.camera.target = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2, points[0][2]];
    renderer.camera.distance = Math.min(1600, Math.max(80, width * 1.3, height * 2));
  }

  function cancel() {
    setup?.abort?.abort();
    setup = null;
    built = null;
    update();
  }

  function choose(end, id) {
    if (end === "entry") {
      setup.entry = id;
      if (!setup.found.reach[id].includes(setup.exit)) setup.exit = setup.found.reach[id][0];
    } else if (setup.found.reach[setup.entry].includes(id)) setup.exit = id;
    else toast("這個入口到不了那個出口。", true);
    built = null;
    update();
  }

  async function start() {
    const mine = setup, replay = mine.replay;
    mine.abort = new AbortController();
    mine.status = "正在準備：先把其他車流跑到穩定，再讓你的車進場（可能要幾十秒）…";
    built = null;
    update();
    try {
      const source = await openPlaceDrive({ run: replay.runName, entry: mine.entry, exit: mine.exit, traffic: mine.traffic, radar: mine.radar, level: mine.level },
        { osm: replay.osm, signal: mine.abort.signal, label: label(), onStep: step => {
          const status = `正在準備：第 ${step.n}／${step.of} 步，${step.text}（可能要幾十秒）…`;
          if (setup !== mine || mine.status === status) return;
          mine.status = status;
          built = null;
          update();
        } });
      if (!source) return;
      if (setup !== mine || app.source !== replay) { source.dispose(); return; }
      setup = null;
      built = null;
      setSource(source, label(), { preserveCamera: true });
      if (source.osm) app.scenery.pending = source.osm;
      app.selectedId = "ego";
      setCamera("ego", { manual: true });
      toast("可以開車了。按播放開始；在你操作之前由模擬代開。");
    } catch (error) {
      if (setup !== mine) return;
      mine.status = "";
      mine.abort = null;
      built = null;
      toast(`不能開車：${error.message}`, true);
    }
    update();
  }

  // Said beside each way: where a lane change is possible on it, and which way out goes back to the side one came in from.
  function wayMarks(end, row) {
    const { found, entry } = setup;
    if (end === "entry") return found.changes?.[row.id] ? "・途中可換道" : "";
    const from = found.entries.find(one => one.id === entry);
    return `${from && from.side === row.side ? "・回到進來的這一側" : ""}${found.changes?.[entry]?.includes(row.id) ? "・途中可換道" : ""}`;
  }

  // Which picture the drive is seen in, why if it is the simple one, and the way to the other.
  function pictureRow() {
    const { real, note, failed } = picture();
    return el("p", { class: "hint drive-picture" }, el("span", { id: "drivePictureNote", text: note }), failed && !real ? null :
      el("button", { type: "button", id: "drivePicture", text: real ? "改用簡化畫面" : "改用擬真畫面", onclick: () => { setPicture(!real); built = null; update(); } }));
  }

  function setupPanel() {
    const { found, status } = setup;
    const select = (name, end, rows) => {
      const input = el("select", { id: `drive-${end}`, onchange: event => choose(end, event.target.value) },
        rows.map(row => el("option", { value: row.id, text: row.label + wayMarks(end, row) })));
      input.value = setup[end];
      return el("label", {}, el("span", { text: name }), input);
    };
    const traffic = () => {
      const input = el("select", { id: "drive-traffic", onchange: event => { void retraffic(event.target.value); } },
        Object.entries(TRAFFIC_WORDS).map(([value, text]) => el("option", { value, text })));
      input.value = setup.traffic;
      return el("label", {}, el("span", { text: "其他車流" }), input);
    };
    const level = () => {
      const input = el("select", { id: "drive-control", onchange: event => { setup.level = event.target.value; } },
        el("option", { value: "route", text: "照路線開" }), el("option", { value: "pedals", text: "方向盤與踏板" }));
      input.value = setup.level;
      return el("label", {}, el("span", { text: "操控方式" }), input);
    };
    const busy = Boolean(setup.abort);
    return [el("h3", { text: "駕駛一輛車" }), pictureRow(),
      ...(found && !busy ? [el("p", { class: "hint", text: "在地圖上點藍圈選入口、點橘圈選出口，或用下面的清單；不選就用預設。寫「途中可換道」的組合才換得了車道。" }),
        select("入口", "entry", found.entries),
        select("出口", "exit", found.exits.filter(row => found.reach[setup.entry].includes(row.id))),
        traffic(),
        level(),
        el("p", { class: "hint", text: "操控方式開始後不能更換；要換請重開一趟。用方向盤與踏板時，紅燈和前車都不會替你煞車，也可以開出路面。" }),
        el("label", { class: "drive-check" }, el("input", { type: "checkbox", id: "drive-radar", checked: setup.radar,
          onchange: event => { setup.radar = event.target.checked; } }), el("span", { text: "裝一支前向雷達（假設的規格）" }))] : []),
      ...(status ? [el("p", { role: "status", class: "drive-status", text: status })] : []),
      el("div", { class: "drive-actions" }, found && !busy && !setup.asking ? el("button", { type: "button", id: "driveStart", class: "primary", text: "開始駕駛", onclick: start }) : null,
        el("button", { type: "button", id: "driveCancel", text: "取消", onclick: cancel }))];
  }

  // --- driving -------------------------------------------------------------------------------------
  const after = fn => () => { const source = driving(); if (source) { fn(source); update(); } };

  function pedalButton(pedal, text, key) {
    const button = el("button", { type: "button", id: `drive-${pedal}`, class: "drive-pedal", text, title: `按住${text}（${key}）` });
    button.addEventListener("pointerdown", event => { event.preventDefault(); button.setPointerCapture?.(event.pointerId); after(source => source.press(pedal))(); });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) button.addEventListener(type, after(source => source.release(pedal)));
    // From the keyboard, on the focused button.
    button.addEventListener("keydown", event => { if (event.key === "Enter" && !event.repeat) after(source => source.press(pedal))(); });
    button.addEventListener("keyup", event => { if (event.key === "Enter") after(source => source.release(pedal))(); });
    return button;
  }

  // A pad that holds while a finger or the mouse is on it (or Enter, when focused).
  function holdPad(name, text, key) {
    const button = el("button", { type: "button", id: `drive-${name}-hold`, class: "drive-pedal", text, title: `按住（${key}）` });
    button.addEventListener("pointerdown", event => { button.setPointerCapture?.(event.pointerId); after(s => s.hold(name))(); });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) button.addEventListener(type, after(s => s.letGo(name)));
    button.addEventListener("keydown", event => { if (event.key === "Enter" && !event.repeat) after(s => s.hold(name))(); });
    button.addEventListener("keyup", event => { if (event.key === "Enter") after(s => s.letGo(name))(); });
    button.addEventListener("contextmenu", event => event.preventDefault()); // a long touch
    return button;
  }
  const byRoute = el("div", { class: "drive-group", id: "driveByRoute" });
  const byWheel = el("div", { class: "drive-group drive-wheel", id: "driveByWheel" },
    holdPad("left", "◀ 左轉", "←"), holdPad("right", "右轉 ▶", "→"), holdPad("brake", "煞車", "↓"), holdPad("throttle", "油門", "↑"));
  byRoute.append(
    el("div", { class: "drive-target" }, el("button", { type: "button", id: "drive-slower", text: "−", "aria-label": `目標速度減 ${STEP}`, onclick: after(s => s.nudge(-1, country())) }),
      el("output", { id: "driveTarget" }),
      el("button", { type: "button", id: "drive-faster", text: "＋", "aria-label": `目標速度加 ${STEP}`, onclick: after(s => s.nudge(1, country())) })),
    pedalButton("brake", "煞車", "↓"), pedalButton("accelerate", "加速", "↑"),
    el("div", { id: "driveLaneSlot", class: "drive-lanes" },
      el("button", { type: "button", id: "drive-left", text: "← 換左", onclick: () => change("left") }),
      el("button", { type: "button", id: "drive-offset-left", text: "靠左", title: "在車道裡往左靠（[）", onclick: after(s => s.nudgeOffset(0.25)) }),
      el("button", { type: "button", id: "drive-centre", text: "置中", title: "回車道中間", onclick: after(s => s.centre()) }),
      el("button", { type: "button", id: "drive-offset-right", text: "靠右", title: "在車道裡往右靠（]）", onclick: after(s => s.nudgeOffset(-0.25)) }),
      el("button", { type: "button", id: "drive-right", text: "換右 →", onclick: () => change("right") }),
      el("output", { id: "driveLaneSays", class: "drive-says", role: "status" })),
    el("button", { type: "button", id: "driveHandBack", text: "交還給模擬", title: "由模擬接手開這台車（H）", onclick: after(s => s.handBack()) }));
  controls.append(byRoute, byWheel);

  function change(side) {
    const source = driving();
    if (!source || source.end) return;
    const choice = laneChoices(source.information, country())[side];
    if (choice.zone) source.changeLane(choice.zone);
    else source.said = { text: choice.reason, time: source.time };
    update();
  }

  // Under the lane buttons: what the core answered, else where the car is in its lane and why a side is not offered.
  function lanes(source) {
    const choices = laneChoices(source.information, country());
    for (const [side, name] of [["left", "左"], ["right", "右"]]) {
      const button = controls.querySelector(`#drive-${side}`);
      button.disabled ||= !choices[side].zone;
      button.title = choices[side].zone ? `換到${name}邊車道（${name === "左" ? "←" : "→"}）` : choices[side].reason;
    }
    const said = source.said && source.time - source.said.time < 4 ? source.said.text : null;
    const got = source.applied?.requested_lateral_offset_m;
    const offset = source.offset ? `要${sideText(source.offset, country())}${Number.isFinite(got) && Math.abs(got - source.offset) > 0.01 ? `，車道只容許${sideText(got, country())}` : ""}` : null;
    const why = [["左", choices.left], ["右", choices.right]].filter(([, one]) => !one.zone);
    const reasons = why.length === 2 && why[0][1].reason === why[1][1].reason ? why[0][1].reason : why.map(([name, one]) => `換${name}：${one.reason}`).join("；");
    controls.querySelector("#driveLaneSays").textContent = source.zone ? "換道指令等下一步送出（暫停時按播放）" :
      [said ?? reasons, offset].filter(Boolean).join("　");
  }

  async function keep(watch) {
    const source = driving();
    source.pause();
    try {
      const name = await source.save();
      if (watch) {
        const at = new Date().toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false });
        const replay = await openRun(name, source.osm, { label: `我的駕駛（${at}）`, follow: "ego" }); // on one's own car, not on the whole area
        if (replay && app.source === replay) replay.again = source.origin;
      } else toast(`已存成重播：${name}`);
    } catch (error) {
      toast(`不能儲存：${error.message}`, true);
    }
    update();
  }

  // Ready and not yet started: nothing moves until play is pressed.
  const waiting = source => !source.end && source.status === "paused" && source.simTime <= source.startTime;

  // On a phone the panel is shut as a whole, not folded; except at the end, where it shows the result and the buttons only, so
  // that the place the car left stays in view until 資訊 is pressed.
  const folded = () => (phone?.matches ? Boolean(driving()?.end) && !infoOpen : collapsed);

  function paintStrip(source) {
    const last = source.violations.at(-1);
    const says = driveStrip(source.information, { violation: last && source.time - last.time < 4 ? last.text : null, behind: source.behind, waiting: waiting(source), country: country() });
    const warning = source.end ? endText(source.end) : source.status === "error" ? "駕駛中斷" : says.warning;
    const playing = source.status === "playing";
    const next = JSON.stringify([says, warning, playing, infoOpen, menuOpen, Boolean(source.end)]);
    if (next === painted) return;
    painted = next;
    stripPlay.textContent = playing ? "⏸" : "▶";
    stripPlay.setAttribute("aria-label", playing ? "暫停" : "播放");
    stripPlay.disabled = Boolean(source.end) || source.status === "error";
    stripSays.replaceChildren(el("strong", { text: says.speed }), el("span", { text: ` / ${says.limit} ${says.unit}` }),
      ...(says.light ? [el("span", { class: `drive-light ${says.state}`, text: says.light })] : []),
      ...(warning ? [el("span", { class: "drive-warn", role: "status", text: warning })] : []));
    stripInfo.setAttribute("aria-expanded", String(infoOpen));
    stripMenu.setAttribute("aria-expanded", String(menuOpen));
  }

  function drivePanel(source) {
    const own = source.pedals;
    const who = own ? "你在用方向盤與踏板開：紅燈、停車標誌和其他車都不會替你煞車。這趟中途不能換操控方式。按住 ← → 轉向、↑ 油門、↓ 煞車；放開油門車會滑行。" :
      source.control.mode === "auto" ? "模擬代開（依號誌和前車）" : "你在開：不會自動為紅燈、停車標誌或前車煞車";
    const head = el("div", { class: "drive-head" }, el("h3", { text: "自車資訊" }),
      el("button", { type: "button", id: "driveFold", text: folded() ? "展開" : "收起", "aria-expanded": String(!folded()),
        onclick: () => { if (phone?.matches) infoOpen = folded(); else collapsed = !collapsed; built = null; update(); } }));
    const parts = [head, el("p", { id: "driveWho", class: `drive-who ${!own && source.control.mode === "auto" ? "" : "manual"}`, text: who }), pictureRow()];
    if (waiting(source)) parts.push(el("p", { id: "driveBegin", class: "drive-end", role: "status", text: "車已就位。按下方的 ▶（或空白鍵）開始。" }));
    if (source.behind) parts.push(el("p", { class: "warn drive-slow", role: "status", text: `⚠ 電腦算不過來，模擬比真實時間慢（約 ${Math.round(source.ratio * 100)}%）` }));
    if (source.status === "error") parts.push(el("p", { class: "drive-end warn", role: "alert", text: `駕駛中斷：${source.lost}` }));
    if (source.end) parts.push(el("p", { class: "drive-end", role: "status", text: `${endText(source.end)}${own ? `這趟違規 ${source.violations.length} 次。` : ""}` }));
    // As they happen, the newest first; they stay with the folded panel too.
    if (own && source.violations.length) {
      parts.push(el("ul", { id: "driveViolations", class: "drive-violations", role: "log", "aria-label": `違規 ${source.violations.length} 次` },
        [...source.violations].reverse().slice(0, 4).map(row => el("li", { text: `${row.text}（${Math.round(row.time - source.startTime)} 秒）` }))));
    }
    if (!folded()) {
      // With the wheel there are no lane buttons: moving over is steering.
      const rows = own ? [...pedalsRows(source.information, country()), ["違規次數", String(source.violations.length), source.violations.length > 0],
        ...driveRows(source.information, country()).filter(([name]) => !["換左車道", "換右車道", "車道內位置"].includes(name))] : driveRows(source.information, country());
      parts.push(el("dl", { class: "kv" }, rows.flatMap(([name, value, alert]) =>
        [el("dt", { text: name }), el("dd", { text: value, class: alert ? "alert" : "" })])));
      parts.push(el("label", { class: "drive-check" }, el("input", { type: "checkbox", id: "driveMarks", checked: marks,
        onchange: event => { marks = event.target.checked; } }), el("span", { text: "在畫面上標出看得到（細藍圈）和看不到（橘色虛線圈）的車" })));
    }
    parts.push(el("div", { class: "drive-actions" },
      el("button", { type: "button", id: "driveWatch", class: source.end ? "primary" : "", text: "結束並看重播", onclick: () => keep(true) }),
      el("button", { type: "button", id: "driveSave", text: "儲存重播", onclick: () => keep(false) }),
      el("button", { type: "button", id: "driveLeave", text: "不儲存離開", onclick: () => backToReplay(source) })));
    return parts;
  }

  // Rebuilt only when what it says changed, so that a button under the pointer stays put and a select stays open.
  function paint(parts) {
    const next = parts.map(node => node.outerHTML).join("") + [...parts].flatMap(node => [...node.querySelectorAll?.("input, select") ?? []])
      .map(input => input.value + input.checked).join("");
    if (next === built) return;
    const focused = panel.contains(document.activeElement) ? document.activeElement.id : null;
    const top = panel.scrollTop;
    panel.replaceChildren(...parts);
    built = next;
    panel.scrollTop = top;
    if (focused) panel.querySelector(`#${focused}`)?.focus();
  }

  function update() {
    if (setup && app.source !== setup.replay) { setup.abort?.abort(); setup = null; }
    const source = driving();
    entryButton.hidden = !(!setup && offer());
    entryButton.textContent = app.source?.again ? "再開一趟" : "駕駛一輛車";
    panel.hidden = !setup && !source;
    controls.hidden = !source || Boolean(source.end); // nothing is left to steer
    host.classList.toggle("is-manual-drive", Boolean(source));
    const small = Boolean(source && phone?.matches);
    if (!source) { infoOpen = menuOpen = false; painted = ""; }
    document.body.classList.toggle("is-phone-driving", small);
    document.body.classList.toggle("show-menu", small && menuOpen);
    strip.hidden = !small;
    if (small) {
      paintStrip(source);
      // The panel starts shut; an arrival or a lost drive opens it, for what to do next is there.
      panel.hidden = !(infoOpen || source.end || source.status === "error");
    }
    if (setup) paint(setupPanel());
    else if (source) {
      paint(drivePanel(source));
      byRoute.hidden = source.pedals;
      byWheel.hidden = !source.pedals;
      for (const name of ["left", "right", "brake", "throttle"]) {
        controls.querySelector(`#drive-${name}-hold`)?.classList.toggle("active", source.keys.has(name));
      }
      const target = source.control.mode === "target" ? speedText(source.control.speed_mps, country()) :
        source.control.mode === "pedal" ? (source.held === "brake" ? "煞車中" : "加速中") : "模擬代開";
      controls.querySelector("#driveTarget").textContent = target;
      controls.querySelector("#drive-slower").title = `目標速度減 ${STEP} ${speedUnit(country())}（−）`;
      controls.querySelector("#drive-faster").title = `目標速度加 ${STEP} ${speedUnit(country())}（＋）`;
      for (const node of controls.querySelectorAll("button")) node.disabled = Boolean(source.end) || source.status === "error";
      if (!source.pedals) lanes(source);
      for (const pedal of ["brake", "accelerate"]) controls.querySelector(`#drive-${pedal}`).classList.toggle("active", source.held === pedal);
    } else built = null;
  }
  entryButton.addEventListener("click", begin);

  // --- keys: ↑ ↓ held, + and − for the target, ← → change lane, [ ] move inside the lane, H hands back ------------
  const KEYS = { arrowup: "accelerate", arrowdown: "brake" };
  const STEERING = { arrowleft: "left", arrowright: "right", arrowup: "throttle", arrowdown: "brake" }; // with the wheel
  document.addEventListener("keydown", event => {
    const source = driving();
    if (!source || event.ctrlKey || event.metaKey || event.altKey || event.target.closest?.("input, select, textarea, [contenteditable]")) return;
    const key = event.key.toLowerCase();
    if (source.pedals) {
      if (!STEERING[key]) return;
      if (!event.repeat) after(s => s.hold(STEERING[key]))();
      event.preventDefault();
      return;
    }
    if (KEYS[key]) { if (!event.repeat) after(s => s.press(KEYS[key]))(); }
    else if (key === "+" || key === "=") after(s => s.nudge(1, country()))();
    else if (key === "-") after(s => s.nudge(-1, country()))();
    else if (key === "h") after(s => s.handBack())();
    else if (key === "arrowleft" || key === "arrowright") { if (!event.repeat) change(key === "arrowleft" ? "left" : "right"); }
    else if (key === "[" || key === "]") after(s => s.nudgeOffset(key === "[" ? 0.25 : -0.25))();
    else return;
    event.preventDefault(); // main.js leaves a handled key alone: the arrows must not step the run
  }, true);
  document.addEventListener("keyup", event => {
    const key = event.key.toLowerCase();
    if (driving()?.pedals) {
      if (STEERING[key]) after(s => s.letGo(STEERING[key]))();
    } else if (KEYS[key]) after(s => s.release(KEYS[key]))();
  }, true);
  // A key or finger let go while the page was not looking.
  const letGo = after(source => { source.release(); source.keys.clear(); });
  globalThis.addEventListener("blur", letGo);
  document.addEventListener("visibilitychange", letGo);

  return {
    update,
    // Rings in the scene: the ends to choose from, or what the driver sees.
    bands() {
      if (setup?.found) {
        const rows = (list, rgba, chosen) => list.map(row => ({ points: ring(row.point, row.id === chosen ? 5 : 3), width: row.id === chosen ? 1.8 : 0.7, rgba, lift: 0.15 }));
        return [...rows(setup.found.entries, ENTRY, setup.entry),
          ...rows(setup.found.exits.filter(row => setup.found.reach[setup.entry].includes(row.id)), EXIT, setup.exit)];
      }
      const source = driving();
      return source && marks ? visibilityBands(source.information) : [];
    },
    // A click on the scene while choosing: the nearest ring under the pointer. Returns whether the click was taken.
    pick(x, y) {
      if (!setup?.found) return false;
      let best = null;
      for (const [end, rows] of [["entry", setup.found.entries], ["exit", setup.found.exits]]) {
        for (const row of rows) {
          const point = renderer.project(row.point);
          const distance = point ? Math.hypot(point[0] - x, point[1] - y) : Infinity;
          if (distance <= PICK_PX && (!best || distance < best.distance)) best = { end, id: row.id, distance };
        }
      }
      if (best) choose(best.end, best.id);
      return true;
    },
  };
}
