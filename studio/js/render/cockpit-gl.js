// Draws cockpit.js: mirror glass and the speed on the cluster, as small quads on the meshes, and the little pictures behind the
// watched vehicle that go into its mirrors.
import { bodyMatrix, cabinFrame, cockpitOf, quadCorners, steered, vehiclePoint } from "./cockpit.js";
import { dashFor } from "./dash.js";
import { SKY, program } from "./gl.js";

const UNIT = 12;           // texture unit of the mirror and cluster pictures (the scene uses 1 to 11)
const PICTURE_PX = 256;    // the longer side of a mirror picture
const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

const VS = `
in vec3 aPos;
in vec2 aUv;
uniform mat4 uViewProj;
uniform mat4 uModel;      // the vehicle's, for places kept in its own metres; identity for those already in the world
out vec2 vUv;
out vec3 vWorld;
void main() { vec4 at = uModel * vec4(aPos, 1.0); vUv = aUv; vWorld = at.xyz; gl_Position = uViewProj * at; }`;

// uMode 0: plain mirror glass (sky above, dull ground below); 1: the picture of what is behind; 2: the housing; 3: the cluster;
// 4: backing behind gaps; 5: a plain dashboard, its shade in vUv.x.
const FS = `
precision highp float;
in vec2 vUv;
in vec3 vWorld;
uniform vec3 uEye;
uniform vec3 uBack;       // the way the glass faces
uniform int uMode;
uniform sampler2D uPicture;
${SKY}
out vec4 outColor;
void main() {
  if (uMode < 3) { vec2 q = abs(vUv * 2.0 - 1.0); if (pow(q.x, 6.0) + pow(q.y, 6.0) > 1.0) discard; }
  if (uMode == 1) { outColor = vec4(texture(uPicture, vUv).rgb * 0.9, 1.0); return; }
  if (uMode == 3) { outColor = vec4(texture(uPicture, vUv).rgb, 1.0); return; }
  if (uMode == 2 || uMode == 4) { outColor = vec4(vec3(0.035), 1.0); return; }
  if (uMode == 5) { outColor = vec4(vUv.x * vec3(0.95, 1.0, 1.1) * clamp(dot(uHorizon, vec3(0.45)), 0.3, 1.0), 1.0); return; }
  // Seen in a flat glass facing back: the eye's ray turned round, bowed a little as a convex glass bows it.
  vec3 dir = reflect(normalize(vWorld - uEye), uBack);
  dir = normalize(dir + vec3(0.0, 0.0, (vUv.y - 0.5) * 0.5));
  vec3 sky = skyColor(normalize(vec3(dir.xy, max(dir.z, 0.0))));
  vec3 ground = uGroundHaze * 0.45;
  outColor = vec4(tonemap(mix(ground, sky, smoothstep(-0.04, 0.03, dir.z))) * 0.9, 1.0);
}`;

export class CockpitLayer {
  constructor(gl) {
    this.gl = gl;
    this.program = program(gl, VS, FS);
    ({ vao: this.vao, buffer: this.buffer } = this.quads());
    this.backings = new Map();   // the squares of a cockpit -> { vao, buffer }, filled once
    gl.bindVertexArray(null);
    this.data = new Float32Array(30);
    this.pictures = new Map();   // side -> { texture, depth, framebuffer, width, height, drawn }
    this.owner = null;           // whose mirrors the pictures are
    this.dial = null;            // { canvas, texture, text }
  }

