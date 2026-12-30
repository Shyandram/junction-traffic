// What a wait says: which step it is at, and a share only where something is counted. None is made up.
export const shareText = share => (Number.isFinite(share) ? `${Math.floor(Math.min(1, Math.max(0, share)) * 100)}%` : "");
export const stepText = ({ n, of, text, share }) => [`步驟 ${n}／${of}：${text}`, shareText(share)].filter(Boolean).join(" ");
// Where nothing is counted, the time gone by is the honest thing to show. Calls `say(seconds)` each second until stopped.
export function sinceStart(say, { every = 1000, now = () => Date.now() } = {}) {
  const from = now();
  const timer = setInterval(() => say(Math.round((now() - from) / 1000)), every);
  return () => clearInterval(timer);
}

// What a finished job's status line says. opened: undefined while its replay is being read, then whether it opened.
export function openedText(opened) {
  return opened === false ? "模擬完成，重播沒有打開。" : opened ? "完成，重播已開啟。" : "步驟 2／2：準備畫面…";
}
