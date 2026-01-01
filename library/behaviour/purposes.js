import { QUANTITIES } from "./quantities.js";

// Purpose registry: every random draw names its purpose, and a purpose can only be registered once (D11, D19).
// A purpose is a name, not a number; it is part of the hash input, so two draws with different purposes are independent.

const BRANDED = new WeakSet(); // registries made by buildPurposeRegistry; a hand-made object with a has() method is not one

const PURPOSE_PATTERN = /^[a-z][A-Za-z0-9_.]*$/;

function requireText(value, label) {
  if (typeof value !== "string" || value === "") throw new Error(`purpose entry needs a non-empty ${label}`);
}

export const isRegistry = value => BRANDED.has(value);

export function buildPurposeRegistry(entries) {
  if (!Array.isArray(entries)) throw new Error("buildPurposeRegistry needs an array of entries");
  const seen = new Set();
  const list = [];
  const rows = [];
  for (const entry of entries) {
    if (entry === null || typeof entry !== "object") throw new Error("purpose entry must be an object");
    const { purpose, use, decision } = entry;
    if (typeof purpose !== "string" || !PURPOSE_PATTERN.test(purpose)) throw new Error("purpose must match /^[a-z][A-Za-z0-9_.]*$/");
    requireText(use, "use");
    requireText(decision, "decision");
    if (seen.has(purpose)) throw new Error(`duplicate purpose "${purpose}"`);
    seen.add(purpose);
    list.push(purpose);
    rows.push(Object.freeze({ purpose, use, decision }));
  }
  const registry = Object.freeze({ has: purpose => seen.has(purpose), list: Object.freeze(list), entries: Object.freeze(rows) });
  BRANDED.add(registry);
  return registry;
}

// The four latent dimensions (D4, D5), then for each quantity a per-vehicle trait purpose (D10a) and a per-event purpose (D10b).
export function buildPurposes(quantities) {
  const entries = ["z1", "z2", "z3", "z4"].map(name => ({ purpose: `latent.${name}`, use: "latent dimension", decision: "D4/D5" }));
  for (const { engine, quantity } of quantities) {
    entries.push({ purpose: `trait.${engine}.${quantity}`, use: "per-vehicle trait draw", decision: "D10a" });
    entries.push({ purpose: `event.${engine}.${quantity}`, use: "per-event draw", decision: "D10b" });
  }
  return buildPurposeRegistry(entries);
}

export const PURPOSES = Object.freeze(buildPurposes(QUANTITIES));
