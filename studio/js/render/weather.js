// GPU rain streaks and snowflakes around the camera. No vertex buffers: particles are generated in the
// vertex shader from gl_VertexID, so the count can change per frame at no CPU cost.
import { MAX_VOLUMES } from "./gl.js";

const MAX_PARTICLES = { high: 28000, balanced: 15000, auto: 15000, fast: 6000 };

export class WeatherParticles {
  constructor(gl, programs) {
    this.gl = gl;
    this.programs = programs;
    this.vao = gl.createVertexArray();
    this.center = [0, 0, 0];
    this.velocity = [0, 0, 0];
    this.color = new Float32Array(4);
    this.count = 0;
  }

  // env from updateEnvironment; camera: { eye, forward, mode }; time (s) moves them; returns the number of particles drawn.
  draw(env, viewProj, eye, forward, viewport, focal, groundZ, quality, scale, time = performance.now() / 1000) {
    const rain = Math.max(env.rain, 0);
    const snow = Math.max(env.snow, 0);
    const volumeRain = env.volumeRain;
    const kind = snow > 0 && snow >= rain * 0.3 ? 1 : 0;
    const intensity = kind ? Math.min(1, snow / 5) : Math.min(1, Math.max(rain, 0) / 30);
    const volumeIntensity = Math.min(1, volumeRain / 30);
    if (intensity <= 0 && volumeIntensity <= 0) { this.count = 0; return 0; }
    const { gl } = this;
    const program = this.programs.particle;
    const u = program.uniforms;
    const budget = (MAX_PARTICLES[quality] ?? MAX_PARTICLES.balanced) * (quality === "auto" ? Math.max(0.4, scale) : 1);
    const peak = Math.max(intensity, volumeIntensity);
    const count = Math.round(budget * Math.min(1, 0.15 + peak * 0.85));
    const box = kind ? 26 : 22;
    const height = kind ? 30 : 26;
    // Centre the volume in front of the camera so streaks fill the view.
    const ahead = Math.min(box * 0.65, 14);
    this.center[0] = eye[0] + forward[0] * ahead;
    this.center[1] = eye[1] + forward[1] * ahead;
    this.center[2] = eye[2] + forward[2] * ahead;
    const wind = env.windSpeed;
    if (kind) {
      this.velocity[0] = env.wind[0] * wind * 0.9;
      this.velocity[1] = env.wind[1] * wind * 0.9;
      this.velocity[2] = -1.1;
    } else {
      const fall = 6.5 + Math.min(3, rain / 12);
      this.velocity[0] = env.wind[0] * wind * 0.85;
      this.velocity[1] = env.wind[1] * wind * 0.85;
      this.velocity[2] = -fall;
    }
    const light = env.realism ? Math.min(1, 0.25 + env.day * 0.75) : 1;
    if (kind) { this.color[0] = 0.95 * light; this.color[1] = 0.96 * light; this.color[2] = 1.0 * light; this.color[3] = 0.9; }
    else { this.color[0] = 0.72 * light + 0.06; this.color[1] = 0.76 * light + 0.06; this.color[2] = 0.82 * light + 0.07; this.color[3] = 0.32 + 0.2 * intensity; }

    gl.useProgram(program.handle);
    gl.uniformMatrix4fv(u.uViewProj, false, viewProj);
    gl.uniform3fv(u.uEye, eye);
    gl.uniform3fv(u.uCenter, this.center);
    gl.uniform1f(u.uTime, time % 600);
    gl.uniform3fv(u.uVel, this.velocity);
    gl.uniform1f(u.uBox, box);
    gl.uniform1f(u.uHeight, height);
    gl.uniform1f(u.uKind, kind);
    gl.uniform2f(u.uViewport, viewport[0], viewport[1]);
    gl.uniform1f(u.uFocal, focal);
    gl.uniform1f(u.uGroundZ, groundZ);
    gl.uniform1f(u.uPresence, peak > 0 ? intensity / peak : 0);
    gl.uniform1i(u.uVolumeCount, env.volumeCount);
    if (env.volumeCount) {
      gl.uniform4fv(u.uVolMin, env.volMin, 0, MAX_VOLUMES * 4);
      gl.uniform4fv(u.uVolMax, env.volMax, 0, MAX_VOLUMES * 4);
      // Presence inside each volume relative to the drawn count.
      const rel = this.rel ?? (this.rel = new Float32Array(MAX_VOLUMES * 4));
      for (let i = 0; i < MAX_VOLUMES; i++) rel[i * 4] = peak > 0 ? env.volRain[i * 4] / peak : 0;
      gl.uniform4fv(u.uVolRain, rel, 0, MAX_VOLUMES * 4);
    }
    gl.uniform4fv(u.uColor, this.color);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, count * 6);
    this.count = count;
    return count;
  }
}
