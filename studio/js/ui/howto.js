import { el } from "./forms.js";

// 怎麼用: the start page's plain-words guide. The steps are plain text and always shown; the short clips come from
// media/clips.json and are optional (a missing list or a missing clip file leaves the text steps standing).
export const HOWTO_STEPS = [
  ["Choose a scene", "Open a built-in example or choose a location."],
  ["Watch", "Play, pan, zoom and select vehicles to inspect them."],
  ["Review", "Drag the timeline to revisit a moment."],
  ["Change inputs", "Use Settings to adjust demand and weather."],
  ["Design", "Draw roads, set signals and run your scene."],
  ["Drive", "Open a location and take control of a vehicle."],
];

export function clipList(data) {
  const clips = Array.isArray(data?.clips) ? data.clips : [];
  return clips.filter(clip => clip && typeof clip.id === "string" && typeof clip.file === "string" && typeof clip.title === "string");
}

// The clips of the how-to guide: the CARLA clips (group "carla") are for the landing page and stay out of it.
export function howtoClipList(data) {
  return clipList(data).filter(clip => clip.group !== "carla");
}

function clipCard(clip) {
  const media = el("div", { class: "howto-media" });
  const note = el("p", { class: "howto-clip-error hint", role: "status", hidden: true });
  const play = el("button", { type: "button", class: "howto-play", "aria-label": `Play ${clip.title}`, title: "Play silent clip" },
    clip.poster ? el("img", { src: clip.poster, alt: "", loading: "lazy" }) : null, el("span", { class: "howto-play-icon", "aria-hidden": "true", text: "▶" }));
  const fail = () => {
    media.replaceChildren(play);
    note.textContent = "Video unavailable.";
    note.hidden = false;
  };
  if (clip.poster) play.querySelector("img").addEventListener("error", event => event.target.remove());
  play.addEventListener("click", () => {
    note.hidden = true;
    const video = el("video", { controls: true, muted: true, playsinline: true, preload: "metadata", poster: clip.poster ?? "", "aria-label": clip.title });
    video.muted = true;
    // With <source> children the failure is reported on the last source, not on the video.
    const sources = [el("source", { src: clip.file, type: clip.type ?? "video/webm" }), ...(clip.mp4 ? [el("source", { src: clip.mp4, type: "video/mp4" })] : [])];
    sources.at(-1).addEventListener("error", fail, { once: true });
    video.addEventListener("error", fail, { once: true });
    video.append(...sources);
    media.replaceChildren(video);
    video.play().catch(() => { /* the controls stay; the user can press play */ });
  });
  media.append(play);
  const length = clip.seconds ? ` · ${clip.seconds} s` : "";
  return el("li", { class: "howto-clip", dataset: { clip: clip.id } }, media,
    el("strong", { text: clip.title }), el("span", { text: `${clip.caption ?? ""}${length}` }), note);
}

// `steps` replaces the text steps (the static site lists the ones that work there).
export async function mountHowto(host, { fetchJson = url => fetch(url).then(response => (response.ok ? response.json() : null)), steps: stepList = HOWTO_STEPS } = {}) {
  const steps = el("ol", { class: "howto-steps" }, stepList.map(([name, text]) => el("li", {}, el("b", { text: name }), ` ${text}`)));
  const clips = el("ul", { class: "howto-clips", "aria-label": "Archived walkthroughs", hidden: true });
  host.replaceChildren(steps, clips);
  const data = await fetchJson("media/clips.json").catch(() => null);
  const titles = {
    "explain-pipeline": "From map to replay", "explain-scales": "Three traffic scales",
    "real-place": "Open a location", "draw-road": "Design a junction", "region-select": "Select a region",
    "custom-traffic": "Change traffic", "replay-inspector": "Inspect a replay", "lab-sweep": "Parameter sweeps",
  };
  const list = howtoClipList(data).map(clip => titles[clip.id]
    ? { ...clip, title: titles[clip.id], caption: "Archive · Chinese video" } : clip);
  clips.replaceChildren(...list.map(clipCard));
  clips.hidden = !list.length;
  return { steps, clips, count: list.length };
}
