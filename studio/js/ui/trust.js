// The one sentence about how far the results can be trusted. No goal has an independent test yet (docs/realism-goals.md), so
// every place that shows a scene or a preview of one says so. index.html carries the same words in the header.
import { el } from "./forms.js";

export const TRUST_TEXT = "Research preview";
export const TRUST_HELP = "No independent validation. Use results for comparisons only.";

export const trustBadge = () => el("span", { class: "badge trust", title: TRUST_HELP, text: TRUST_TEXT });
