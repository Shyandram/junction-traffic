// canonicalJson (studio/lab/provenance.mjs) for a value that came out of JSON.parse, so without undefined, NaN or toJSON: the same
// text, sooner. Every frame of the native core is hashed as this text, and at a real place that is the largest part of a step
// that Node itself spends (port/measure/av_speed.py).
export function canonicalText(value) {
  if (typeof value === "number") return `${value}`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  let text = "", comma = "";
  if (Array.isArray(value)) {
    for (const item of value) {
      text += comma + canonicalText(item);
      comma = ",";
    }
    return `[${text}]`;
  }
  for (const key of Object.keys(value).sort()) {
    text += `${comma}${JSON.stringify(key)}:${canonicalText(value[key])}`;
    comma = ",";
  }
  return `{${text}}`;
}
