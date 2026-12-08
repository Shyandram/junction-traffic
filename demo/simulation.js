"use strict";

const STEP = 1 / 60;
const LIMIT = 76;
const ROAD_EDGE = 5;
const LANE = 2.5;
const STOP_CENTER = -11;
const CAR_LENGTH = 4.3;
const CAR_WIDTH = 1.9;
const APPROACHES = [
  { x: 1, z: 0, axis: "ew", angle: Math.PI / 2 },
  { x: 0, z: 1, axis: "ns", angle: 0 },
  { x: -1, z: 0, axis: "ew", angle: -Math.PI / 2 },
  { x: 0, z: -1, axis: "ns", angle: Math.PI },
];
const COLORS = ["#eedec3", "#f08b49", "#6da5ae", "#a9574c", "#d4bb77", "#a6af9e", "#a0acbc"];
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function randomGenerator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function roadPosition(route, distance) {
  const { x, z } = APPROACHES[route];
  return { x: x * distance - z * LANE, z: z * distance + x * LANE };
}

function overlaps(a, b) {
  const axes = [a.angle, a.angle + Math.PI / 2, b.angle, b.angle + Math.PI / 2];
  return axes.every(angle => {
    const span = car => (
      CAR_LENGTH / 2 * Math.abs(Math.cos(car.angle - angle)) +
      CAR_WIDTH / 2 * Math.abs(Math.sin(car.angle - angle))
    );
    const separation = (a.x - b.x) * Math.sin(angle) + (a.z - b.z) * Math.cos(angle);
    return Math.abs(separation) < span(a) + span(b);
  });
}

class TrafficWorld {
  constructor(settings) {
    this.settings = { ...settings };
    this.reset();
  }

  reset() {
    this.random = randomGenerator(this.settings.seed);
    this.tick = 0;
    this.time = 0;
    this.phaseAge = 0;
    this.stage = "green";
    this.axis = "ew";
    this.spawnClock = 0;
    this.nextRoute = 0;
    this.nextId = 1;
    this.completed = 0;
    this.collisions = 0;
    this.contact = false;
    this.player = null;
    this.cars = [];
    const stagger = [-34, -48, -20, -59];
    for (let i = 0; i < Math.min(this.settings.density, 24); i++) {
      const route = i % 4;
      const row = Math.floor(i / 4);
      const distance = row < 4 ? stagger[(row + route) % 4] : (row - 4) * 21 + 29;
      this.addCar(route, distance, distance < STOP_CENTER && APPROACHES[route].axis !== this.axis ? 5 : 8);
    }
    this.speedHistory = [this.stats().average];
  }

  addCar(route, distance, speed) {
    this.cars.push({
      id: this.nextId++,
      route, distance, speed,
      cruise: 9 + this.random() * 4,
      angle: APPROACHES[route].angle,
      color: COLORS[Math.floor(this.random() * COLORS.length)],
      committed: false,
      ...roadPosition(route, distance),
    });
  }

  signal(axis) {
    return this.axis === axis && this.stage !== "clear" ? this.stage : "red";
  }

  get remaining() {
    const duration = { green: this.settings.green, yellow: 2.5, clear: 1.5 }[this.stage];
    return Math.max(0, duration - this.phaseAge);
  }

  advanceSignals() {
    this.phaseAge += STEP;
    if (this.remaining > 0) return;
    if (this.stage === "green") {
      this.stage = "yellow";
    } else if (this.stage === "yellow") {
      this.stage = "clear";
    } else {
      const clearing = this.cars.some(car =>
        APPROACHES[car.route].axis === this.axis &&
        (car.distance > STOP_CENTER || car.committed) && car.distance < ROAD_EDGE + CAR_LENGTH / 2
      );
      if (clearing) return;
      this.stage = "green";
      this.axis = this.axis === "ew" ? "ns" : "ew";
    }
    this.phaseAge = 0;
  }

  spawn() {
    if (this.cars.length >= this.settings.density) return;
    for (let offset = 0; offset < 4; offset++) {
      const route = (this.nextRoute + offset) % 4;
      const blocked = this.cars.some(car => car.route === route && car.distance < -LIMIT + 10);
      if (!blocked && (!this.player || !overlaps({ ...roadPosition(route, -LIMIT), angle: APPROACHES[route].angle }, this.player))) {
        this.addCar(route, -LIMIT, 7);
        this.nextRoute = (route + 1) % 4;
        break;
      }
    }
  }

