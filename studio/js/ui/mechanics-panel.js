// The 「力學與感測圖」 panel (UI-8): charts read from the replay that is open in the Studio (collision curves, people hit by a vehicle, sensors
// against the weather). Design and data sources: docs/superpowers/specs/2026-12-08-ui8-mechanics-charts.md. Charts whose data the C++ core does
// not write are listed greyed with the reason. The data come from mechanics-data.js, the drawing from mechanics-charts.js.
import { SEVERITY } from "../sources/common.js";
import { speedFactor, speedUnit } from "../units.js";
import { svgDownloadHref } from "./experiment-charts.js";
import { accidentData, accidentSection } from "./accident-section.js";
import { el } from "./forms.js";
import { TRUST_NOTE } from "./icons.js";
import { bodySpeedSvg, collisionChartSvg, COLLISION_CHARTS, sensorScatterSvg, sensorTimelineSvg, SENSOR_X, SENSOR_Y, weatherTimelineSvg } from "./mechanics-charts.js";
import { collectFromSource, hasMargin, hasWeather, UNAVAILABLE_CHARTS } from "./mechanics-data.js";

export const CONTACT_KIND_LABELS = Object.freeze({ rear_end: "追撞", head_on: "對撞", side: "側撞", pedestrian: "撞及行人", object: "撞及障礙" });

const num = (value, digits = 1) => (Number.isFinite(value) ? value.toFixed(digits) : "—");

// A chart that cannot be drawn today: greyed, with the reason and what the core would have to write.
export function unavailableCard(item) {
  return el("div", { class: "mech-unavailable", "aria-disabled": "true", role: "note", dataset: { chart: item.id } },
    el("strong", {}, item.title), el("p", {}, `目前沒有：${item.reason}`), el("small", {}, `要做出這張圖，${item.needs}。`));
}

// What the panel can say about a source before reading it: null means it can be read.
export function sourceProblem(source) {
  if (!source) return "還沒有開啟任何場景。請先開啟一份重播檔（例如實驗結果裡的「開啟重播」）。";
  if (source.kind !== "replay" || !source.frames?.length) return "這些圖要讀整份重播，目前開啟的不是重播檔（即時沙盒與串流沒有保留整段紀錄）。請先開啟一份重播檔，例如實驗結果裡的「開啟重播」。";
  return null;
}

export class MechanicsPanel {
  constructor(host, { getSource, getCountry = () => null, plain = text => text, title = source => source.name ?? "重播", toast }) {
    this.host = host;
    this.getSource = getSource;
    this.getCountry = getCountry;
    this.plain = plain;
    this.sourceName = title; // this.title is the heading build() makes
    this.toast = toast;
    this.cache = null; // { source, data }
    this.generation = 0;
    this.contactIndex = 0;
    this.sensorX = "rain_mm_h";
    this.sensorY = "farthest_m";
    this.build();
  }

  build() {
    this.title = el("h2", { class: "exr-title", text: "力學與感測圖" });
    this.status = el("span", { class: "exp-status", role: "status" });
    this.close = el("button", { type: "button", class: "exr-close", "aria-label": "關閉力學與感測圖", text: "← 返回", onclick: () => this.hide() });
    this.body = el("div", { class: "exr-body mech-body" });
    this.host.replaceChildren(el("div", { class: "exr-head" }, this.title, this.status, el("span", { class: "exr-spacer" }), this.close, el("p", { class: "trust-note", text: TRUST_NOTE })), this.body);
    this.host.addEventListener("keydown", event => {
      if (event.key === "Escape") this.hide();
    });
  }

  async show() {
    this.host.hidden = false;
    this.close.focus();
    await this.load();
  }

  hide() {
    this.generation += 1;
    this.host.hidden = true;
  }

