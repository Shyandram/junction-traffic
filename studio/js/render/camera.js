// World, driver and vehicle-centered camera modes.
import { isDrivingView } from "./driving-view.js";
import { angleLerp, lookAt, multiply, perspective, v3 } from "./math.js";

const EYE_HEIGHT = { car: 1.2, motorcycle: 1.5, bicycle: 1.5, pedestrian: 1.62, heavy_vehicle: 2.4, bus: 2.4, articulated_vehicle: 2.5 };
const MAP_FOV = 0.72;

export class Camera {
  constructor() {
    this.mode = "orbit";
    this.target = [0, 0, 0];
    this.distance = 120;
    this.yaw = -Math.PI * 0.62;
    this.pitch = 0.72;
    this.sceneSize = 100;
    this.followYaw = null;
    this.followOffset = 0;
    this.drivingZoom = 1;
    this.drivingPitch = 0.78;
    this.followId = null;
    this.followDistance = 13;
    this.followPitch = 0.38;
    this.eye = [0, 0, 100];
    this.viewProj = new Float32Array(16);
  }

  frame(bounds) {
    this.target = [...bounds.center];
    this.target[2] = bounds.min[2];
    this.sceneSize = bounds.size;
    this.distance = Math.min(1600, Math.max(40, bounds.size * 0.85));
    if (this.mode === "follow" || this.mode === "ego") this.mode = "orbit";
  }

  setMode(mode) {
    this.mode = mode;
    if (mode === "top") this.pitch = 1.5;
    else if (mode === "orbit" && this.pitch > 1.35) this.pitch = 0.72;
    this.followYaw = null;
    this.followId = null;
    this.drivingZoom = 1;
    this.drivingPitch = 0.78;
    this.followOffset = 0;
    this.yawOffset = 0;
    this.pitchOffset = 0;
  }

  orbit(dx, dy) {
    if (isDrivingView(this.mode)) {
      this.followOffset -= dx * 0.006;
      if (this.mode === "assist") this.drivingPitch = Math.max(0.42, Math.min(1.25, this.drivingPitch + dy * 0.004));
      return;
    }
    if (this.mode === "follow") {
      this.followOffset -= dx * 0.006;
      this.followPitch = Math.max(0.05, Math.min(1.3, this.followPitch + dy * 0.004));
      return;
    }
    if (this.mode === "ego") {
      this.yawOffset = (this.yawOffset ?? 0) - dx * 0.005;
      this.pitchOffset = Math.max(-0.6, Math.min(0.5, (this.pitchOffset ?? 0) - dy * 0.004));
      return;
    }
    this.yaw -= dx * 0.006;
    if (this.mode !== "top") this.pitch = Math.max(0.08, Math.min(1.52, this.pitch + dy * 0.005));
  }

  get isMapView() {
    return this.mode === "orbit" || this.mode === "top";
  }

