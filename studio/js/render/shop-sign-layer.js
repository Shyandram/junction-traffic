// Draws the shop signs of scenery/shop-signs.js: boxes on the walls, their words painted onto one atlas with the system's own
// Chinese font (no font file is added), one draw call. Lit ones shine at night. Its own atlas, so that many shop signs never
// blur the traffic signs; unlike them these do not send headlights back.
import { COMMON, REAL, program } from "./gl.js";
import { drain } from "./deferred.js";
import { SignLayer, packAtlas } from "./signs.js";

export const SHOP_FLOATS = 9; // as signs.js: position, normal, uv, kind
const FACE = 0, LIT = 1, FRAME = 2;
const ATLAS_STRIP = 256;
const FONT = '"Noto Sans TC", "Noto Sans CJK TC", "Microsoft JhengHei", "PingFang TC", "Heiti TC", sans-serif';
const FONT_JA = '"Noto Sans JP", "Noto Sans CJK JP", "Hiragino Sans", "Yu Gothic", "Meiryo", ' + FONT;
const step = (value, size) => Math.max(size, Math.round(value / size) * size);

// The picture a sign needs; sizes are rounded so that alike signs share it.
export function shopSpec({ text, vertical, bg, fg, w, h, style = "framed", script }) {
  const size = [step(w, 0.25), step(h, 0.25)];
  return { spec: { text, vertical, bg, fg, style, w: size[0], h: size[1], ...(script && { script }) }, w: size[0], h: size[1] };
}

export function shopMesh(signs, tiles, atlas = 1) {
  const out = [];
  const quad = (corners, normal, kind, uv = [[0, 0], [0, 0], [0, 0], [0, 0]]) => {
    for (const i of [0, 1, 2, 0, 2, 3]) out.push(...corners[i], ...normal, uv[i][0] / atlas, uv[i][1] / atlas, kind);
  };
  for (const sign of signs) {
    const { center: [cx, cy, cz], u, w, h, depth } = sign, v = [-u[1], u[0]], tile = tiles.get(JSON.stringify(shopSpec(sign).spec));
    const at = (a, b, up) => [cx + u[0] * a + v[0] * b, cy + u[1] * a + v[1] * b, cz + up];
    // A face with outward normal n, spanning `half` to each side of its middle; the viewer's right is (-n.y, n.x).
    const face = (n, middle, half, lettered) => {
      const right = [-n[1], n[0]], corner = (s, up) => [middle[0] + right[0] * half * s, middle[1] + right[1] * half * s, cz + up];
      // bottom left, bottom right, top right, top left
      const corners = [corner(-1, -h / 2), corner(1, -h / 2), corner(1, h / 2), corner(-1, h / 2)];
      const uv = lettered && [[tile.x, tile.y + tile.h], [tile.x + tile.w, tile.y + tile.h], [tile.x + tile.w, tile.y], [tile.x, tile.y]];
      quad(corners, [n[0], n[1], 0], lettered ? sign.lit ? LIT : FACE : FRAME, uv || undefined);
    };
    const lettered = sign.kind === "blade" ? [1, -1] : [];
    // The two broad faces (along u) and the two ends.
    for (const s of [1, -1]) {
      const n = [v[0] * s, v[1] * s], isFront = lettered.includes(s) || sign.kind === "fascia" && n[0] * sign.out[0] + n[1] * sign.out[1] > 0.5;
      if (sign.kind === "fascia" && !isFront) continue; // against the wall
      face(n, at(0, depth / 2 * s, 0), w / 2, isFront);
    }
    for (const s of [1, -1]) face([u[0] * s, u[1] * s], at(w / 2 * s, 0, 0), depth / 2, false);
    for (const [up, nz] of [[h / 2, 1], [-h / 2, -1]]) {
      const ring = [at(-w / 2, -depth / 2, up), at(w / 2, -depth / 2, up), at(w / 2, depth / 2, up), at(-w / 2, depth / 2, up)];
      quad(nz > 0 ? ring : ring.reverse(), [0, 0, nz], FRAME);
    }
  }
  return new Float32Array(out);
}