  async load() {
    const generation = ++this.generation;
    const source = this.getSource();
    const problem = sourceProblem(source);
    if (problem) {
      this.status.textContent = "";
      this.body.replaceChildren(el("p", { class: "mech-empty", role: "status", text: problem }), ...UNAVAILABLE_CHARTS.map(unavailableCard));
      return;
    }
    if (this.cache?.source !== source) {
      this.body.replaceChildren(el("p", { class: "mech-empty", role: "status", text: "正在讀取整份重播…" }));
      const data = await collectFromSource(source, {
        isCancelled: () => generation !== this.generation,
        onProgress: (done, total) => { if (generation === this.generation) this.status.textContent = `讀取 ${done} / ${total} 格`; },
      }).catch(error => ({ error }));
      if (generation !== this.generation || data === null) return;
      if (data.error) {
        this.status.textContent = "";
        this.body.replaceChildren(el("p", { class: "mech-empty", role: "alert", text: `讀取重播失敗：${data.error.message}` }));
        return;
      }
      // A second pass over every frame: on a long run it takes a while, and says so.
      this.body.replaceChildren(el("p", { class: "mech-empty", role: "status", text: "正在整理事故資料…" }));
      const accidents = await accidentData(source, { isCancelled: () => generation !== this.generation,
        onProgress: (done, total) => { if (generation === this.generation) this.status.textContent = `整理事故 ${done} / ${total} 格`; } }).catch(() => null);
      if (generation !== this.generation) return;
      this.cache = { source, data, accidents };
      this.contactIndex = 0;
    }
    this.status.textContent = `${this.sourceName(this.cache.source)}・${this.cache.data.frameCount} 格・${num(this.cache.data.duration_s)} s`;
    this.render();
  }

  render() {
    const { data } = this.cache;
    const { accidents } = this.cache;
    this.body.replaceChildren(...(accidents ? [accidentSection(accidents)] : []), this.collisionSection(data), this.peopleSection(data), this.sensorSection(data));
  }

  // `file` is the chart as downloaded: in the data's own units.
  chart(svg, name, file = svg) {
    const holder = el("div", { class: "exr-svg mech-chart" });
    // The chart builders escape every text they embed, so their strings can be parsed as markup.
    holder.innerHTML = svg;
    return el("figure", { class: "mech-figure" }, holder, el("a", { class: "button-link exr-svg-download", download: `${name}.svg`, href: svgDownloadHref(file), text: "下載 SVG" }));
  }

  speed(mps) {
    const country = this.getCountry();
    return `${num(mps * speedFactor("m/s", country))} ${speedUnit(country)}`;
  }

  // --- chart 1 -------------------------------------------------------------------------------------------------

  collisionSection(data) {
    const section = el("section", { class: "mech-section", "aria-label": "單次碰撞的減速度與位移" }, el("h3", {}, "單次碰撞：速度、減速度與位移"));
    if (!data.contacts.length) {
      section.append(el("p", { class: "mech-empty", role: "status", text: "這份重播沒有碰撞（沒有 contact 事件），所以沒有碰撞曲線可畫。" }));
      return section;
    }
    if (this.contactIndex >= data.contacts.length) this.contactIndex = 0;
    const select = el("select", { class: "mech-contact", "aria-label": "選擇哪一次碰撞", onchange: event => {
      this.contactIndex = Number(event.target.value);
      this.render();
    } }, data.contacts.map(contact => el("option", { value: String(contact.index),
      text: `第 ${contact.index + 1} 次・${CONTACT_KIND_LABELS[contact.kind] ?? "碰撞"}・${contact.ids.map(id => this.plain(id)).join(" × ")}・${num(contact.time_s, 2)} s` })));
    select.value = String(this.contactIndex);
    const contact = data.contacts[this.contactIndex];
    const curves = data.curves[this.contactIndex];
    const spacing = curves.participants.map(item => item.frame_spacing_s).find(Number.isFinite);
    section.append(el("label", { class: "field" }, el("span", {}, "哪一次碰撞"), select));
    for (const chart of ["speed", "decel", "disp"]) {
      section.append(el("h4", {}, COLLISION_CHARTS[chart].title), ...(COLLISION_CHARTS[chart].note ? [el("p", { class: "hint", text: COLLISION_CHARTS[chart].note })] : []), this.chart(collisionChartSvg({ curves, chart, country: this.getCountry(), plain: this.plain }), `collision-${this.contactIndex + 1}-${chart}`, collisionChartSvg({ curves, chart })));
    }
    const peaks = curves.participants.filter(item => Number.isFinite(item.peak_decel_mps2)).map(item => `${this.plain(item.id)}：${num(item.peak_decel_mps2)} m/s²（約 ${num(item.peak_decel_mps2 / 9.80665)} g）`);
    section.append(el("p", { class: "hint", text: `減速度是由相鄰兩格的速度差算出的，核心沒有直接輸出加速度。這份重播的格距約 ${spacing ? `${num(spacing, 2)} s` : "（無法判斷）"}，一次撞擊實際很短，尖峰會被平均在一格裡，所以請以下表核心自己記錄的速度變化為準。`
      + (peaks.length ? `　一格平均的最大減速度：${peaks.join("；")}。` : "") }));
    const rows = [
      ["型式", CONTACT_KIND_LABELS[contact.kind] ?? contact.kind ?? "—"],
      ["接近速度", Number.isFinite(contact.closing_speed_mps) ? `${this.speed(contact.closing_speed_mps)}（${num(contact.closing_speed_mps)} m/s）` : "—"],
      ["相對速度", Number.isFinite(contact.relative_speed_mps) ? this.speed(contact.relative_speed_mps) : "—"],
      ["吸收的能量", Number.isFinite(contact.dissipated_energy_j) ? `${num(contact.dissipated_energy_j / 1000)} kJ` : "—"],
      ["損壞嚴重度", SEVERITY[contact.severity] ?? contact.severity ?? "—"],
      ...contact.ids.map((id, index) => {
        const damage = contact.damage[index];
        return [`${index === 0 ? "甲" : "乙"}：${this.plain(id)}`, damage ? `核心記錄的速度變化 Δv ${num(damage.delta_v_mps)} m/s；凹陷 ${num((damage.crush_m ?? NaN) * 100, 0)} cm${damage.disabled ? "；失去行駛能力" : ""}` : "沒有損壞資料（例如行人）"];
      }),
    ];
    section.append(el("h4", {}, "核心記錄的撞擊量"), el("dl", { class: "exr-source mech-facts" }, rows.flatMap(([name, value]) => [el("dt", { text: name }), el("dd", { text: value })])));
    section.append(el("h4", {}, "輪胎滑移"), unavailableCard(UNAVAILABLE_CHARTS.find(item => item.id === "tyre_slip")));
    return section;
  }