  moveTraffic() {
    const finished = new Set();
    for (let route = 0; route < 4; route++) {
      const { x, z, axis } = APPROACHES[route];
      const lane = this.cars.filter(car => car.route === route).sort((a, b) => b.distance - a.distance);
      let lead = null;
      for (const car of lane) {
        let barrier = lead ? lead.distance - CAR_LENGTH - 1.9 : Infinity;
        const light = this.signal(axis);
        const distanceToStop = STOP_CENTER - car.distance;
        if (light === "yellow" && distanceToStop >= 0 && distanceToStop < car.speed ** 2 / 10 && barrier > STOP_CENTER) {
          car.committed = true;
        }
        if (light !== "green" && !car.committed && distanceToStop >= 0) {
          barrier = Math.min(barrier, STOP_CENTER);
        }
        if (this.player) {
          const progress = this.player.x * x + this.player.z * z;
          const lateral = this.player.z * x - this.player.x * z;
          const angle = this.player.angle - car.angle;
          const sideways = CAR_WIDTH / 2 * Math.abs(Math.cos(angle)) + CAR_LENGTH / 2 * Math.abs(Math.sin(angle));
          const lengthwise = CAR_LENGTH / 2 * Math.abs(Math.cos(angle)) + CAR_WIDTH / 2 * Math.abs(Math.sin(angle));
          if (progress > car.distance && Math.abs(lateral - LANE) < sideways + CAR_WIDTH / 2) {
            barrier = Math.min(barrier, progress - lengthwise - CAR_LENGTH / 2 - 0.55);
          }
        }
        const gap = Math.max(0, barrier - car.distance);
        const desired = Math.min(car.cruise, Math.sqrt(gap * 8));
        const nextSpeed = car.speed + clamp(desired - car.speed, -6 * STEP, 2.8 * STEP);
        const movement = Math.min(gap, nextSpeed * STEP);
        car.distance += movement;
        car.speed = movement / STEP;
        Object.assign(car, roadPosition(route, car.distance));
        if (car.distance > LIMIT) {
          finished.add(car.id);
          this.completed++;
        } else {
          lead = car;
        }
      }
    }
    if (finished.size) this.cars = this.cars.filter(car => !finished.has(car.id));
  }

  setDriving(enabled) {
    if (!enabled) {
      this.player = null;
    } else if (!this.player) {
      // Find a spot in the northbound lane without moving traffic.
      const car = { x: LANE, z: 49, angle: Math.PI, speed: 0, color: "#ffc169" };
      const offsets = [0, 7, -7, 14, -14, 21, -21, -28, -35];
      const open = offsets.map(offset => ({ ...car, z: car.z + offset }))
        .find(candidate => this.cars.every(other => !overlaps(candidate, other)));
      if (open) this.player = open;
    }
    this.contact = false;
    return Boolean(this.player);
  }

  drive(input) {
    const car = this.player;
    const throttle = Number(Boolean(input.forward)) - Number(Boolean(input.reverse));
    const steer = Number(Boolean(input.right)) - Number(Boolean(input.left));
    const resistance = input.brake ? 10 : 2;
    const speed = input.brake || !throttle
      ? car.speed - Math.sign(car.speed) * Math.min(Math.abs(car.speed), resistance * STEP)
      : clamp(car.speed + throttle * (throttle > 0 ? 5 : 7) * STEP, -4, 18);
    const previousAngle = car.angle;
    const angle = previousAngle - steer * clamp(speed / 4, -1, 1) * 1.05 * STEP;
    const candidate = {
      angle,
      x: car.x + Math.sin(angle) * speed * STEP,
      z: car.z + Math.cos(angle) * speed * STEP,
    };
    const onRoad = Math.abs(candidate.x) < LIMIT && Math.abs(candidate.z) < LIMIT &&
      [1, -1].every(front => [1, -1].every(side => {
        const x = candidate.x + front * CAR_LENGTH / 2 * Math.sin(angle) + side * CAR_WIDTH / 2 * Math.cos(angle);
        const z = candidate.z + front * CAR_LENGTH / 2 * Math.cos(angle) - side * CAR_WIDTH / 2 * Math.sin(angle);
        return Math.abs(x) <= ROAD_EDGE || Math.abs(z) <= ROAD_EDGE;
      }));
    const collision = !onRoad || this.cars.some(other => overlaps(candidate, other));
    if (collision) {
      if (!this.contact) this.collisions++;
      this.contact = true;
      car.speed = 0;
    } else {
      this.contact = false;
      Object.assign(car, candidate, { speed });
    }
  }

  step(input = {}) {
    this.time = ++this.tick * STEP;
    this.advanceSignals();
    if (this.player) this.drive(input);
    this.moveTraffic();
    this.spawnClock += STEP;
    if (this.spawnClock >= 0.55) {
      this.spawnClock -= 0.55;
      this.spawn();
    }
    if (this.tick % 60 === 0) {
      this.speedHistory.push(this.stats().average);
      if (this.speedHistory.length > 45) this.speedHistory.shift();
    }
  }

  stats() {
    const moving = this.cars.reduce((total, car) => total + car.speed, 0);
    return {
      count: this.cars.length,
      average: this.cars.length ? moving * 3.6 / this.cars.length : 0,
      queued: this.cars.filter(car => car.distance <= STOP_CENTER && car.speed < 0.6).length,
      completed: this.completed,
    };
  }
}
