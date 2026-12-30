// The camera service from Node (port/python/junction_gym/cameras.py is the same from Python).
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export class CameraClient {
  #child; #chunks = []; #size = 0; #wake = null; #ended = false;

  constructor({ angle = "vulkan" } = {}) {
    this.#child = spawn(process.execPath, [fileURLToPath(new URL("service.mjs", import.meta.url)), "--angle", angle], { stdio: ["pipe", "pipe", "inherit"] });
    this.#child.stdin.on("error", () => {});
    this.#child.stdout.on("data", chunk => { this.#chunks.push(chunk); this.#size += chunk.length; this.#wake?.(); });
    this.#child.on("close", () => { this.#ended = true; this.#wake?.(); });
  }

  async #more() {
    if (this.#ended) throw new Error("the camera service ended");
    await new Promise(done => { this.#wake = done; });
    this.#wake = null;
  }

  async #take(bytes) {
    while (this.#size < bytes) await this.#more();
    const all = Buffer.concat(this.#chunks);
    this.#chunks = all.length > bytes ? [all.subarray(bytes)] : [];
    this.#size = all.length - bytes;
    return all.subarray(0, bytes);
  }

  async #ask(message) {
    this.#child.stdin.write(`${JSON.stringify(message)}\n`);
    for (;;) {
      const first = this.#chunks[0], end = first?.indexOf(10) ?? -1;
      if (end >= 0) {
        const reply = JSON.parse((await this.#take(end + 1)).toString());
        if (reply.type === "error") throw new Error(reply.message);
        return reply;
      }
      if (this.#chunks.length > 1) this.#chunks = [Buffer.concat(this.#chunks)];
      else await this.#more();
      if (this.#chunks.length > 1) this.#chunks = [Buffer.concat(this.#chunks)];
    }
  }

  open(options) { return this.#ask({ type: "open", ...options }); }

  // -> { pictures: [{ camera, time_ns, width, height, rgba (lowest row first) }], draw_ms }
  async draw(frame) {
    const reply = await this.#ask({ type: "frame", frame }), bytes = await this.#take(reply.bytes);
    let at = 0;
    const pictures = reply.pictures.map(row => ({ ...row, rgba: bytes.subarray(at, at += row.width * row.height * 4) }));
    return { ...reply, pictures };
  }

  async close() {
    this.#child.stdin.end();
    if (!this.#ended) await new Promise(done => this.#child.on("close", done));
  }
}