  #groundPoint([x, y], { width, height }) {
    const pitch = this.mode === "top" ? 1.5 : this.pitch;
    const sinPitch = Math.sin(pitch);
    const cosPitch = Math.cos(pitch);
    const scale = Math.tan(MAP_FOV / 2) / height;
    const vertical = (height - 2 * y) * scale;
    const downward = sinPitch - vertical * cosPitch;
    // At grazing angles the ground intersection moves too far per pixel to drag comfortably.
    if (downward < 0.15) return null;
    const depth = this.distance * sinPitch / downward;
    const radial = this.distance * cosPitch - depth * (cosPitch + vertical * sinPitch);
    const lateral = depth * (2 * x - width) * scale;
    const cosYaw = Math.cos(this.yaw), sinYaw = Math.sin(this.yaw);
    return [this.target[0] + radial * cosYaw - lateral * sinYaw, this.target[1] + radial * sinYaw + lateral * cosYaw];
  }

  moveMap(from, to, viewport, { zoom = 1, turn = 0 } = {}) {
    if (!this.isMapView) {
      this.zoom(zoom);
      return;
    }
    if (viewport.width <= 0 || viewport.height <= 0) return;
    const anchor = this.#groundPoint(from, viewport);
    this.zoom(zoom);
    this.yaw += turn;
    const next = anchor && this.#groundPoint(to, viewport);
    if (next) {
      this.target[0] += anchor[0] - next[0];
      this.target[1] += anchor[1] - next[1];
      return;
    }
    const scale = 2 * this.distance * Math.tan(MAP_FOV / 2) / viewport.height;
    const cosYaw = Math.cos(this.yaw), sinYaw = Math.sin(this.yaw);
    const right = (to[0] - from[0]) * scale;
    const down = (to[1] - from[1]) * scale / Math.max(0.25, Math.sin(this.pitch));
    this.target[0] += right * sinYaw - down * cosYaw;
    this.target[1] -= right * cosYaw + down * sinYaw;
  }

  zoom(factor) {
    if (isDrivingView(this.mode)) {
      this.drivingZoom = Math.max(0.55, Math.min(2.5, this.drivingZoom * factor));
      return;
    }
    if (this.mode === "follow") {
      this.followDistance = Math.max(3, Math.min(80, this.followDistance * factor));
      return;
    }
    if (this.mode === "ego") return;
    this.distance = Math.max(3, Math.min(Math.max(400, this.sceneSize * 4), this.distance * factor));
  }

  update(width, height, agent, dt) {
    const aspect = width / Math.max(1, height);
    let eye;
    let target;
    let up;
    let fov = MAP_FOV;
    const driving = isDrivingView(this.mode);
    if ((this.mode === "follow" || this.mode === "ego" || driving) && agent) {
      const position = agent.position_m;
      const desiredYaw = agent.yaw_rad;
      if (this.followYaw === null || this.followId !== agent.id) this.followYaw = desiredYaw;
      this.followId = agent.id;
      this.followYaw = angleLerp(this.followYaw, desiredYaw, Math.min(1, dt * (driving ? 7 : 3.5)));
      if (driving) {
        const yaw = this.followYaw + this.followOffset;
        const [x, y, z] = position;
        const c = Math.cos(yaw), s = Math.sin(yaw);
        const scale = this.drivingZoom * Math.max(1, (agent.length_m ?? 4.5) / 8);
        if (this.mode === "surround") {
          target = [x, y, z];
          eye = [x, y, z + 48 * scale];
          up = [c, s, 0];
          fov = 0.85;
        } else {
          const back = 22 * scale;
          const forward = 11 * scale;
          eye = [x - c * back, y - s * back, z + back * Math.tan(this.drivingPitch)];
          target = [x + c * forward, y + s * forward, z];
          fov = 0.85;
        }
      } else if (this.mode === "follow") {
        const yaw = this.followYaw;
        const back = this.followDistance + agent.length_m * 0.5;
        const raise = back * Math.tan(this.followPitch) + 1.2;
        const orbitYaw = yaw + this.followOffset;
        eye = [position[0] - Math.cos(orbitYaw) * back, position[1] - Math.sin(orbitYaw) * back, position[2] + raise];
        target = [position[0] + Math.cos(yaw) * 6, position[1] + Math.sin(yaw) * 6, position[2] + 0.8];
      } else {
        const yaw = this.followYaw + (this.yawOffset ?? 0);
        const height = EYE_HEIGHT[agent.type] ?? 1.4;
        const front = agent.type === "pedestrian" ? 0.1 : agent.length_m * 0.12;
        eye = [position[0] + Math.cos(agent.yaw_rad) * front, position[1] + Math.sin(agent.yaw_rad) * front, position[2] + height];
        const pitch = -0.06 + (this.pitchOffset ?? 0);
        target = [eye[0] + Math.cos(yaw) * Math.cos(pitch) * 20, eye[1] + Math.sin(yaw) * Math.cos(pitch) * 20, eye[2] + Math.sin(pitch) * 20];
        fov = 1.15;
      }
    } else {
      this.followId = null;
      this.followYaw = null;
      const pitch = this.mode === "top" ? 1.5 : this.pitch;
      const horizontal = Math.cos(pitch) * this.distance;
      eye = [this.target[0] + Math.cos(this.yaw) * horizontal, this.target[1] + Math.sin(this.yaw) * horizontal,
        this.target[2] + Math.sin(pitch) * this.distance];
      target = this.target;
    }
    this.eye = eye;
    this.fov = fov;
    const range = v3.length(v3.sub(eye, target));
    const near = Math.max(0.08, Math.min(2, range * 0.004));
    const far = Math.max(600, range * 8 + this.sceneSize * 3);
    this.projection = perspective(fov, aspect, near, far);
    this.view = lookAt(eye, target, up);
    this.viewProj = multiply(this.projection, this.view);
    return this.viewProj;
  }
}

