// Visual particle effects: crash dust and debris, tyre smoke, steam and smoke from damaged parts, vehicle fire
// (flames and the smoke plume) and sparks from a sliding motorcycle. Purely visual: nothing here feeds the
// simulation, and the smoke that affects drivers and sensors is the core's weather volumes (physics/smoke.js).
// Every particle is a pure function of simulation time and a seeded hash of its emitter, so seeking, pausing and
// playback speed reproduce the same picture. Billboards are built on the CPU each frame (a few thousand at most).

const VS = `
in vec3 aCenter;
in vec2 aCorner;
in float aSize;
in vec4 aColor;
uniform mat4 uViewProj;
uniform vec3 uRight;
uniform vec3 uUp;
out vec4 vColor;
out vec2 vUv;
void main() {
  vec3 p = aCenter + (uRight * aCorner.x + uUp * aCorner.y) * aSize;
  vColor = aColor;
  vUv = aCorner;
  gl_Position = uViewProj * vec4(p, 1.0);
}`;

const FS = `
precision highp float;
in vec4 vColor;
in vec2 vUv;
out vec4 outColor;
void main() {
  float r2 = dot(vUv, vUv);
  if (r2 > 1.0) discard;
  float soft = (1.0 - r2) * (1.0 - r2);
  outColor = vec4(vColor.rgb, vColor.a * soft);
}`;

const FLOATS = 10; // center 3, corner 2, size 1, color 4
const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
const BUDGET = { high: 1, balanced: 0.75, auto: 0.75, fast: 0.4 };
const MAX = 6000;
const G = 9.81;

// Deterministic hash in [0, 1) of an emitter seed and particle index.
const hash = (seed, i, k = 0) => {
  const x = Math.sin(seed * 12.9898 + i * 78.233 + k * 37.719) * 43758.5453;
  return x - Math.floor(x);
};
const seedOf = text => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296 * 1000;
};

// Vertical band [bottom, top] above the road of the smoke plume `distance` downwind, the same Briggs rise as
// physics/smoke.js `plumeBand` (kept in step with it by hand).
function plumeBand(heatMw, distance, windMps, height) {
  const flux = 9.81 * 0.7 * heatMw * 1e6 / (Math.PI * 1.2 * 1005 * 293);
  const rise = heatMw > 0 ? 1.6 * Math.cbrt(flux) * Math.pow(Math.max(0, distance), 2 / 3) / Math.max(0.5, windMps) : 0;
  return [Math.max(0, rise - height), Math.max(height, rise + height / 2)];
}

// Heat release of a vehicle-fire emitter (same t² growth as physics/smoke.js), MW.
export function fireHeat(fire, t) {
  const start = fire.start_ns / 1e9, end = fire.end_ns / 1e9;
  if (t < start || t >= end) return 0;
  return fire.peak_mw * Math.min(1, ((t - start + (fire.age_s ?? 0)) / Math.max(1e-6, fire.growth_s)) ** 2);
}

