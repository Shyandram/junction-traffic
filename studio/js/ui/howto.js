import { el } from "./forms.js";

// 怎麼用: the start page's plain-words guide. The steps are plain text and always shown; the short clips come from
// media/clips.json and are optional (a missing list or a missing clip file leaves the text steps standing).
export const HOWTO_STEPS = [
  ["選場景", "按「開啟範例場景」挑一個，或在右邊搜尋城市、路口，用真實道路建立場景。"],
  ["看模擬", "按 ▶ 播放。拖曳移動畫面、滾輪縮放，點一台車，旁邊的小卡片會顯示它的速度與位置。"],
  ["回頭看", "拖時間軸可以回到任何一刻；時間軸上的小菱形是碰撞、閃車等事件，點一下跳過去。"],
  ["改車流", "真實地點：按「調整車流與設定」改車流量、機車比例，再按「預覽場景」和「執行場景」。範例場景：按「先設定」。"],
  ["自己畫", "「畫路」裡的「自己畫路」可以畫一條路或路口，按「模擬」執行；「地點」裡的「框選地圖」可以框出一片真實街區。"],
  ["自己開車", "打開下面的真實地點，按「執行場景」，重播開啟後按左下角「駕駛一輛車」。"],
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
  const play = el("button", { type: "button", class: "howto-play", "aria-label": `播放短片：${clip.title}`, title: "播放短片（沒有聲音）" },
    clip.poster ? el("img", { src: clip.poster, alt: "", loading: "lazy" }) : null, el("span", { class: "howto-play-icon", "aria-hidden": "true", text: "▶" }));
  const fail = () => {
    media.replaceChildren(play);
    note.textContent = "這支短片的檔案找不到。請照上面的文字步驟操作。";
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
  const length = clip.seconds ? `（約 ${clip.seconds} 秒）` : "";
  return el("li", { class: "howto-clip", dataset: { clip: clip.id } }, media,
    el("strong", { text: clip.title }), el("span", { text: `${clip.caption ?? ""}${length}` }), note);
}

// `steps` replaces the text steps (the static site lists the ones that work there).
export async function mountHowto(host, { fetchJson = url => fetch(url).then(response => (response.ok ? response.json() : null)), steps: stepList = HOWTO_STEPS } = {}) {
  const steps = el("ol", { class: "howto-steps" }, stepList.map(([name, text]) => el("li", {}, el("b", { text: name }), ` ${text}`)));
  const clips = el("ul", { class: "howto-clips", "aria-label": "操作短片", hidden: true });
  host.replaceChildren(steps, clips);
  const data = await fetchJson("media/clips.json").catch(() => null);
  const list = howtoClipList(data);
  clips.replaceChildren(...list.map(clipCard));
  clips.hidden = !list.length;
  return { steps, clips, count: list.length };
}