  // A vertex array of [x, y, z, u, v] and its buffer, both left bound.
  quads() {
    const { gl } = this, { aPos, aUv } = this.program.attributes;
    const vao = gl.createVertexArray(), buffer = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(aUv);
    gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 20, 12);
    return { vao, buffer };
  }

  // The vehicles of the near level that have a cockpit: [{ asset, agent, cockpit, place(local) }].
  vehicles(near, leftTraffic) {
    const found = [];
    for (const { asset, agents, data } of near.models.values()) {
      if (!agents.length) continue;
      const cockpit = cockpitOf(asset.key, asset.key.endsWith(":rhd") || leftTraffic && Boolean(asset.rightHand));
      if (!cockpit) continue;
      const dash = dashFor(asset);
      for (const [i, agent] of agents.entries()) {
        const frame = cabinFrame(asset.size_m, data, i);
        // A motorcycle's mirrors and dial turn with its bar, by the angle its mesh is drawn with.
        const angle = cockpit.steers ? near.motion.get(agent.id)?.steer ?? 0 : 0;
        found.push({ agent, cockpit, dash, scale: frame.scale,
          place: p => vehiclePoint(frame.body, frame.local(steered(asset.steer, angle, p))) });
      }
    }
    return found;
  }

  // Use the same placement for the pane and every rim vertex, including after a dent.
  panel(place, corners) {
    const length = corners.length * 5;
    if (length > this.data.length) this.data = new Float32Array(length);
    let i = 0;
    for (const [x, y, z, u, v] of corners) {
      this.data.set(place([x, y, z]), i);
      this.data[i+3] = u;
      this.data[i+4] = v;
      i += 5;
    }
    this.gl.bufferData(this.gl.ARRAY_BUFFER, this.data.subarray(0, length), this.gl.STREAM_DRAW);
    this.gl.drawArrays(this.gl.TRIANGLES, 0, corners.length);
  }

  // Geometry kept in the vehicle's own metres ([x, y, z, u, v] per corner, filled once) and moved by its matrix.
  still(key, corners, mode, place) {
    const { gl } = this, u = this.program.uniforms;
    let kept = this.backings.get(key);
    if (!kept) {
      const data = new Float32Array(corners().flat());
      this.backings.set(key, kept = { ...this.quads(), count: data.length / 5 });
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    }
    gl.uniformMatrix4fv(u.uModel, false, bodyMatrix(place));
    gl.uniform1i(u.uMode, mode);
    gl.bindVertexArray(kept.vao);
    gl.drawArrays(gl.TRIANGLES, 0, kept.count);
    gl.uniformMatrix4fv(u.uModel, false, IDENTITY);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
  }

  // The backing behind the trim's gaps: many small squares facing back.
  back(squares, place) { this.still(squares, () => squares.flatMap(([x, y, z, size]) => quadCorners([x, y, z], size, size)), 4, place); }

  // The dashboard of a mesh that has none (dash.js).
  board(dash, place) { this.still(dash, () => [...dash.triangles, ...dash.stalk], 5, place); }

  // Glass on every vehicle drawn close by; the watched one's (`ego`) shows its pictures, and `speed` on its cluster.
  draw(viewProj, eye, env, vehicles, ego, speed) {
    if (!vehicles.length) return;
    const { gl } = this, u = this.program.uniforms;
    gl.useProgram(this.program.handle);
    gl.uniformMatrix4fv(u.uViewProj, false, viewProj);
    gl.uniformMatrix4fv(u.uModel, false, IDENTITY);
    gl.uniform3fv(u.uEye, eye);
    for (const [name, value] of [["uZenith", env.zenith], ["uHorizon", env.horizon], ["uSunDir", env.sunDir], ["uSunGlow", env.sunGlow], ["uGroundHaze", env.groundHaze]]) {
      if (u[name]) gl.uniform3fv(u[name], value);
    }
    gl.uniform1f(u.uExposure, env.exposure);
    gl.uniform1i(u.uPicture, UNIT);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.activeTexture(gl.TEXTURE0 + UNIT);
    for (const { agent, cockpit, dash, place } of vehicles) {
      const own = ego != null && (agent.id === ego || agent.id === `${ego}:tractor`);
      const yaw = agent.yaw_rad ?? 0;
      if (own && cockpit.backing.length) this.back(cockpit.backing, place);
      if (own && dash) this.board(dash, place);
      for (const mirror of cockpit.mirrors) {
        const turn = mirror.yaw ?? 0;
        gl.uniform3f(u.uBack, -Math.cos(yaw + turn), -Math.sin(yaw + turn), 0);
        gl.uniform1i(u.uMode, 2);
        this.panel(place, mirror.rim);
        const picture = own ? this.pictures.get(mirror.side) : null;
        const shown = picture?.drawn && this.owner === ego;
        if (shown) gl.bindTexture(gl.TEXTURE_2D, picture.texture);
        gl.uniform1i(u.uMode, shown ? 1 : 0);
        this.panel(place, mirror.glass);
      }
      const cluster = dash?.dial ?? cockpit.cluster;
      if (own && cluster && speed) {
        gl.bindTexture(gl.TEXTURE_2D, this.dialOf(speed, cluster.plain));
        gl.uniform1i(u.uMode, 3);
        this.panel(place, quadCorners(cluster.centre, cluster.width, cluster.height, true, cluster.tilt));
      }
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(null);
  }

  // The cluster's face: the speed and its unit, nothing else. Redrawn only when they change.
  dialOf({ value, unit }, plain = false) {
    const { gl } = this;
    const text = `${value ?? "–"} ${unit} ${plain}`;
    if (!this.dial) {
      const canvas = document.createElement("canvas");
      canvas.width = 512; canvas.height = 272;
      this.dial = { canvas, texture: gl.createTexture(), text: null };
      gl.bindTexture(gl.TEXTURE_2D, this.dial.texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    gl.bindTexture(gl.TEXTURE_2D, this.dial.texture);
    if (this.dial.text !== text) {
      this.dial.text = text;
      const { canvas } = this.dial, c = canvas.getContext("2d");
      c.fillStyle = "#0b0d10"; c.fillRect(0, 0, canvas.width, canvas.height);
      c.strokeStyle = "#39404a"; c.lineWidth = 8; c.strokeRect(10, 10, canvas.width - 20, canvas.height - 20);
      c.textAlign = "center"; c.textBaseline = "middle"; c.fillStyle = "#eef3f8";
      // The rim of the wheel lies across the upper half as the driver sees it: the figures go under it.
      // A motorcycle's small dial has no wheel over it: the figures take the whole face.
      c.font = `700 ${plain ? 170 : 112}px system-ui, sans-serif`; c.fillText(String(value ?? "–"), 256, plain ? 112 : 168);
      c.font = `500 ${plain ? 60 : 40}px system-ui, sans-serif`; c.fillStyle = "#9fb0c2"; c.fillText(unit, 256, plain ? 224 : 240);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    return this.dial.texture;
  }

  // The pictures are no longer kept up: plain glass until each is drawn again.
  forget() { for (const picture of this.pictures.values()) picture.drawn = false; }

  // Binds the picture of one mirror to be drawn into; returns its size.
  begin(owner, mirror) {
    const { gl } = this;
    if (this.owner !== owner) { this.owner = owner; for (const picture of this.pictures.values()) picture.drawn = false; }
    const aspect = mirror.width / mirror.height;
    const width = Math.round(aspect >= 1 ? PICTURE_PX : PICTURE_PX * aspect), height = Math.round(aspect >= 1 ? PICTURE_PX / aspect : PICTURE_PX);
    let picture = this.pictures.get(mirror.side);
    if (!picture || picture.width !== width || picture.height !== height) {
      this.drop(picture);
      picture = { width, height, drawn: false, texture: gl.createTexture(), depth: gl.createRenderbuffer(), framebuffer: gl.createFramebuffer() };
      this.pictures.set(mirror.side, picture);
      gl.activeTexture(gl.TEXTURE0 + UNIT);
      gl.bindTexture(gl.TEXTURE_2D, picture.texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindRenderbuffer(gl.RENDERBUFFER, picture.depth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, picture.framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, picture.texture, 0);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, picture.depth);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, picture.framebuffer);
    gl.viewport(0, 0, width, height);
    picture.drawn = true;
    return picture;
  }

  drop(picture) {
    if (!picture) return;
    this.gl.deleteTexture(picture.texture);
    this.gl.deleteRenderbuffer(picture.depth);
    this.gl.deleteFramebuffer(picture.framebuffer);
  }

  dispose() {
    for (const picture of this.pictures.values()) this.drop(picture);
    this.pictures.clear();
    if (this.dial) this.gl.deleteTexture(this.dial.texture);
    for (const { vao, buffer } of this.backings.values()) { this.gl.deleteBuffer(buffer); this.gl.deleteVertexArray(vao); }
    this.gl.deleteBuffer(this.buffer);
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteProgram(this.program.handle);
  }
}

// Whether a mirror's glass is on the screen (its middle).
export function onScreen(viewProj, p) {
  const at = row => viewProj[row] * p[0] + viewProj[row + 4] * p[1] + viewProj[row + 8] * p[2] + viewProj[row + 12];
  const w = at(3);
  return w > 0 && Math.abs(at(0)) < w * 1.1 && Math.abs(at(1)) < w * 1.1;
}