export const SHOP_STYLES = ["framed", "solid", "tab", "band", "cells"];

// A Japanese name down a panel: letters upright but for the long mark, brackets and dashes, which turn with the line; a name in
// Latin letters is written along the panel, turned as a whole.
function paintDown(ctx, text, x, y, w, h) {
  const turn = (px, py, draw) => { ctx.save(); ctx.translate(px, py); ctx.rotate(Math.PI / 2); draw(); ctx.restore(); };
  if (!/[^\u0000-\u024f]/u.test(text)) {
    ctx.font = `700 ${Math.min(w * 0.62, h * 0.9 / (text.length * 0.6))}px ${FONT_JA}`;
    return turn(x + w / 2, y + h / 2, () => ctx.fillText(text, 0, 0, h * 0.9));
  }
  const letters = [...text.replace(/\s+/g, " ")], cell = Math.min(h * 0.92 / letters.length, w * 0.86), top = y + (h - cell * letters.length) / 2;
  ctx.font = `700 ${cell * 0.92}px ${FONT_JA}`;
  letters.forEach((letter, i) => {
    const px = x + w / 2, py = top + cell * (i + 0.5);
    if (/[ー〜～\-–—（）()「」『』［］【】]/u.test(letter)) turn(px, py, () => ctx.fillText(letter, 0, 0));
    else ctx.fillText(letter, px, py, w * 0.86);
  });
}

// The panel of a tenant nobody named: fields of the second colour, so that it is not a white slab.
function blankPanel(ctx, { x, y, w, h }, style) {
  if (style === "block") ctx.fillRect(x, y, w, h * 0.3);
  else if (style === "foot") ctx.fillRect(x, y + h * 0.86, w, h * 0.14);
  else if (style === "rule") { ctx.fillRect(x + w * 0.18, y + h * 0.1, w * 0.64, h * 0.012); ctx.fillRect(x + w * 0.18, y + h * 0.888, w * 0.64, h * 0.012); }
  else if (style === "stripe") ctx.fillRect(x, y, w * 0.16, h);
}

export function paintShop(ctx, tile, { text, vertical, bg, fg, style = "framed", script }) {
  const { x, y, w, h } = tile, letters = [...text];
  ctx.fillStyle = bg;
  ctx.fillRect(x - 2, y - 2, w + 4, h + 4); // bled a little, so the mipmaps do not pick up the neighbours
  if (style === "framed") {
    ctx.strokeStyle = fg;
    ctx.lineWidth = Math.max(1, Math.min(w, h) * 0.025);
    ctx.strokeRect(x + ctx.lineWidth * 1.5, y + ctx.lineWidth * 1.5, w - ctx.lineWidth * 3, h - ctx.lineWidth * 3);
  }
  // The box left for the words: beside a tab, over a band.
  let [left, top, wide, high] = [x, y, w, h];
  ctx.fillStyle = fg;
  if (style === "tab" && vertical) { ctx.fillRect(x, y, w, h * 0.1); top += h * 0.1; high -= h * 0.1; }
  else if (style === "tab") { const end = Math.min(w * 0.14, h); ctx.fillRect(x, y, end, h); left += end; wide -= end; }
  else if (style === "band") { ctx.fillRect(x, y + h * (vertical ? 0.93 : 0.84), w, h * (vertical ? 0.07 : 0.16)); high *= vertical ? 0.93 : 0.84; }
  if (script === "ja" && vertical && !text) return blankPanel(ctx, tile, style);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (script === "ja" && vertical) return paintDown(ctx, text, left, top, wide, high);
  if (vertical) {
    const cell = high * 0.92 / letters.length, size = Math.min(wide * 0.78, cell * 0.92);
    ctx.font = `700 ${size}px ${FONT}`;
    letters.forEach((letter, i) => {
      if (style === "cells" && i) ctx.fillRect(left, top + high * 0.04 + cell * i - h * 0.008, wide, h * 0.016);
      ctx.fillText(letter, left + wide / 2, top + high * 0.04 + cell * (i + 0.5), wide * 0.85);
    });
  } else {
    ctx.font = `700 ${high * 0.64}px ${script === "ja" ? FONT_JA : FONT}`;
    ctx.fillText(text, left + wide / 2, top + high * 0.53, wide * 0.9);
  }
}

