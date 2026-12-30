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

export const CONTACT_KIND_LABELS = Object.freeze({ rear_end: "Rear-end", head_on: "Head-on", side: "Side", pedestrian: "Pedestrian", object: "Obstacle" });

const num = (value, digits = 1) => (Number.isFinite(value) ? value.toFixed(digits) : "—");

// A chart that cannot be drawn today: greyed, with the reason and what the core would have to write.
export function unavailableCard(item) {
  return el("div", { class: "mech-unavailable", "aria-disabled": "true", role: "note", dataset: { chart: item.id } },
    el("strong", {}, item.title), el("p", {}, `Unavailable · ${item.reason}`), el("small", {}, `${item.needs}.`));
}

// What the panel can say about a source before reading it: null means it can be read.
export function sourceProblem(source) {
  if (!source) return "Open a recording to see the charts.";
  if (source.kind !== "replay" || !source.frames?.length) return "Charts require a complete replay.";
  return null;
}

export class MechanicsPanel {
  constructor(host, { getSource, getCountry = () => null, plain = text => text, title = source => source.name ?? "Replay", toast }) {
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
    this.title = el("h2", { class: "exr-title", text: "Mechanics and sensors" });
    this.status = el("span", { class: "exp-status", role: "status" });
    this.close = el("button", { type: "button", class: "exr-close", "aria-label": "Close charts", text: "← Back", onclick: () => this.hide() });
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
      this.body.replaceChildren(el("p", { class: "mech-empty", role: "status", text: "Reading frames…" }));
      const data = await collectFromSource(source, {
        isCancelled: () => generation !== this.generation,
        onProgress: (done, total) => { if (generation === this.generation) this.status.textContent = `Reading ${done} / ${total} frames`; },
      }).catch(error => ({ error }));
      if (generation !== this.generation || data === null) return;
      if (data.error) {
        this.status.textContent = "";
        this.body.replaceChildren(el("p", { class: "mech-empty", role: "alert", text: `Replay error · ${data.error.message}` }));
        return;
      }
      // A second pass over every frame: on a long run it takes a while, and says so.
      this.body.replaceChildren(el("p", { class: "mech-empty", role: "status", text: "Preparing incident data…" }));
      const accidents = await accidentData(source, { isCancelled: () => generation !== this.generation,
        onProgress: (done, total) => { if (generation === this.generation) this.status.textContent = `Processing ${done} / ${total} frames`; } }).catch(() => null);
      if (generation !== this.generation) return;
      this.cache = { source, data, accidents };
      this.contactIndex = 0;
    }
    this.status.textContent = `${this.sourceName(this.cache.source)}・${this.cache.data.frameCount} frames・${num(this.cache.data.duration_s)} s`;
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
    return el("figure", { class: "mech-figure" }, holder, el("a", { class: "button-link exr-svg-download", download: `${name}.svg`, href: svgDownloadHref(file), text: "Download SVG" }));
  }

  speed(mps) {
    const country = this.getCountry();
    return `${num(mps * speedFactor("m/s", country))} ${speedUnit(country)}`;
  }

  // --- chart 1 -------------------------------------------------------------------------------------------------

  collisionSection(data) {
    const section = el("section", { class: "mech-section", "aria-label": "Deceleration and displacement" }, el("h3", {}, "Impact speed, deceleration and displacement"));
    if (!data.contacts.length) {
      section.append(el("p", { class: "mech-empty", role: "status", text: "No contacts in this replay." }));
      return section;
    }
    if (this.contactIndex >= data.contacts.length) this.contactIndex = 0;
    const select = el("select", { class: "mech-contact", "aria-label": "Choose a collision", onchange: event => {
      this.contactIndex = Number(event.target.value);
      this.render();
    } }, data.contacts.map(contact => el("option", { value: String(contact.index),
      text: `Contact ${contact.index + 1}・${CONTACT_KIND_LABELS[contact.kind] ?? "Collision"}・${contact.ids.map(id => this.plain(id)).join(" × ")}・${num(contact.time_s, 2)} s` })));
    select.value = String(this.contactIndex);
    const contact = data.contacts[this.contactIndex];
    const curves = data.curves[this.contactIndex];
    const spacing = curves.participants.map(item => item.frame_spacing_s).find(Number.isFinite);
    section.append(el("label", { class: "field" }, el("span", {}, "Contact"), select));
    for (const chart of ["speed", "decel", "disp"]) {
      section.append(el("h4", {}, COLLISION_CHARTS[chart].title), ...(COLLISION_CHARTS[chart].note ? [el("p", { class: "hint", text: COLLISION_CHARTS[chart].note })] : []), this.chart(collisionChartSvg({ curves, chart, country: this.getCountry(), plain: this.plain }), `collision-${this.contactIndex + 1}-${chart}`, collisionChartSvg({ curves, chart })));
    }
    const peaks = curves.participants.filter(item => Number.isFinite(item.peak_decel_mps2)).map(item => `${this.plain(item.id)} · ${num(item.peak_decel_mps2)} m/s² (about ${num(item.peak_decel_mps2 / 9.80665)} g)`);
    section.append(el("p", { class: "hint", text: `Deceleration is derived from successive frames spaced about ${spacing ? `${num(spacing, 2)} s` : "Unknown"}. Short impacts are averaged across frames. Use the recorded delta-v below.`
      + (peaks.length ? ` Peak frame-average deceleration · ${peaks.join("；")}.` : "") }));
    const rows = [
      ["Type", CONTACT_KIND_LABELS[contact.kind] ?? contact.kind ?? "—"],
      ["Closing speed", Number.isFinite(contact.closing_speed_mps) ? `${this.speed(contact.closing_speed_mps)}（${num(contact.closing_speed_mps)} m/s)` : "—"],
      ["Relative speed", Number.isFinite(contact.relative_speed_mps) ? this.speed(contact.relative_speed_mps) : "—"],
      ["Energy absorbed", Number.isFinite(contact.dissipated_energy_j) ? `${num(contact.dissipated_energy_j / 1000)} kJ` : "—"],
      ["Severity", SEVERITY[contact.severity] ?? contact.severity ?? "—"],
      ...contact.ids.map((id, index) => {
        const damage = contact.damage[index];
        return [`${index === 0 ? "A" : "B"} · ${this.plain(id)}`, damage ? `Recorded Δv ${num(damage.delta_v_mps)} m/s, crush ${num((damage.crush_m ?? NaN) * 100, 0)} cm${damage.disabled ? " · Disabled" : ""}` : "No damage data available."];
      }),
    ];
    section.append(el("h4", {}, "Recorded impact measurements"), el("dl", { class: "exr-source mech-facts" }, rows.flatMap(([name, value]) => [el("dt", { text: name }), el("dd", { text: value })])));
    section.append(el("h4", {}, "Tyre slip"), unavailableCard(UNAVAILABLE_CHARTS.find(item => item.id === "tyre_slip")));
    return section;
  }

  // --- chart 3 -------------------------------------------------------------------------------------------------

  peopleSection(data) {
    const section = el("section", { class: "mech-section", "aria-label": "Pedestrian and rider impact measurements" }, el("h3", {}, "Pedestrian and rider impacts"));
    if (!data.people.length) section.append(el("p", { class: "mech-empty", role: "status", text: "No pedestrian or rider impacts recorded." }));
    for (const person of data.people) {
      const facts = person.kind === "pedestrian" ? [
        ["Closing speed at impact", Number.isFinite(person.closing_speed_mps) ? this.speed(person.closing_speed_mps) : "—"],
        ["Peak body speed", Number.isFinite(person.body_peak_speed_mps) ? `${this.speed(person.body_peak_speed_mps)} (run peak)` : "—"],
        ["Horizontal displacement", Number.isFinite(person.moved_m) ? `${num(person.moved_m)} m` : "—"],
        ["Time to rest", person.rest_s === null ? "Still moving at end of replay" : `${num(person.rest_s, 2)} s`],
        ["Vehicle delta-v", Number.isFinite(person.vehicle_delta_v_mps) ? `${num(person.vehicle_delta_v_mps)} m/s` : "—"],
      ] : [
        ["Outcome", person.outcome_label ?? "—"],
        ["Closing speed at impact", Number.isFinite(person.closing_speed_mps) ? this.speed(person.closing_speed_mps) : "—"],
        ["Air time", person.separated ? (Number.isFinite(person.airtime_s) ? `${num(person.airtime_s, 2)} s` : "—") : "No separation"],
        ["Horizontal travel after separation", person.separated && Number.isFinite(person.moved_m) ? `${num(person.moved_m)} m` : "—"],
        ["Time to rest", !person.separated ? "No separation" : person.rest_s === null ? "Still moving at end of replay" : `${num(person.rest_s, 2)} s`],
        ["Vehicle delta-v", Number.isFinite(person.vehicle_delta_v_mps) ? `${num(person.vehicle_delta_v_mps)} m/s` : "—"],
      ];
      section.append(el("h4", {}, person.kind === "rider" ? `Rider · ${this.plain(person.bike_id)}${person.struck_by ? ` (struck by ${this.plain(person.struck_by)})` : ""}` : `Pedestrian · ${this.plain(person.id)}${person.struck_by ? ` (struck by ${this.plain(person.struck_by)})` : ""}`),
        el("dl", { class: "exr-source mech-facts" }, facts.flatMap(([name, value]) => [el("dt", { text: name }), el("dd", { text: value })])));
    }
    if (data.people.some(person => person.curve.length)) section.append(el("h4", {}, "Body speed"), this.chart(bodySpeedSvg({ people: data.people, country: this.getCountry(), plain: this.plain }), "struck-person-speed", bodySpeedSvg({ people: data.people })));
    section.append(el("p", { class: "hint", text: "No injury metric is available. Treat these values as motion data only." }));
    for (const item of UNAVAILABLE_CHARTS.filter(entry => entry.id !== "tyre_slip")) section.append(unavailableCard(item));
    return section;
  }

  // --- chart 4 -------------------------------------------------------------------------------------------------

  sensorSection(data) {
    const section = el("section", { class: "mech-section", "aria-label": "Sensor range and weather" }, el("h3", {}, "Sensor detection range"));
    if (!data.sensors.some(sensor => sensor.scans.length)) {
      section.append(el("p", { class: "mech-empty", role: "status", text: "No sensor data." }));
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
      pick("Weather (X)", this.sensorX, [["rain_mm_h", SENSOR_X.rain_mm_h.title], ["fog_per_m", fog ? SENSOR_X.fog_per_m.title : `${SENSOR_X.fog_per_m.title}（這份重播沒有局部霧區)`, !fog]],
        value => { this.sensorX = value; this.render(); }),
      pick("Detection (Y)", this.sensorY, [["farthest_m", SENSOR_Y.farthest_m.title], ["margin_db", margin ? SENSOR_Y.margin_db.title : `${SENSOR_Y.margin_db.title} (unavailable)`, !margin]],
        value => { this.sensorY = value; this.render(); })));
    section.append(el("h4", {}, "By weather"), this.chart(sensorScatterSvg({ sensors: data.sensors, xKey: this.sensorX, yKey: this.sensorY }), "sensor-vs-weather"));
    if (!weather) section.append(el("p", { class: "hint", text: "Weather unavailable." }));
    section.append(el("h4", {}, "By time"), this.chart(sensorTimelineSvg({ sensors: data.sensors }), "sensor-vs-time"));
    if (weather) {
      section.append(this.chart(weatherTimelineSvg({ sensors: data.sensors, key: "rain_mm_h" }), "weather-rain-vs-time"));
      if (fog) section.append(this.chart(weatherTimelineSvg({ sensors: data.sensors, key: "fog_per_m" }), "weather-fog-vs-time"));
    }
    const notes = ["Detection range reflects observed targets in this scene.",
      "A missing return may mean there was no target in view.",
      "Rain follows the core weather model."];
    for (const text of notes) section.append(el("p", { class: "hint", text }));
    const lost = data.sensors.filter(sensor => sensor.unavailable > 0).map(sensor => `${this.plain(sensor.id)} · ${sensor.unavailable} scans`);
    if (lost.length) section.append(el("p", { class: "hint", text: `Skipped scans with missing data · ${lost.join("；")}.` }));
    if (data.sensors.some(sensor => sensor.no_position)) section.append(el("p", { class: "hint", text: `Global rainfall used for sensors without locations · ${data.sensors.filter(sensor => sensor.no_position).map(sensor => sensor.id).join("、")}.` }));
    return section;
  }
}