function touchPair([a, b]) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  return { center: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], distance: Math.hypot(dx, dy), angle: Math.atan2(dy, dx) };
}

export function bindCameraControls(canvas, camera, { onPick, onChange } = {}) {
  const pointers = new Map();
  let gesture = null;
  const local = (point, rect) => [point[0] - rect.left, point[1] - rect.top];
  const position = event => [event.clientX, event.clientY];
  const distanceFromStart = point => Math.hypot(point[0] - gesture.start[0], point[1] - gesture.start[1]);
  const startDrag = () => {
    gesture.active = true;
    canvas.classList.toggle("is-dragging", true);
  };

  canvas.addEventListener("contextmenu", event => event.preventDefault());
  canvas.addEventListener("pointerdown", event => {
    if (event.button < 0 || event.button > 2 || pointers.has(event.pointerId)) return;
    const touch = event.pointerType === "touch";
    if (pointers.size && (!touch || !gesture.touch || pointers.size >= 2)) {
      // Any extra touch invalidates a tap, including touches beyond the tracked pair.
      if (touch && gesture.touch) gesture.pick = false;
      return;
    }
    canvas.setPointerCapture(event.pointerId);
    const point = position(event);
    pointers.set(event.pointerId, point);
    if (pointers.size === 2) {
      gesture.pick = false;
      startDrag();
      return;
    }
    const rotate = event.button === 2 || event.shiftKey;
    gesture = { start: point, touch, threshold: touch ? 8 : 4, rotate,
      pick: event.button === 0 && !rotate, active: false };
  });

  canvas.addEventListener("pointermove", event => {
    let previous = pointers.get(event.pointerId);
    if (!previous) return;
    const point = position(event);
    const pair = pointers.size === 2 ? touchPair([...pointers.values()]) : null;
    pointers.set(event.pointerId, point);
    if (!gesture.active) {
      if (distanceFromStart(point) < gesture.threshold) return;
      startDrag();
      previous = gesture.start;
    }
    if (pair) {
      const next = touchPair([...pointers.values()]);
      const rect = canvas.getBoundingClientRect();
      const zoom = Math.max(8, pair.distance) / Math.max(8, next.distance);
      const turn = Math.min(pair.distance, next.distance) < 20 ? 0 : angleLerp(pair.angle, next.angle, 1) - pair.angle;
      camera.moveMap(local(pair.center, rect), local(next.center, rect), rect, { zoom, turn });
    } else if (camera.isMapView && !gesture.rotate) {
      const rect = canvas.getBoundingClientRect();
      camera.moveMap(local(previous, rect), local(point, rect), rect);
    } else {
      camera.orbit(point[0] - previous[0], point[1] - previous[1]);
    }
    onChange?.();
  });

  const end = event => {
    if (!pointers.delete(event.pointerId) || pointers.size) return;
    const point = position(event);
    const pick = event.type === "pointerup" && gesture.pick && !gesture.active && distanceFromStart(point) < gesture.threshold;
    gesture = null;
    canvas.classList.toggle("is-dragging", false);
    if (!pick) return;
    const rect = canvas.getBoundingClientRect();
    const [x, y] = local(point, rect);
    if (x >= 0 && x < rect.width && y >= 0 && y < rect.height) onPick?.(x, y);
  };
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) canvas.addEventListener(name, end);

  canvas.addEventListener("wheel", event => {
    event.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
    const pixels = Math.max(-240, Math.min(240, event.deltaY * unit));
    if (!pixels) return;
    const point = local(position(event), rect);
    camera.moveMap(point, point, rect, { zoom: Math.exp(pixels * 0.0012) });
    onChange?.();
  }, { passive: false });
}
