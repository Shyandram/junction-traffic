// The one sentence about how far the results can be trusted. No goal has an independent test yet (docs/realism-goals.md), so
// every place that shows a scene or a preview of one says so. index.html carries the same words in the header.
import { el } from "./forms.js";

export const TRUST_TEXT = "未經獨立驗證";
export const TRUST_HELP = "目前沒有任何一項用沒看過的外部資料測試過，畫面上的行為和數字只能拿來觀察與比較，不能當作預測。";

export const trustBadge = () => el("span", { class: "badge trust", title: TRUST_HELP, text: TRUST_TEXT });