  // --- chart 3 -------------------------------------------------------------------------------------------------

  peopleSection(data) {
    const section = el("section", { class: "mech-section", "aria-label": "行人與騎士受撞量測" }, el("h3", {}, "行人與騎士：受撞量測"));
    if (!data.people.length) section.append(el("p", { class: "mech-empty", role: "status", text: "這份重播沒有行人或騎士被車撞到。" }));
    for (const person of data.people) {
      const facts = person.kind === "pedestrian" ? [
        ["被撞時的接近速度", Number.isFinite(person.closing_speed_mps) ? this.speed(person.closing_speed_mps) : "—"],
        ["人體的最高速度", Number.isFinite(person.body_peak_speed_mps) ? `${this.speed(person.body_peak_speed_mps)}（核心的整段峰值）` : "—"],
        ["被撞後水平移動", Number.isFinite(person.moved_m) ? `${num(person.moved_m)} m` : "—"],
        ["停穩所需時間", person.rest_s === null ? "重播結束前還沒停穩" : `${num(person.rest_s, 2)} s`],
        ["車輛一方的速度變化 Δv", Number.isFinite(person.vehicle_delta_v_mps) ? `${num(person.vehicle_delta_v_mps)} m/s` : "—"],
      ] : [
        ["結果", person.outcome_label ?? "—"],
        ["被撞時的接近速度", Number.isFinite(person.closing_speed_mps) ? this.speed(person.closing_speed_mps) : "—"],
        ["滯空時間", person.separated ? (Number.isFinite(person.airtime_s) ? `${num(person.airtime_s, 2)} s` : "—") : "沒有離車，沒有滯空"],
        ["離車後水平移動", person.separated && Number.isFinite(person.moved_m) ? `${num(person.moved_m)} m` : "—"],
        ["停穩所需時間", !person.separated ? "沒有離車" : person.rest_s === null ? "重播結束前還沒停穩" : `${num(person.rest_s, 2)} s`],
        ["車輛一方的速度變化 Δv", Number.isFinite(person.vehicle_delta_v_mps) ? `${num(person.vehicle_delta_v_mps)} m/s` : "—"],
      ];
      section.append(el("h4", {}, person.kind === "rider" ? `騎士：${this.plain(person.bike_id)}${person.struck_by ? `（被 ${this.plain(person.struck_by)} 撞）` : ""}` : `行人：${this.plain(person.id)}${person.struck_by ? `（被 ${this.plain(person.struck_by)} 撞）` : ""}`),
        el("dl", { class: "exr-source mech-facts" }, facts.flatMap(([name, value]) => [el("dt", { text: name }), el("dd", { text: value })])));
    }
    if (data.people.some(person => person.curve.length)) section.append(el("h4", {}, "被撞者的速度"), this.chart(bodySpeedSvg({ people: data.people, country: this.getCountry(), plain: this.plain }), "struck-person-speed", bodySpeedSvg({ people: data.people })));
    section.append(el("p", { class: "hint", text: "核心沒有傷害指標，這裡只列核心真的有算的量。「損壞嚴重度」是車輛損壞的等級，不是人的傷害。移動距離是兩個重播位置的差，不是核心直接報的拋出距離。" }));
    for (const item of UNAVAILABLE_CHARTS.filter(entry => entry.id !== "tyre_slip")) section.append(unavailableCard(item));
    return section;
  }

