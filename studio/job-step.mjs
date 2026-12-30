// Which step of a long job is running. There are two: the server's work (a place's map is read and its traffic worked out, then
// its run is streamed into the replay: from the first bytes on, frames against those the run will write are the share done), and
// making the picture ready, which is the browser's. The server's work is one step because a part of it can pass between two polls.
export function jobStep({ status, entry, bytes, frames, expected }) {
  if (status !== "running" || entry?.id !== "package-site") return null;
  if (bytes > 0) return { n: 1, of: 2, text: "模擬", ...(expected > 0 && { share: Math.min(1, (frames ?? 0) / expected) }) };
  return { n: 1, of: 2, text: "讀地圖、算車流" };
}