const VERTEX = `
in vec3 aPos;
in vec3 aNormal;
layout(location = 2) in vec2 aUv;
layout(location = 3) in float aKind;
uniform mat4 uViewProj;
uniform vec3 uEye;
out vec2 vUv;
out vec3 vNormal;
out vec3 vWorld;
out float vKind;
out float vDistance;
void main() {
  vUv = aUv; vNormal = aNormal; vWorld = aPos; vKind = aKind;
  vDistance = distance(aPos, uEye);
  gl_Position = uViewProj * vec4(aPos, 1.0);
}`;
const fragment = () => `
precision highp float;
in vec2 vUv;
in vec3 vNormal;
in vec3 vWorld;
in float vKind;
in float vDistance;
uniform sampler2D uMap;
uniform float uPlain;
${COMMON}
${REAL}
out vec4 outColor;
void main() {
  vec3 t = texture(uMap, vUv).rgb;
  vec3 n = normalize(vNormal);
  vec3 albedo = vKind < 1.5 ? toLinear(t) : vec3(0.16, 0.16, 0.17);
  if (uPlain > 0.5) {
    outColor = vec4(pow(albedo, vec3(1.0 / 2.2)) * (0.68 + 0.32 * max(dot(n, uSunDir), 0.0)), 1.0);
    return;
  }
  vec3 color = lit(albedo, n, vWorld, 0.45, 0.03, 0.0, 1.0);
  // A lit box glows with its own picture (brightness assumed).
  if (vKind > 0.5 && vKind < 1.5) color += albedo * 0.55 * uNight;
  outColor = vec4(tonemap(realFog(color, vWorld, vDistance)), 1.0);
}`;

export class ShopSignLayer extends SignLayer {
  constructor(gl) {
    super(gl);
    this.signs = [];
  }

  setSigns(signs) {
    drain(this.setSignsSteps(signs));
  }

  // The same a piece at a time (deferred.js): a yield after each picture; nothing is drawn until all are painted.
  *setSignsSteps(signs) {
    const { gl } = this;
    this.signs = signs;
    this.count = this.control = 0;
    if (!signs.length) return;
    const specs = new Map();
    for (const sign of signs) {
      const item = shopSpec(sign);
      specs.set(JSON.stringify(item.spec), item);
    }
    const size = Math.min(specs.size > 120 ? 4096 : 2048, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    const tiles = packAtlas(specs, size), canvas = document.createElement("canvas");
    // Painted and uploaded a strip at a time: the browser draws a canvas only when it is read, all of it at once.
    const strip = Math.min(ATLAS_STRIP, size);
    canvas.width = size;
    canvas.height = strip;
    const ctx = canvas.getContext("2d");
    yield;
    const data = shopMesh(signs, tiles, size);
    this.texture ??= gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (let top = 0; top < size; top += strip) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, size, strip);
      ctx.setTransform(1, 0, 0, 1, 0, -top);
      for (const [key, { spec }] of specs) {
        const tile = tiles.get(key);
        if (tile.y + tile.h + 2 <= top || tile.y - 2 >= top + strip) continue;
        yield;
        paintShop(ctx, tile, spec);
      }
      yield;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, top, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    }
    yield; // the atlas and its smaller copies are each a piece of their own
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.generateMipmap(gl.TEXTURE_2D);
    yield;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    const anisotropy = gl.getExtension("EXT_texture_filter_anisotropic");
    if (anisotropy) gl.texParameterf(gl.TEXTURE_2D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    this.vao ??= gl.createVertexArray();
    this.buffer ??= gl.createBuffer();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    this.count = data.length / SHOP_FLOATS;
  }

  drawLit(apply, show, plain) {
    if (!show || !this.count) return;
    this.program ??= program(this.gl, VERTEX, fragment());
    this.draw(this.program, apply(this.program), true, plain);
  }

  drawDepth(viewProj, show) {
    if (show && this.count) super.drawDepth(viewProj, true);
  }
}
