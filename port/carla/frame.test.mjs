import assert from "node:assert/strict";
import test from "node:test";

import { fromCarlaTransform, toCarlaLocation, toCarlaTransform, toCarlaYawDeg } from "./frame.mjs";

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test("v08 carla frame: ENU point (x, y, z) becomes CARLA (x, -y, z)", () => {
  assert.deepEqual(toCarlaLocation([10, 25, 3]), { x: 10, y: -25, z: 3 });
  assert.deepEqual(toCarlaLocation([-4, -7, 0]), { x: -4, y: 7, z: 0 });
  assert.equal(toCarlaLocation([5, 0, 0]).y + 0, 0);
});

test("v08 carla frame: yaw counter-clockwise from +x (ENU) becomes -degrees (CARLA, clockwise seen from above)", () => {
  close(toCarlaYawDeg(0), 0);
  close(toCarlaYawDeg(Math.PI / 2), -90); // heading north (+y ENU) points to CARLA -y: yaw -90
  close(toCarlaYawDeg(-Math.PI / 2), 90); // heading south
  close(Math.abs(toCarlaYawDeg(Math.PI)), 180);
  close(toCarlaYawDeg(Math.PI / 4), -45);
  close(toCarlaYawDeg(3 * Math.PI), 180 * (toCarlaYawDeg(3 * Math.PI) > 0 ? 1 : -1)); // wraps
});

test("v08 carla frame: the forward vector of the converted pose points where the ENU heading points (y flipped)", () => {
  for (const yaw of [0, 0.3, 1.2, 2.5, -0.7, -2.9]) {
    const t = toCarlaTransform({ x: 0, y: 0, z: 0, yaw });
    const rad = t.rotation.yaw * Math.PI / 180; // CARLA forward = (cos yaw, sin yaw) in its own left-handed frame
    close(Math.cos(rad), Math.cos(yaw), 1e-9);
    close(Math.sin(rad), -Math.sin(yaw), 1e-9); // CARLA y is the flipped ENU y
  }
});

test("v08 carla frame: conversion is its own inverse on known poses", () => {
  for (const pose of [{ x: 1, y: 2, z: 3, yaw: 0.5 }, { x: -30, y: 8, z: 0, yaw: -2 }, { x: 0, y: 0, z: 1, yaw: Math.PI / 2 }]) {
    const back = fromCarlaTransform(toCarlaTransform(pose));
    close(back.x, pose.x); close(back.y, pose.y); close(back.z, pose.z); close(back.yaw, pose.yaw);
  }
});

test("v08 carla frame: a left turn stays a left turn only after the flip is accounted for (handedness check)", () => {
  // ENU: driving east then turning left (counter-clockwise) ends heading north. CARLA yaw goes 0 -> -90 (counter-clockwise seen from above).
  const east = toCarlaTransform({ x: 0, y: 0, z: 0, yaw: 0 }), north = toCarlaTransform({ x: 0, y: 0, z: 0, yaw: Math.PI / 2 });
  assert.ok(north.rotation.yaw < east.rotation.yaw, "left turn = decreasing CARLA yaw");
  // Unreal yaw increases clockwise (toward +y which is 'right'), so a decrease is a turn to the left: consistent.
});