export class EffectsLayer {
  constructor(gl) {
    this.gl = gl;
    const compile = (type, source) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, `#version 300 es\n${source}`);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      return shader;
    };
    const handle = gl.createProgram();
    gl.attachShader(handle, compile(gl.VERTEX_SHADER, VS));
    gl.attachShader(handle, compile(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(handle);
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(handle));
    this.handle = handle;
    this.uniforms = Object.fromEntries(["uViewProj", "uRight", "uUp"].map(name => [name, gl.getUniformLocation(handle, name)]));
    this.passes = ["alpha", "glow"].map(() => {
      const vao = gl.createVertexArray(), buffer = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      const attribute = (name, size, offset) => {
        const location = gl.getAttribLocation(handle, name);
        if (location < 0) return;
        gl.enableVertexAttribArray(location);
        gl.vertexAttribPointer(location, size, gl.FLOAT, false, FLOATS * 4, offset * 4);
      };
      attribute("aCenter", 3, 0); attribute("aCorner", 2, 3); attribute("aSize", 1, 5); attribute("aColor", 4, 6);
      gl.bindVertexArray(null);
      return { vao, buffer, data: new Float32Array(MAX * 6 * FLOATS), count: 0, capacity: 0 };
    });
    this.drawn = 0;
  }

  // `effects`: { time (s), bursts: [{ id, position, time, speed, kind, ground }], fires: [vehicle_fire emitters] };
  // `agents`: drawn agents (tyre smoke, damaged parts, sparks). `light`: 0–1 scene brightness for the smoke.
  build(effects, agents, light, quality) {
    for (const pass of this.passes) pass.count = 0;
    if (!effects) return 0;
    const t = effects.time, scale = BUDGET[quality] ?? 0.75;
    const n = count => Math.max(1, Math.round(count * scale));
    const [alpha, glow] = this.passes;
    const push = (pass, x, y, z, size, r, g, b, a) => {
      if (pass.count >= MAX || a <= 0.003 || size <= 0) return;
      const o = pass.count * 6 * FLOATS, d = pass.data;
      for (let k = 0; k < 6; k++) {
        const p = o + k * FLOATS;
        d[p] = x; d[p + 1] = y; d[p + 2] = z; d[p + 3] = CORNERS[k][0]; d[p + 4] = CORNERS[k][1];
        d[p + 5] = size; d[p + 6] = r; d[p + 7] = g; d[p + 8] = b; d[p + 9] = a;
      }
      pass.count++;
    };
    const wind = effects.wind ?? [0, 0];

    // Crash bursts: a dust ring that spreads, rises and fades, and debris chips thrown ballistically that stay
    // on the road (until the scene is cleared or 40 s pass).
    for (const burst of effects.bursts ?? []) {
      const age = t - burst.time;
      if (age < 0 || age > 40) continue;
      const seed = seedOf(burst.id), [x0, y0, z0] = burst.position, ground = burst.ground ?? z0;
      const speed = Math.min(30, Math.max(2, burst.speed ?? 5));
      if (age < 3.5) {
        const dust = n(Math.min(60, 10 + speed * 1.6) * (burst.kind === "pedestrian" ? 0.4 : 1));
        for (let i = 0; i < dust; i++) {
          const angle = hash(seed, i, 1) * Math.PI * 2, out = (0.6 + 1.8 * hash(seed, i, 2)) * (0.4 + speed * 0.06);
          const r = out * (1 - Math.exp(-age * 2)) / 2;
          const life = 2.2 + 1.3 * hash(seed, i, 3);
          if (age > life) continue;
          const fade = (1 - age / life) ** 2;
          push(alpha, x0 + Math.cos(angle) * r + wind[0] * age * 0.6, y0 + Math.sin(angle) * r + wind[1] * age * 0.6,
            ground + 0.15 + 0.5 * hash(seed, i, 4) + 0.35 * age, 0.3 + age * (0.5 + 0.6 * hash(seed, i, 5)),
            0.56 * light, 0.52 * light, 0.46 * light, 0.42 * fade);
        }
      }
      if (burst.kind !== "pedestrian") {
        const chips = n(Math.min(40, 6 + speed * 1.3));
        for (let i = 0; i < chips; i++) {
          const angle = hash(seed, i, 6) * Math.PI * 2, horizontal = (0.8 + 3.5 * hash(seed, i, 7)) * (0.3 + speed * 0.06);
          const up = 1 + 3 * hash(seed, i, 8), height = Math.max(0, z0 - ground);
          const landing = (up + Math.sqrt(up * up + 2 * G * height)) / G;
          const flight = Math.min(age, landing);
          // After landing the chip slides about a third of its flight distance more and stops.
          const slide = age > landing ? Math.min(1, (age - landing) / 0.4) * 0.35 : 0;
          const reach = horizontal * (flight + slide * landing);
          const z = age < landing ? ground + height + up * age - G * age * age / 2 : ground + 0.02;
          const glass = hash(seed, i, 9) < 0.35;
          const fade = age > 30 ? 1 - (age - 30) / 10 : 1;
          const size = 0.035 + 0.06 * hash(seed, i, 10);
          if (glass) push(alpha, x0 + Math.cos(angle) * reach, y0 + Math.sin(angle) * reach, z, size, 0.75 * light + 0.15, 0.85 * light + 0.12, 0.9 * light + 0.1, 0.85 * fade);
          else push(alpha, x0 + Math.cos(angle) * reach, y0 + Math.sin(angle) * reach, z, size, 0.12, 0.12, 0.13, 0.95 * fade);
        }
      }
    }

    for (const agent of agents ?? []) {
      if (agent.type === "pedestrian" || agent.external) continue;
      const yaw = agent.yaw_rad ?? 0, c = Math.cos(yaw), s = Math.sin(yaw);
      const [x, y, z] = agent.position_m, length = agent.length_m ?? 4.5, width = agent.width_m ?? 1.8;
      const v = agent.velocity_mps ?? [0, 0, 0], speed = Math.hypot(v[0], v[1]);
      const seed = seedOf(String(agent.id));
      // Tyre smoke while the tyres slide (physics rows report `skid` 0–1). Each puff left the wheel `age` ago at
      // the then-current position, so it stays behind in the world while the vehicle moves on.
      const skid = agent.skid ?? 0;
      if (skid > 0.45 && speed > 3) {
        const puffs = n(26), life = 1.6;
        for (let i = 0; i < puffs; i++) {
          const age = (t + hash(seed, i, 11) * life) % life;
          const side = i % 2 ? 1 : -1, back = -length * 0.32;
          push(alpha, x + c * back - s * side * width * 0.42 - v[0] * age + wind[0] * age, y + s * back + c * side * width * 0.42 - v[1] * age + wind[1] * age,
            z + 0.25 + 0.45 * age, 0.25 + 1.1 * age, 0.86 * light, 0.86 * light, 0.86 * light, 0.32 * skid * (1 - age / life));
        }
      }
      // Damaged parts: radiator steam (white), powertrain smoke (grey), fuel system (dark).
      const parts = agent.damage?.components ?? agent.components ?? [];
      for (const part of parts) {
        if (part.state !== "failed" && part.state !== "impaired") continue;
        const kind = part.kind ?? part.id;
        const style = kind === "radiator" ? { rgb: [0.93, 0.94, 0.95], a: 0.3, rise: 1.0 } :
          kind === "powertrain" ? { rgb: [0.42, 0.42, 0.42], a: 0.32, rise: 0.8 } :
          kind === "fuel_system" || kind === "fuel-system" || kind === "traction_battery" ? { rgb: [0.16, 0.16, 0.16], a: 0.4, rise: 0.9 } : null;
        if (!style) continue;
        const strength = part.state === "failed" ? 1 : 0.55, puffs = n(18), life = 2.6;
        const front = kind === "fuel_system" || kind === "fuel-system" ? -length * 0.3 : length * 0.38;
        const ps = seedOf(`${agent.id}:${kind}`);
        for (let i = 0; i < puffs; i++) {
          const age = (t + hash(ps, i, 12) * life) % life;
          const jitter = (hash(ps, i, 13) - 0.5) * width * 0.5;
          push(alpha, x + c * front - s * jitter - v[0] * age + wind[0] * age * 0.8, y + s * front + c * jitter - v[1] * age + wind[1] * age * 0.8,
            z + 0.9 + style.rise * age, 0.18 + 0.55 * age, style.rgb[0] * light, style.rgb[1] * light, style.rgb[2] * light,
            style.a * strength * (1 - age / life));
        }
      }
      // Sparks from a motorcycle sliding on its side.
      if (agent.type === "motorcycle" && Math.abs(agent.roll_rad ?? 0) > 0.9 && speed > 2) {
        const sparks = n(30), life = 0.35;
        for (let i = 0; i < sparks; i++) {
          const age = (t + hash(seed, i, 14) * life) % life;
          const spread = (hash(seed, i, 15) - 0.5) * 2.2, up = 0.8 + 1.6 * hash(seed, i, 16);
          const back = -(0.6 + 1.2 * hash(seed, i, 17)) * age * speed;
          push(glow, x + (c * back - s * spread * age * 3), y + (s * back + c * spread * age * 3), z + 0.05 + up * age - G * age * age / 2,
            0.05, 1, 0.68 * (1 - age / life) + 0.2, 0.25, 0.9 * (1 - age / life));
        }
      }
    }

    // Vehicle fire: flames (Heskestad flame height for a 1.5 m wide car fire) tilted by the wind, and a smoke
    // plume that drifts downwind, widens and deepens like the volumes of physics/smoke.js.
    for (const fire of effects.fires ?? []) {
      const heat = fireHeat(fire, t), seed = seedOf(fire.id ?? "fire");
      const u = Math.max(0.5, fire.wind?.speed_mps ?? 2), dir = [Math.cos(fire.wind?.to_rad ?? 0), Math.sin(fire.wind?.to_rad ?? 0)];
      const [fx, fy, fz] = fire.position_m, diameter = 1.5;
      if (heat > 0) {
        const flameHeight = Math.max(0.4, 0.235 * Math.pow(heat * 1000, 0.4) - 1.02 * diameter);
        const flames = n(Math.round(30 + 20 * Math.min(1, heat / 3))), life = 0.7;
        for (let i = 0; i < flames; i++) {
          const age = (t + hash(seed, i, 20) * life) % life, rise = age / life;
          const angle = hash(seed, i, 21) * Math.PI * 2, radius = diameter / 2 * (1 - rise * 0.7) * Math.sqrt(hash(seed, i, 22));
          const lean = u * 0.25 * rise * flameHeight / 2;
          push(glow, fx + Math.cos(angle) * radius + dir[0] * lean, fy + Math.sin(angle) * radius + dir[1] * lean, fz + 0.4 + rise * flameHeight,
            0.35 + 0.45 * (1 - rise) * diameter / 1.5, 1, 0.45 + 0.4 * rise, 0.12 + 0.1 * rise, 0.55 * (1 - rise * rise));
        }
      }
      // The plume spans the length the core's smoke volumes represent, so a particle lives length / u.
      const life = (fire.length_m ?? 60) / u;
      const smoke = n(Math.min(300, Math.max(110, Math.round(110 * life / 14))));
      for (let i = 0; i < smoke; i++) {
        const age = (t + hash(seed, i, 23) * life) % life;
        // Smoke now `age` old left the fire at t − age; it exists only if the fire was burning then.
        const emitted = fireHeat(fire, t - age);
        if (emitted <= 0) continue;
        const along = u * age, width = 2.5 + 0.4 * along, height = 2.5 + 0.3 * along;
        const [bottom, top] = plumeBand(emitted, along, u, height);
        const size = Math.min(0.9 + 0.22 * along, width / 2, (top - bottom) / 2);
        const across = (hash(seed, i, 24) - 0.5) * (width - size), up = fz + bottom + size / 2 + (top - bottom - size) * hash(seed, i, 25);
        const density = Math.min(1, emitted / Math.max(0.1, fire.peak_mw)) / (1 + along / 12);
        const grey = 0.1 + Math.min(0.25, along * 0.006);
        push(alpha, fx + dir[0] * along - dir[1] * across, fy + dir[1] * along + dir[0] * across, up, size,
          grey * light + 0.02, grey * light + 0.02, grey * light + 0.025, 0.55 * density * (1 - (age / life) ** 2));
      }
    }
    this.drawn = alpha.count + glow.count;
    return this.drawn;
  }

  // Draw after the opaque scene with depth test on and depth writes off (the caller's transparent state).
  draw(viewProj, cameraView) {
    const { gl } = this;
    if (!this.drawn) return;
    gl.useProgram(this.handle);
    gl.uniformMatrix4fv(this.uniforms.uViewProj, false, viewProj);
    gl.uniform3f(this.uniforms.uRight, cameraView[0], cameraView[4], cameraView[8]);
    gl.uniform3f(this.uniforms.uUp, cameraView[1], cameraView[5], cameraView[9]);
    this.passes.forEach((pass, index) => {
      if (!pass.count) return;
      gl.blendFunc(index === 1 ? gl.SRC_ALPHA : gl.SRC_ALPHA, index === 1 ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
      gl.bindVertexArray(pass.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, pass.buffer);
      const floats = pass.count * 6 * FLOATS;
      if (pass.capacity < floats) {
        gl.bufferData(gl.ARRAY_BUFFER, pass.data.byteLength, gl.DYNAMIC_DRAW);
        pass.capacity = pass.data.length;
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, pass.data, 0, floats);
      gl.drawArrays(gl.TRIANGLES, 0, pass.count * 6);
    });
    gl.bindVertexArray(null);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }
}
