// Walls and bridge piers. No dimension source was fetched, so every field is `unavailable`.
import { fill, requiredFor } from "./environment-common.js";

const REQUIRED = requiredFor("wall");
const NONE = "沒有取得牆或橋墩尺寸的出處（尺寸隨工程而異，台灣橋墩標準圖沒有取得）";

export const VARIANTS = [
  {
    id: "wall.concrete", class: "wall", label: "混凝土牆（預設）",
    note: "預設型號。沒有引擎的牆表。MASH 把剛性護欄與牆視為不允許側向變形（aashto-mash-2016 前段），這支持「剛體」的處理，但不給尺寸；所有欄位待出處。",
    physical: fill(REQUIRED, {}, NONE),
  },
  {
    id: "wall.bridge_pier", class: "wall", label: "橋墩",
    note: "沒有取得橋墩的尺寸出處，所有欄位待出處。",
    physical: fill(REQUIRED, {}, NONE),
  },
];