  // --- chart 4 -------------------------------------------------------------------------------------------------

  sensorSection(data) {
    const section = el("section", { class: "mech-section", "aria-label": "感測器偵測距離對天氣" }, el("h3", {}, "感測器：偵測距離對天氣"));
    if (!data.sensors.some(sensor => sensor.scans.length)) {
      section.append(el("p", { class: "mech-empty", role: "status", text: "這份重播沒有感測器資料（沒有雷達或光達的掃描），所以沒有偵測距離可畫。" }));
      return section;
    }
    const fog = data.sensors.some(sensor => sensor.scans.some(scan => scan.fog_per_m > 0));
    const margin = hasMargin(data.sensors);
    if (this.sensorX === "fog_per_m" && !fog) this.sensorX = "rain_mm_h";
    if (this.sensorY === "margin_db" && !margin) this.sensorY = "farthest_m";
    const pick = (label, current, entries, onchange) => {
      const select = el("select", { "aria-label": label, onchange: event => onchange(event.target.value) },
        entries.map(([value, text, off]) => el("option", { value, text, disabled: off ? true : null })));
      select.value = current;
      return el("label", { class: "field" }, el("span", {}, label), select);
    };
    const weather = hasWeather(data.sensors);
    section.append(el("div", { class: "exr-controls" },
      pick("X 軸（天氣）", this.sensorX, [["rain_mm_h", SENSOR_X.rain_mm_h.title], ["fog_per_m", fog ? SENSOR_X.fog_per_m.title : `${SENSOR_X.fog_per_m.title}（這份重播沒有局部霧區）`, !fog]],
        value => { this.sensorX = value; this.render(); }),
      pick("Y 軸（偵測）", this.sensorY, [["farthest_m", SENSOR_Y.farthest_m.title], ["margin_db", margin ? SENSOR_Y.margin_db.title : `${SENSOR_Y.margin_db.title}（這份重播的雷達沒有輸出）`, !margin]],
        value => { this.sensorY = value; this.render(); })));
    section.append(el("h4", {}, "對天氣"), this.chart(sensorScatterSvg({ sensors: data.sensors, xKey: this.sensorX, yKey: this.sensorY }), "sensor-vs-weather"));
    if (!weather) section.append(el("p", { class: "hint", text: "這份重播沒有天氣資料，所以沒有「對天氣」的圖；下面仍可看對時間的偵測距離。" }));
    section.append(el("h4", {}, "對時間"), this.chart(sensorTimelineSvg({ sensors: data.sensors }), "sensor-vs-time"));
    if (weather) {
      section.append(this.chart(weatherTimelineSvg({ sensors: data.sensors, key: "rain_mm_h" }), "weather-rain-vs-time"));
      if (fog) section.append(this.chart(weatherTimelineSvg({ sensors: data.sensors, key: "fog_per_m" }), "weather-fog-vs-time"));
    }
    const notes = ["核心沒有直接輸出「偵測距離」，這裡畫的是每次掃描收到的最遠「真實目標」回波；雨雜波與霧散射不是目標，不算。",
      "「沒看到目標」可能是目標不在視野裡，也可能被天氣遮住，圖上分不出來；請搭配偵測餘裕與天氣一起看。",
      "雨量依核心的規則算在感測器所在位置（局部氣象區內取最大雨量；遮蔽區內不吃全域雨量）。核心沒有把全域的霧寫進重播，所以霧只含局部霧區。"];
    for (const text of notes) section.append(el("p", { class: "hint", text }));
    const lost = data.sensors.filter(sensor => sensor.unavailable > 0).map(sensor => `${this.plain(sensor.id)}：${sensor.unavailable} 次`);
    if (lost.length) section.append(el("p", { class: "hint", text: `因支架受損或無法取樣而沒有資料的掃描（不畫點）：${lost.join("；")}。` }));
    if (data.sensors.some(sensor => sensor.no_position)) section.append(el("p", { class: "hint", text: `有感測器沒有位置資料，雨量只算全域值：${data.sensors.filter(sensor => sensor.no_position).map(sensor => sensor.id).join("、")}。` }));
    return section;
  }
}
