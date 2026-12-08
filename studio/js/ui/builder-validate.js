// The validation panel's model: how the compile report becomes counts, rows and the state of the 模擬 button. No DOM.
export const LEVEL_TEXT = { block: "擋住", warn: "警告", info: "提示" };

export function issueCounts(report) {
  const count = level => (report?.issues ?? []).filter(issue => issue.level === level).length;
  return { block: count("block"), warn: count("warn"), info: count("info") };
}

export function summaryText(report, { pending = false, empty = false } = {}) {
  if (empty) return "尚未畫路";
  if (pending && !report) return "檢查中…";
  if (!report) return "尚未檢查";
  const { block, warn } = issueCounts(report);
  return `${warn} 警告　${block} 擋住${pending ? "（更新中）" : ""}`;
}

// Why the simulate button is off, or null when it is on. A pending check counts as off: the report on screen may be out of date.
export function simulateBlocker({ report, pending, running, serverOk, empty }) {
  if (!serverOk) return "需要啟動 studio 服務";
  if (empty) return "先畫一條路，或放一個交流道";
  if (running) return "模擬進行中";
  if (pending || !report) return "檢查尚未完成";
  const { block } = issueCounts(report);
  if (block) return `有 ${block} 項擋住的問題，修正後才能執行`;
  return null;
}
export const canSimulate = state => simulateBlocker(state) === null;

// Rows sorted block, warn, info, with the 假設 notes of the file appended last.
export function reportRows(report) {
  const order = { block: 0, warn: 1, info: 2 };
  const rows = [...(report?.issues ?? [])].sort((a, b) => order[a.level] - order[b.level]);
  return rows.map(issue => ({ level: issue.level, label: LEVEL_TEXT[issue.level], text: issue.message, code: issue.code, node: issue.node ?? null }));
}

export function assumptionRows(report) {
  return (report?.assumptions ?? []).map(row => ({ field: row.field, status: row.status, text: `${row.field} = ${JSON.stringify(row.value)}　${row.note}` }));
}

// The C++ core's refusal comes back as { ok: false, stage: "core", run: { error } }; there is no fallback to another engine.
export function runFailureText(answer) {
  if (!answer || answer.ok) return null;
  if (answer.stage === "compile") return `編譯未通過：${(answer.report?.issues ?? []).filter(issue => issue.level === "block").map(issue => issue.message).join("；") || "原因不明"}`;
  const reason = answer.run?.error ?? "原因不明";
  return answer.run?.interrupted ? `C++ 核心執行被中斷：${reason}` : `C++ 核心拒絕執行（自訂場景只用 C++，不會退回 JS）：${reason}`;
}

// Only the newest answer to a series of requests may be shown (edits come faster than compiles).
export function createLatest() {
  let current = 0;
  return { next: () => ++current, isLatest: token => token === current };
}
