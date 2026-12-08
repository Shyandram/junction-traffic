// Core sandbox notices (v0.6 T4, decision U2): the error state shown when the C++ core cannot answer, and the list of settings the
// core does not honour (`unmapped`, register section 4). The JS sandbox is never offered as a way out. DOM only here; the wording is
// in two pure functions so it can be tested without a browser.
import { el } from "./forms.js";

export const LEVEL_LABELS = { ignored: "沒有作用", approximated: "對照有損失", blocked: "無法使用" };

const HINTS = {
  not_available: "這個伺服器還沒有啟用核心沙盒。請確認使用的是目前版本的 Studio 伺服器。",
  core_unavailable: "請確認已建置 C++ 核心，並設定 JUNCTION_CORE_CLI 後重新啟動 Studio 伺服器。",
  timeout: "核心太忙或已卡住。稍後重試；持續發生時請重新啟動 Studio 伺服器。",
  network: "請確認 Studio 伺服器仍在執行，然後重試。",
  session_limit: "先關閉其他分頁的核心沙盒，再重試。",
  session_closed: "按「重試」開一個新的工作階段。",
  unknown_session: "工作階段可能因閒置被關閉；按「重試」開一個新的。",
  core_exit: "核心結束時留下了訊息（見下方）；按「重試」重新開始。",
  bad_request: "伺服器拒絕了這組設定；調整設定後重新開始。",
};

// What the error panel says for a source in status "error": { title, cause, hint, code, tail }, or null when there is nothing to show.
export function describeCoreError(source) {
  if (source?.engine !== "core" || source.status !== "error" || !source.error) return null;
  const error = source.error;
  return { title: "C++ 核心沒有回應", cause: error.message, hint: HINTS[error.code] ?? "按「重試」重新開始。", code: error.code,
    tail: error.stderrTail || null, exitCode: error.exitCode };
}

// The `unmapped` rows of a core source as { level, label, key, value, reason }, blocked first.
export function describeUnmapped(source) {
  if (source?.engine !== "core" || !Array.isArray(source.unmapped)) return [];
  const order = Object.keys(LEVEL_LABELS);
  return source.unmapped.map(row => ({ level: row.level, label: LEVEL_LABELS[row.level] ?? row.level, key: row.key, value: row.value, reason: row.reason }))
    .sort((a, b) => order.indexOf(b.level) - order.indexOf(a.level));
}

// The overlay over the viewport. `getSource` returns the current source; `onRetry(source)` reopens it.
export function mountCoreNotice(viewport, getSource, { onRetry = null, intervalMs = 250 } = {}) {
  const panel = el("div", { class: "core-notice", role: "alert", hidden: true });
  viewport.append(panel);
  let shown = "";
  const update = () => {
    const source = getSource();
    const info = describeCoreError(source);
    const key = info ? `${info.code}|${info.cause}|${info.tail ?? ""}` : "";
    if (key === shown) return;
    shown = key;
    panel.hidden = !info;
    if (!info) { panel.replaceChildren(); return; }
    const retry = el("button", { class: "primary", text: "重試", onclick: () => onRetry?.(source) });
    panel.replaceChildren(...[el("h3", { text: info.title }), el("p", { class: "core-notice-cause", text: info.cause }), el("p", { class: "hint", text: info.hint }),
      info.tail ? el("details", {}, el("summary", { text: `核心的錯誤輸出${info.exitCode === null ? "" : `（結束代碼 ${info.exitCode}）`}` }), el("pre", { text: info.tail })) : null,
      el("div", { class: "form-actions" }, retry)].filter(Boolean));
  };
  const timer = setInterval(update, intervalMs);
  update();
  return { update, dispose() { clearInterval(timer); panel.remove(); } };
}

// In the settings panel of a core source: how settings take effect, and the settings the core does not honour.
export function renderCoreSettingsNotice(host, source) {
  if (source?.engine !== "core") return;
  host.append(el("p", { class: "hint", text: source.live
    ? "核心沙盒：車流、車種比例、天氣、號誌秒數可按「即時套用」在執行中改，會在已算好的畫面之後生效，時間軸上留一個記號；標示「需重新開始」的設定要按「套用並重新開始」（以同一個亂數種子重來）。"
    : "核心沙盒：設定以同一個亂數種子重新開始一場模擬，不能在執行中修改。" }));
  const rows = describeUnmapped(source);
  if (!rows.length) return;
  host.append(el("h3", { text: "這些設定在核心沙盒沒有完整作用" }),
    el("ul", { class: "core-unmapped" }, rows.map(row => el("li", { dataset: { level: row.level } },
      el("b", { text: row.label }), ` ${row.key}：${row.reason}`))));
}
