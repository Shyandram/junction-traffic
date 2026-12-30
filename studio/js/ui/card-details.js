// What the selection card shows of a thing: raw map ids are kept, under 詳細資料, and the own car is 你的車.
const RAW = /osm:/u;
const own = text => (typeof text === "string" ? text.replace(/(^|[^\w-])ego(?![\w-])/gu, "$1你的車") : text);

// content: { title, rows, footnotes }; laneName(id) -> the lane as a person reads it, or null.
export function splitDetails(content, laneName = () => null) {
  const rows = [], details = [];
  for (const [name, value, alert] of content.rows ?? []) {
    if (name === "編號" && value === "ego") details.push(["代號", value]); // 你的車 on the card; the id is still there to look up
    if (!RAW.test(String(value))) { rows.push([name, own(value), alert].slice(0, alert === undefined ? 2 : 3)); continue; }
    const named = laneName(String(value));
    if (named) rows.push([name, named]);
    details.push([name, String(value)]);
  }
  const footnotes = [];
  for (const text of content.footnotes ?? []) (RAW.test(text) ? details.push(["附註", text]) : footnotes.push(own(text)));
  let title = own(content.title);
  if (RAW.test(title ?? "")) {
    details.unshift(["編號", title]);
    title = title.replace(/\s*osm:\S+/gu, "");
  }
  return { ...content, title, rows, footnotes, details };
}

// 詳細資料 as it is listed: a road or movement by its name with the map id kept for hovering, and each thing once.
export function tidy(details, words = text => text, laneName = () => null) {
  const out = [];
  for (const [name, value, raw] of details) {
    const id = RAW.test(String(value)) ? String(value) : raw;
    const said = RAW.test(String(value)) ? laneName(String(value)) ?? words(String(value)) : value;
    const same = out.find(row => row[0] === name && (row[1] === said || (id && !row[2] && !RAW.test(String(row[1])))));
    if (!same) out.push(id && said !== id ? [name, said, id] : [name, said]);
    else if (id && !same[2]) same.push(id);
  }
  return out;
}

// A vehicle's card shows three lines: what is wanted first. The rest goes under 詳細資料, not behind a scroll.
const FIRST = ["速度", "狀態", "等待原因"];
export function glance(content) {
  if (!content.rows.some(([name]) => name === "速度")) return content;
  const rows = FIRST.flatMap(name => content.rows.filter(row => row[0] === name));
  return { ...content, rows, stacked: false, details: [...content.rows.filter(row => !FIRST.includes(row[0])).map(([name, value]) => [name, value]), ...(content.details ?? [])] };
}
